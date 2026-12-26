// Runs aggregation pipelines. The leading $match / $sort / $limit / $count stages go to MySQL and
// only the columns the pipeline reads are loaded; the remaining stages run in JavaScript.
const { isPlain, keyOf, leaves, sortDocs, sortEntries, unsupported } = require('./values');
const { evaluate, accumulate, readPath } = require('./expr');
const { compile } = require('./match');
const { rootsOf, expressionRoots } = require('./where');

const stageOf = (stage) => { const [name] = Object.keys(stage); return [name, stage[name]]; };

const setPath = (doc, parts, value) => {
    const [head, ...rest] = parts;
    if (!rest.length) {
        const out = { ...doc };
        if (value === undefined) delete out[head]; else out[head] = value;
        return out;
    }
    const inner = doc[head];
    return { ...doc, [head]: Array.isArray(inner) ? inner.map((item) => setPath(isPlain(item) ? item : {}, rest, value)) : setPath(isPlain(inner) ? inner : {}, rest, value) };
};

// ---- Projection (find and $project) ----

const tree = (spec) => {
    const root = {};
    for (const [path, value] of Object.entries(spec)) {
        const parts = path.split('.');
        let at = root;
        parts.slice(0, -1).forEach((p) => { at[p] = isPlain(at[p]) && at[p].branch ? at[p] : { branch: {} }; at = at[p].branch; });
        const last = parts[parts.length - 1];
        const nested = isPlain(value) && !Object.keys(value).some((k) => k.startsWith('$'));
        at[last] = nested ? { branch: tree(value) } : { leaf: value };
    }
    return root;
};
const isFlag = (v) => v === true || v === false || typeof v === 'number';
const pick = (value, branch) => {
    if (Array.isArray(value)) return value.filter((v) => isPlain(v) || Array.isArray(v)).map((v) => pick(v, branch));
    if (!isPlain(value)) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
        const node = branch[key];
        if (!node) continue;
        if (node.branch) { const v = pick(value[key], node.branch); if (v !== undefined) out[key] = v; } else if (isFlag(node.leaf) && node.leaf) out[key] = value[key];
    }
    return out;
};
const omit = (value, branch) => {
    if (Array.isArray(value)) return value.map((v) => omit(v, branch));
    if (!isPlain(value)) return value;
    const out = {};
    for (const key of Object.keys(value)) {
        const node = branch[key];
        if (!node) out[key] = value[key];
        else if (node.branch) out[key] = omit(value[key], node.branch);
    }
    return out;
};
const addComputed = (out, doc, branch, vars) => {
    for (const [key, node] of Object.entries(branch)) {
        if (node.branch) {
            const inner = addComputed(isPlain(out[key]) ? out[key] : {}, doc, node.branch, vars);
            if (Object.keys(inner).length) out = { ...out, [key]: Array.isArray(out[key]) ? out[key] : inner };
        } else if (!isFlag(node.leaf)) {
            const v = evaluate(node.leaf, doc, vars);
            if (v !== undefined) out = { ...out, [key]: v };
        }
    }
    return out;
};

/** compileProjection(spec) returns { apply(doc), roots }: roots = the fields to load, null for all. */
const compileProjection = (spec, vars) => {
    const entries = Object.entries(spec || {});
    if (!entries.length) return { apply: (doc) => doc, roots: null, omitted: [] };
    for (const [, v] of entries) if (isPlain(v) && ['$elemMatch', '$slice', '$meta'].includes(Object.keys(v)[0]) && !Array.isArray(v.$slice)) unsupported(`projection ${Object.keys(v)[0]}`);
    const branch = tree(spec);
    const others = entries.filter(([k]) => k !== '_id');
    const including = others.length ? others.some(([, v]) => !isFlag(v) || Boolean(v)) : Boolean(entries[0][1]);
    if (!including) {
        return { apply: (doc) => omit(doc, branch), roots: null, omitted: entries.filter(([k, v]) => !k.includes('.') && !v).map(([k]) => k) };
    }
    const wanted = { ...branch };
    if (!wanted._id) wanted._id = { leaf: 1 };
    const computed = others.some(([, v]) => !isFlag(v));
    const roots = new Set(['_id', ...others.map(([k]) => k.split('.')[0])]);
    if (computed) others.forEach(([, v]) => expressionRoots(v, roots));
    return { apply: (doc) => { const out = pick(doc, wanted); return computed || !isFlag(wanted._id.leaf) ? addComputed(out, doc, wanted, vars) : out; }, roots: roots.has('*') ? null : roots, omitted: [] };
};

// ---- Stages ----

const group = (docs, spec, vars) => {
    const { _id: by, ...fields } = spec;
    const groups = new Map();
    const names = Object.entries(fields).map(([name, acc]) => { const [op, arg] = stageOf(acc); return { name, op, arg }; });
    for (const doc of docs) {
        const value = evaluate(by, doc, vars);
        const key = keyOf(value === undefined ? null : value);
        let entry = groups.get(key);
        if (!entry) { entry = { value: value === undefined ? null : value, lists: names.map(() => []) }; groups.set(key, entry); }
        names.forEach(({ arg }, i) => entry.lists[i].push(evaluate(arg, doc, vars)));
    }
    return [...groups.values()].map(({ value, lists }) => {
        const out = { _id: value };
        names.forEach(({ name, op }, i) => { out[name] = accumulate(op, lists[i]); });
        return out;
    });
};

const unwind = (docs, spec) => {
    const { path, preserveNullAndEmptyArrays: keep, includeArrayIndex: indexField } = typeof spec === 'string' ? { path: spec } : spec;
    const parts = path.slice(1).split('.');
    return docs.flatMap((doc) => {
        const value = readPath(doc, parts);
        const place = (d, i) => (indexField ? setPath(d, indexField.split('.'), i) : d);
        if (Array.isArray(value)) {
            if (value.length) return value.map((item, i) => place(setPath(doc, parts, item), i));
            return keep ? [place(setPath(doc, parts, undefined), null)] : [];
        }
        if (value === undefined || value === null) return keep ? [place(doc, null)] : [];
        return [place(doc, null)];
    });
};

/** { $expr: { $and: [{ $eq: ['$field', '$$var'] }] } } as [field, var] pairs. */
const joinPairs = (match) => {
    const pairs = [];
    const visit = (e) => {
        if (!isPlain(e)) return;
        if (Array.isArray(e.$and)) e.$and.forEach(visit);
        if (Array.isArray(e.$eq) && e.$eq.every((x) => typeof x === 'string')) {
            const [a, b] = e.$eq;
            const isVar = (x) => /^\$\$[a-z]\w*$/.test(x);
            const isField = (x) => /^\$[^$]/.test(x);
            if (isField(a) && isVar(b)) pairs.push([a.slice(1), b.slice(2)]);
            if (isField(b) && isVar(a)) pairs.push([b.slice(1), a.slice(2)]);
        }
    };
    if (match && match.$expr) visit(match.$expr);
    return pairs;
};

const lookup = async (docs, spec, context) => {
    if (!docs.length) return docs;
    const { from, localField, foreignField, let: variables = {}, pipeline, as } = spec;
    const target = as.split('.');
    const foreign = context.collection(from);
    if (localField !== undefined) {
        const values = new Map();
        const local = docs.map((doc) => {
            const list = leaves(doc, localField.split('.')).flatMap((v) => (Array.isArray(v) ? v : [v])).map((v) => (v === undefined ? null : v));
            list.forEach((v) => values.set(keyOf(v), v));
            return list.map(keyOf);
        });
        const found = await foreign.find({ [foreignField]: { $in: [...values.values()] } }, context.options).toArray();
        const byKey = new Map();
        found.forEach((doc, order) => {
            const keys = new Set(leaves(doc, foreignField.split('.')).flatMap((v) => (Array.isArray(v) ? [...v, v] : [v])).map((v) => keyOf(v === undefined ? null : v)));
            for (const key of keys) { if (!byKey.has(key)) byKey.set(key, []); byKey.get(key).push({ doc, order }); }
        });
        return Promise.all(docs.map(async (doc, i) => {
            const hits = new Map();
            for (const key of local[i]) for (const { doc: hit, order } of byKey.get(key) || []) hits.set(order, hit);
            let rows = [...hits.entries()].sort((a, b) => a[0] - b[0]).map(([, hit]) => hit);
            if (pipeline) rows = await runStages(rows, pipeline, { ...context, vars: { ...context.vars, ...variablesOf(variables, doc, context) } });
            return setPath(doc, target, rows);
        }));
    }
    const [first] = pipeline;
    const pairs = joinPairs(first && first.$match);
    const bound = docs.map((doc) => variablesOf(variables, doc, context));
    const prefix = first && first.$match ? Object.fromEntries(Object.entries(first.$match).filter(([k]) => k !== '$expr')) : {};
    for (const [field, name] of pairs) {
        const values = new Map(bound.map((v) => [keyOf(v[name]), v[name] === undefined ? null : v[name]]));
        prefix.$and = [...(prefix.$and || []), { [field]: { $in: [...values.values()] } }];
    }
    const candidates = await foreign.find(prefix, context.options).toArray();
    const keyFor = (read) => pairs.map(([field, name]) => { const v = read(field, name); return keyOf(v === undefined ? null : v); }).join('|');
    const buckets = new Map();
    for (const doc of candidates) {
        const key = keyFor((field) => readPath(doc, field.split('.')));
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(doc);
    }
    return Promise.all(docs.map(async (doc, i) => {
        const rows = buckets.get(keyFor((field, name) => bound[i][name])) || [];
        return setPath(doc, target, await runStages(rows, pipeline, { ...context, vars: { ...context.vars, ...bound[i] } }));
    }));
};
const variablesOf = (variables, doc, context) => Object.fromEntries(Object.entries(variables).map(([k, e]) => [k, evaluate(e, doc, context.vars)]));

const withVars = (filter, vars) => {
    if (!filter.$expr || !Object.keys(vars).length) return { test: compile(filter) };
    const { $expr, ...rest } = filter;
    const plain = compile(rest);
    return { test: (doc) => plain(doc) && Boolean(evaluate({ $and: [$expr] }, doc, vars)) };
};

const runStages = async (docs, pipeline, context) => {
    const vars = context.vars || {};
    for (const stage of pipeline) {
        const [name, spec] = stageOf(stage);
        switch (name) {
            case '$match': docs = docs.filter(withVars(spec, vars).test); break;
            case '$group': docs = group(docs, spec, vars); break;
            case '$sort': docs = sortDocs(docs, spec); break;
            case '$skip': docs = docs.slice(spec); break;
            case '$limit': docs = docs.slice(0, spec); break;
            case '$count': docs = docs.length ? [{ [spec]: docs.length }] : []; break;
            case '$project': docs = docs.map(compileProjection(spec, vars).apply); break;
            case '$unset': docs = docs.map(compileProjection(Object.fromEntries([].concat(spec).map((k) => [k, 0]))).apply); break;
            case '$addFields': case '$set': {
                const fields = Object.entries(spec);
                docs = docs.map((doc) => fields.reduce((out, [path, e]) => {
                    const v = evaluate(e, doc, vars);
                    return v === undefined && e !== '$$REMOVE' ? setPath(out, path.split('.'), undefined) : setPath(out, path.split('.'), v);
                }, doc));
                break;
            }
            case '$unwind': docs = unwind(docs, spec); break;
            case '$lookup': docs = await lookup(docs, spec, context); break;
            case '$replaceRoot': case '$replaceWith': docs = docs.map((doc) => evaluate(name === '$replaceRoot' ? spec.newRoot : spec, doc, vars)); break;
            case '$sortByCount': docs = sortDocs(group(docs, { _id: spec, count: { $sum: 1 } }, vars), { count: -1 }); break;
            case '$facet': {
                const source = docs;
                const parts = await Promise.all(Object.entries(spec).map(async ([key, stages]) => [key, await runStages(source, stages, context)]));
                docs = [Object.fromEntries(parts)];
                break;
            }
            default: unsupported(`aggregation stage ${name}`);
        }
    }
    return docs;
};

/** The top-level columns a pipeline needs, or null when it hands on whole documents. */
const neededRoots = (pipeline) => {
    const roots = new Set();
    for (const stage of pipeline) {
        const [name, spec] = stageOf(stage);
        switch (name) {
            case '$match': rootsOf(spec, roots); break;
            case '$sort': sortEntries(spec).forEach(([path]) => roots.add(path.split('.')[0])); break;
            case '$skip': case '$limit': break;
            case '$count': return roots;
            case '$group': case '$sortByCount': expressionRoots(spec, roots); return roots.has('*') ? null : roots;
            case '$project': {
                const { roots: read } = compileProjection(spec);
                if (!read) return null;
                read.forEach((r) => roots.add(r));
                return roots;
            }
            case '$addFields': case '$set': expressionRoots(spec, roots); if (roots.has('*')) return null; break;
            case '$unwind': roots.add((typeof spec === 'string' ? spec : spec.path).slice(1).split('.')[0]); break;
            case '$lookup':
                if (spec.localField) roots.add(spec.localField.split('.')[0]);
                expressionRoots(spec.let || {}, roots);
                break;
            default: return null;
        }
    }
    return null;
};

/** Runs a pipeline that starts from a table. context: { collection(name), options }. */
const aggregate = async (source, pipeline, context) => {
    const matches = [];
    let at = 0;
    while (at < pipeline.length && stageOf(pipeline[at])[0] === '$match') { matches.push(pipeline[at].$match); at += 1; }
    const filter = matches.length === 1 ? matches[0] : matches.length ? { $and: matches } : {};
    let rest = pipeline.slice(at);
    const next = rest.length ? stageOf(rest[0]) : [];

    if (next[0] === '$count') {
        const count = await source.countDocuments(filter, context.options);
        return runStages(count ? [{ [next[1]]: count }] : [], rest.slice(1), context);
    }
    if (next[0] === '$facet') {
        // Each part on its own, so its sorting, paging and counting can be done by MySQL.
        const parts = await Promise.all(Object.entries(next[1]).map(async ([key, stages]) => [key, await aggregate(source, [...matches.map(($match) => ({ $match })), ...stages], context)]));
        return runStages([Object.fromEntries(parts)], rest.slice(1), context);
    }

    const options = { ...context.options };
    const take = (name) => { if (rest.length && stageOf(rest[0])[0] === name) { const [, spec] = stageOf(rest[0]); rest = rest.slice(1); return spec; } return undefined; };
    options.sort = take('$sort');
    options.skip = take('$skip');
    options.limit = take('$limit');
    const roots = neededRoots(rest);
    if (roots && rest.length) options.columns = roots;
    return runStages(await source.find(filter, options).toArray(), rest, context);
};

module.exports = { aggregate, compileProjection };
