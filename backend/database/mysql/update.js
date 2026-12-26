// Applies MongoDB update operators to a document.
const { ObjectId, isPlain, isIndex, equals, compare, sortDocs, unsupported, isOperatorObject } = require('./values');
const { compile, positionIn } = require('./match');

const updateError = (message, code) => Object.assign(new (require('mongodb').MongoServerError)({ message, errmsg: message, code }), { code });

/** The concrete paths a path with $, $[] or $[name] stands for in this document. */
const expandPath = (doc, path, context) => {
    if (!path.includes('$')) return [path.split('.')];
    let paths = [[]];
    for (const part of path.split('.')) {
        const next = [];
        for (const prefix of paths) {
            if (!part.startsWith('$')) { next.push([...prefix, part]); continue; }
            const list = prefix.reduce((v, key) => (v === undefined || v === null ? undefined : v[key]), doc);
            if (part === '$') {
                const index = positionIn(doc, context.filter, prefix.join('.'), context.collation);
                if (index < 0) throw updateError('The positional operator did not find the match needed from the query.', 2);
                next.push([...prefix, String(index)]);
                continue;
            }
            if (!Array.isArray(list)) throw updateError(`The path '${prefix.join('.')}' must exist in the document in order to apply array updates.`, 2);
            const name = part.slice(2, -1);
            let test = () => true;
            if (name) {
                const spec = (context.arrayFilters || []).find((f) => Object.keys(f)[0].split('.')[0] === name);
                if (!spec) throw updateError(`No array filter found for identifier '${name}' in path '${path}'`, 2);
                const inner = compile(spec, context.collation);
                test = (item) => inner({ [name]: item });
            }
            list.forEach((item, i) => { if (test(item)) next.push([...prefix, String(i)]); });
        }
        paths = next;
    }
    return paths;
};

const readAt = (doc, parts) => parts.reduce((v, key) => (v === undefined || v === null || typeof v !== 'object' ? undefined : v[key]), doc);
const writeAt = (doc, parts, value) => {
    let at = doc;
    parts.slice(0, -1).forEach((key, i) => {
        if (Array.isArray(at) && !isIndex(key)) throw updateError(`Cannot create field '${key}' in element {${parts.slice(0, i).join('.')}: [...]}`, 28);
        if (at[key] === undefined) {
            if (Array.isArray(at)) while (at.length < Number(key)) at.push(null);
            at[key] = {};
        } else if (at[key] === null || typeof at[key] !== 'object' || !(isPlain(at[key]) || Array.isArray(at[key]))) {
            throw updateError(`Cannot create field '${parts[i + 1]}' in element {${key}: ${JSON.stringify(at[key])}}`, 28);
        }
        at = at[key];
    });
    const last = parts[parts.length - 1];
    if (Array.isArray(at)) {
        if (!isIndex(last)) throw updateError(`Cannot create field '${last}' in element {${parts.slice(0, -1).join('.')}: [...]}`, 28);
        while (at.length < Number(last)) at.push(null);
    }
    at[last] = value;
};
const removeAt = (doc, parts) => {
    const parent = readAt(doc, parts.slice(0, -1));
    const last = parts[parts.length - 1];
    if (Array.isArray(parent)) { if (isIndex(last) && Number(last) < parent.length) parent[Number(last)] = null; } else if (isPlain(parent)) delete parent[last];
};

const copy = (v) => {
    if (Array.isArray(v)) return v.map(copy);
    if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
    return v;
};

const arrayAt = (doc, parts, op) => {
    const list = readAt(doc, parts);
    if (list !== undefined && !Array.isArray(list)) throw updateError(`The field '${parts.join('.')}' must be an array but is of type ${list === null ? 'null' : typeof list} (${op})`, 2);
    return list;
};

const OPERATORS = {
    $set: (doc, parts, value) => writeAt(doc, parts, copy(value)),
    $setOnInsert: (doc, parts, value, context) => { if (context.inserting) writeAt(doc, parts, copy(value)); },
    $unset: (doc, parts) => removeAt(doc, parts),
    $inc: (doc, parts, value) => {
        const now = readAt(doc, parts);
        if (now !== undefined && typeof now !== 'number') throw updateError(`Cannot apply $inc to a value of non-numeric type. {${parts.join('.')}: ${JSON.stringify(now)}}`, 14);
        writeAt(doc, parts, (now || 0) + value);
    },
    $mul: (doc, parts, value) => writeAt(doc, parts, (readAt(doc, parts) || 0) * value),
    $min: (doc, parts, value) => { const now = readAt(doc, parts); if (now === undefined || compare(value, now) < 0) writeAt(doc, parts, value); },
    $max: (doc, parts, value) => { const now = readAt(doc, parts); if (now === undefined || compare(value, now) > 0) writeAt(doc, parts, value); },
    $currentDate: (doc, parts) => writeAt(doc, parts, new Date()),
    $rename: (doc, parts, to) => { const v = readAt(doc, parts); if (v !== undefined) { removeAt(doc, parts); writeAt(doc, to.split('.'), v); } },
    $push: (doc, parts, value) => {
        const spec = isPlain(value) && '$each' in value ? value : { $each: [value] };
        let list = [...(arrayAt(doc, parts, '$push') || [])];
        list.splice(spec.$position === undefined ? list.length : spec.$position, 0, ...copy(spec.$each));
        if (spec.$sort !== undefined) {
            list = isPlain(spec.$sort) ? sortDocs(list, spec.$sort) : list.sort((a, b) => compare(a, b) * spec.$sort);
        }
        if (spec.$slice !== undefined) list = spec.$slice < 0 ? list.slice(spec.$slice) : list.slice(0, spec.$slice);
        writeAt(doc, parts, list);
    },
    $addToSet: (doc, parts, value) => {
        const list = [...(arrayAt(doc, parts, '$addToSet') || [])];
        for (const item of isPlain(value) && '$each' in value ? value.$each : [value]) if (!list.some((x) => equals(x, item))) list.push(copy(item));
        writeAt(doc, parts, list);
    },
    $pull: (doc, parts, value, context) => {
        const list = arrayAt(doc, parts, '$pull');
        if (!list) return;
        const test = isPlain(value) || value instanceof RegExp
            ? (isPlain(value) ? compile({}, context.collation).element(value) : (item) => typeof item === 'string' && value.test(item))
            : (item) => equals(item, value);
        writeAt(doc, parts, list.filter((item) => !test(item)));
    },
    $pullAll: (doc, parts, values) => {
        const list = arrayAt(doc, parts, '$pullAll');
        if (list) writeAt(doc, parts, list.filter((item) => !values.some((v) => equals(v, item))));
    },
    $pop: (doc, parts, end) => { const list = arrayAt(doc, parts, '$pop'); if (list) writeAt(doc, parts, end < 0 ? list.slice(1) : list.slice(0, -1)); },
};

const checkConflicts = (update) => {
    const seen = [];
    for (const op of Object.keys(update)) for (const path of Object.keys(update[op] || {})) seen.push(path);
    seen.sort();
    for (let i = 1; i < seen.length; i += 1) {
        const clash = seen.slice(0, i).find((p) => p === seen[i] || seen[i].startsWith(`${p}.`));
        if (clash) throw updateError(`Updating the path '${seen[i]}' would create a conflict at '${clash}'`, 40);
    }
};

const isReplacement = (update) => !Object.keys(update).some((k) => k.startsWith('$'));

/** Returns the updated copy of a document. context: { filter, arrayFilters, collation, inserting }. */
const applyUpdate = (doc, update, context = {}) => {
    if (Array.isArray(update)) unsupported('an update written as a pipeline');
    if (isReplacement(update)) return { _id: doc._id, ...copy(update), ...(doc._id === undefined ? {} : { _id: doc._id }) };
    checkConflicts(update);
    const next = copy(doc);
    for (const op of Object.keys(update)) {
        const apply = OPERATORS[op] || unsupported(`update operator ${op}`);
        for (const path of Object.keys(update[op] || {})) {
            for (const parts of expandPath(next, path, context)) apply(next, parts, update[op][path], context);
        }
    }
    if (doc._id !== undefined && !equals(doc._id, next._id)) throw updateError("Performing an update on the path '_id' would modify the immutable field '_id'", 66);
    return next;
};

/** The document an upsert creates: equality conditions of the filter, then the update. */
const upsertDocument = (filter, update, context) => {
    const base = {};
    const visit = (spec) => {
        for (const key of Object.keys(spec || {})) {
            if (key === '$and') spec[key].forEach(visit);
            else if (key === '$or' && spec[key].length === 1) visit(spec[key][0]);
            else if (!key.startsWith('$')) {
                const value = spec[key];
                if (isOperatorObject(value)) { if ('$eq' in value) writeAt(base, key.split('.'), copy(value.$eq)); } else if (!(value instanceof RegExp)) writeAt(base, key.split('.'), copy(value));
            }
        }
    };
    visit(filter);
    const doc = applyUpdate(isReplacement(update) ? (base._id === undefined ? {} : { _id: base._id }) : base, update, { ...context, filter, inserting: true });
    const { _id, ...rest } = doc;
    return { _id: _id === undefined ? new ObjectId() : _id, ...rest };
};

module.exports = { applyUpdate, upsertDocument, isReplacement };
