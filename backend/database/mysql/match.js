// Decides in JavaScript whether a document matches a MongoDB filter. Used wherever SQL alone
// cannot express the condition exactly.
const { isPlain, isOperatorObject, isIndex, equals, compare, keyOf, typeRank, typeName, leaves, collatorOf, unsupported } = require('./values');
const { evaluate, truthy } = require('./expr');

const toRegExp = (value, options) => {
    const source = value instanceof RegExp ? value.source : value;
    const flags = [...new Set(options === undefined ? (value instanceof RegExp ? value.flags : '') : options)].filter((f) => 'imsu'.includes(f)).join('');
    if (options && /x/.test(options)) unsupported('$regex option x');
    return new RegExp(source, flags);
};

const matchesType = (v, wanted) => {
    const alias = { 1: 'double', 2: 'string', 3: 'object', 4: 'array', 5: 'binData', 7: 'objectId', 8: 'bool', 9: 'date', 10: 'null', 16: 'int', 18: 'long' }[wanted] || wanted;
    const name = typeName(v);
    if (alias === 'double') return name === 'number' && !Number.isInteger(v);
    if (alias === 'int') return name === 'number' && Number.isInteger(v) && Math.abs(v) < 2 ** 31;
    if (alias === 'long') return name === 'number' && Number.isInteger(v) && Math.abs(v) >= 2 ** 31;
    return name === alias;
};

/** compile(filter) returns doc => boolean. */
const compile = (filter, collation) => {
    const strings = collatorOf(collation);

    const anyValue = (test) => (found) => found.some((v) => test(v) || (Array.isArray(v) && v.some(test)));
    const equalTo = (value) => {
        if (value === null || value === undefined) return anyValue((v) => v === null || v === undefined);
        if (value instanceof RegExp) return regex(value);
        return anyValue((v) => v !== undefined && equals(v, value, strings));
    };
    const regex = (re) => anyValue((v) => (typeof v === 'string' && re.test(v)) || (v instanceof RegExp && String(v) === String(re)));

    const condition = (op, arg, all) => {
        switch (op) {
            case '$eq': return equalTo(arg);
            case '$ne': { const eq = equalTo(arg); return (f) => !eq(f); }
            case '$in': case '$nin': {
                if (!Array.isArray(arg)) throw new Error(`${op} needs an array`);
                // Long lists of ids: looked up, not compared one by one.
                const isSimple = (v) => !strings && v !== null && v !== undefined && !(v instanceof RegExp) && typeRank(v) !== 4;
                const known = new Set(arg.filter(isSimple).map(keyOf));
                const tests = arg.filter((v) => !isSimple(v)).map(equalTo);
                if (known.size) tests.push(anyValue((v) => v !== undefined && known.has(keyOf(v))));
                return op === '$in' ? (f) => tests.some((t) => t(f)) : (f) => !tests.some((t) => t(f));
            }
            case '$gt': case '$gte': case '$lt': case '$lte': {
                const rank = typeRank(arg);
                const wide = op === '$gte' || op === '$lte';
                if (rank === 1) return wide ? equalTo(null) : () => false;
                const sign = op.startsWith('$g') ? 1 : -1;
                return anyValue((v) => {
                    if (v === undefined || typeRank(v) !== rank) return false;
                    if (Number.isNaN(v) || Number.isNaN(arg)) return wide && Number.isNaN(v) && Number.isNaN(arg);
                    const c = compare(v, arg, strings) * sign;
                    return c > 0 || (wide && c === 0);
                });
            }
            case '$exists': return (f) => f.some((v) => v !== undefined) === truthy(arg);
            case '$regex': return regex(toRegExp(arg, all.$options));
            case '$options': return () => true;
            case '$size': return (f) => f.some((v) => Array.isArray(v) && v.length === Number(arg));
            case '$type': { const types = [].concat(arg); return anyValue((v) => types.some((t) => matchesType(v, t))); }
            case '$all': {
                const tests = arg.map((v) => (isPlain(v) && v.$elemMatch ? condition('$elemMatch', v.$elemMatch) : equalTo(v)));
                return (f) => tests.length > 0 && tests.every((t) => t(f));
            }
            case '$elemMatch': {
                const test = element(arg);
                return (f) => f.some((v) => Array.isArray(v) && v.some(test));
            }
            case '$not': {
                const test = arg instanceof RegExp ? regex(arg) : conditions(arg);
                return (f) => !test(f);
            }
            case '$mod': return anyValue((v) => typeof v === 'number' && Math.trunc(v) % arg[0] === arg[1]);
            default: return unsupported(`filter operator ${op}`);
        }
    };
    const conditions = (spec) => {
        const tests = Object.keys(spec).map((op) => condition(op, spec[op], spec));
        return (f) => tests.every((t) => t(f));
    };
    /** The test for one array element: { $gt: 5 } on the element itself, or a filter on its fields. */
    const element = (spec) => {
        if (isOperatorObject(spec) && !['$and', '$or', '$nor', '$expr'].includes(Object.keys(spec)[0])) {
            const test = conditions(spec);
            return (item) => test([item]);
        }
        const test = whole(spec);
        return (item) => (isPlain(item) || Array.isArray(item)) && test(item);
    };
    const whole = (spec) => {
        const tests = Object.keys(spec || {}).map((key) => {
            const value = spec[key];
            if (key === '$and' || key === '$or' || key === '$nor') {
                const parts = value.map(whole);
                if (key === '$and') return (doc) => parts.every((t) => t(doc));
                if (key === '$or') return (doc) => parts.some((t) => t(doc));
                return (doc) => !parts.some((t) => t(doc));
            }
            if (key === '$expr' && strings) return unsupported('$expr together with a collation');
            if (key === '$expr') return (doc) => truthy(evaluate(value, doc));
            if (key === '$comment') return () => true;
            if (key.startsWith('$')) return unsupported(`filter operator ${key}`);
            const parts = key.split('.');
            const test = isOperatorObject(value) ? conditions(value) : equalTo(value);
            return (doc) => test(leaves(doc, parts));
        });
        return (doc) => tests.every((t) => t(doc));
    };
    const test = whole(filter);
    test.element = element;
    return test;
};

/** For 'items.$.x' updates: the index of the array element the filter matched. */
const positionIn = (doc, filter, arrayPath, collation) => {
    const { readPath } = require('./expr');
    const list = readPath(doc, arrayPath.split('.'));
    if (!Array.isArray(list)) return -1;
    let found = -1;
    const visit = (spec) => {
        for (const key of Object.keys(spec || {})) {
            if (found >= 0) return;
            if (key === '$and') { spec[key].forEach(visit); continue; }
            let test = null;
            if (key === arrayPath) {
                const value = spec[key];
                if (isPlain(value) && value.$elemMatch) test = compile({}, collation).element(value.$elemMatch);
                else { const inner = compile({ v: value }, collation); test = (item) => inner({ v: item }); }
            } else if (key.startsWith(`${arrayPath}.`) && !isIndex(key.slice(arrayPath.length + 1).split('.')[0])) {
                test = compile({ [key.slice(arrayPath.length + 1)]: spec[key] }, collation);
            }
            if (test) found = list.findIndex((item) => test(item));
        }
    };
    visit(filter);
    return found;
};

module.exports = { compile, positionIn, toRegExp };
