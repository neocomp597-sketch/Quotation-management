// Value helpers that follow MongoDB's rules: type order, equality, dotted paths through arrays.
const { ObjectId, Binary, Long, Double, Int32, Decimal128 } = require('mongodb');

const isOid = (v) => v != null && v._bsontype === 'ObjectId';
const isBinary = (v) => v != null && (v._bsontype === 'Binary' || Buffer.isBuffer(v));
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
    && !(v instanceof RegExp) && !v._bsontype && !Buffer.isBuffer(v);
const isOperatorObject = (v) => isPlain(v) && Object.keys(v).length > 0 && Object.keys(v)[0].startsWith('$');
const isIndex = (part) => /^\d+$/.test(part);

/**
 * A plain, independent copy of what Mongoose hands to the driver, the way the MongoDB driver
 * would serialise it: toBSON() applied, undefined fields dropped, number wrappers unwrapped.
 * undefinedAs is used in filters, where MongoDB reads undefined as null.
 */
const clean = (v, undefinedAs) => {
    if (v === undefined) return undefinedAs;
    if (v === null || typeof v !== 'object') {
        if (typeof v === 'bigint') return Number(v);
        return typeof v === 'function' || typeof v === 'symbol' ? undefinedAs : v;
    }
    if (v instanceof Date) return new Date(v.getTime());
    if (v instanceof RegExp) return v;
    if (Buffer.isBuffer(v)) return new Binary(Buffer.from(v));
    if (v._bsontype) {
        if (v instanceof Long || v instanceof Double || v instanceof Int32) return Number(v.valueOf());
        if (v._bsontype === 'BSONRegExp') return new RegExp(v.pattern, v.options);
        return v;
    }
    if (typeof v.toBSON === 'function') return clean(v.toBSON(), undefinedAs);
    if (Array.isArray(v)) return Array.from(v, (item) => { const c = clean(item, null); return c === undefined ? null : c; });
    if (v instanceof Map) return clean(Object.fromEntries(v), undefinedAs);
    const out = {};
    for (const key of Object.keys(v)) {
        const c = clean(v[key], undefinedAs);
        if (c !== undefined) out[key] = c;
    }
    return out;
};

const EMPTY_LIST = Symbol('empty list'); // sorts before everything, null included

const typeRank = (v) => {
    if (v === EMPTY_LIST) return 0;
    if (v === undefined || v === null) return 1;
    switch (typeof v) {
        case 'number': return 2;
        case 'string': return 3;
        case 'boolean': return 8;
        default:
    }
    if (Array.isArray(v)) return 5;
    if (v instanceof Date) return 9;
    if (isOid(v)) return 7;
    if (isBinary(v)) return 6;
    if (v instanceof RegExp) return 11;
    if (v._bsontype === 'Decimal128') return 2;
    return 4;
};

const TYPE_NAMES = { 1: 'null', 2: 'number', 3: 'string', 4: 'object', 5: 'array', 6: 'binData', 7: 'objectId', 8: 'bool', 9: 'date', 11: 'regex' };
const typeName = (v) => (v === undefined ? 'missing' : TYPE_NAMES[typeRank(v)]);

const SURROGATE = /[\ud800-\udfff]/;
const compareStrings = (a, b) => {
    if (a === b) return 0;
    if (SURROGATE.test(a) || SURROGATE.test(b)) return Buffer.compare(Buffer.from(a), Buffer.from(b));
    return a < b ? -1 : 1;
};

const collators = new Map();
const SENSITIVITY = { 1: 'base', 2: 'accent', 3: 'variant' };
/** The string comparison of a MongoDB collation, or null for the plain binary one. */
const collatorOf = (collation) => {
    if (!collation || !collation.locale || collation.locale === 'simple') return null;
    const key = JSON.stringify(collation);
    if (!collators.has(key)) {
        const strength = Number(collation.strength || 3);
        const sensitivity = SENSITIVITY[Math.min(strength, 3)];
        const collator = new Intl.Collator(String(collation.locale).replace('_', '-'), { sensitivity, numeric: Boolean(collation.numericOrdering) });
        collators.set(key, (a, b) => collator.compare(a, b));
    }
    return collators.get(key);
};

const numberOf = (v) => (typeof v === 'number' ? v : Number(v.toString()));

/** BSON comparison: by type first, then by value. */
const compare = (a, b, strings = null) => {
    const ra = typeRank(a);
    const rb = typeRank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    switch (ra) {
        case 0: case 1: case 11: return 0;
        case 2: {
            const x = numberOf(a); const y = numberOf(b);
            if (Number.isNaN(x)) return Number.isNaN(y) ? 0 : -1;
            if (Number.isNaN(y)) return 1;
            return x < y ? -1 : x > y ? 1 : 0;
        }
        case 3: return strings ? strings(a, b) : compareStrings(a, b);
        case 4: {
            const ka = Object.keys(a); const kb = Object.keys(b);
            for (let i = 0; i < Math.min(ka.length, kb.length); i += 1) {
                const types = typeRank(a[ka[i]]) - typeRank(b[kb[i]]);
                if (types) return types < 0 ? -1 : 1;
                const c = compareStrings(ka[i], kb[i]) || compare(a[ka[i]], b[kb[i]], strings);
                if (c) return c;
            }
            return Math.sign(ka.length - kb.length);
        }
        case 5: {
            for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
                const c = compare(a[i], b[i], strings);
                if (c) return c;
            }
            return Math.sign(a.length - b.length);
        }
        case 6: {
            const x = Buffer.isBuffer(a) ? a : a.buffer; const y = Buffer.isBuffer(b) ? b : b.buffer;
            return Math.sign(x.length - y.length) || Buffer.compare(x, y);
        }
        case 7: { const x = a.toString(); const y = b.toString(); return x < y ? -1 : x > y ? 1 : 0; }
        case 8: return Number(a) - Number(b);
        default: { const x = a.getTime(); const y = b.getTime(); return x < y ? -1 : x > y ? 1 : 0; }
    }
};

/** Equality of two values. Object keys may come back from MySQL in another order, so order is not compared. */
const equals = (a, b, strings = null) => {
    if (a === b) return true;
    if (isPlain(a) && isPlain(b)) {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equals(a[k], b[k], strings));
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equals(v, b[i], strings));
    return compare(a, b, strings) === 0 && !(a instanceof RegExp && String(a) !== String(b));
};

/** A string that is the same for equal values: used to group and to look values up. */
const keyOf = (v) => {
    switch (typeRank(v)) {
        case 1: return v === undefined ? 'u' : 'n';
        case 2: return `#${numberOf(v) === 0 ? 0 : numberOf(v)}`;
        case 3: return `s${JSON.stringify(v)}`;
        case 4: return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${keyOf(v[k])}`).join()}}`;
        case 5: return `[${v.map(keyOf).join()}]`;
        case 6: return `b${(Buffer.isBuffer(v) ? v : v.buffer).toString('base64')}`;
        case 7: return `o${v.toString()}`;
        case 8: return v ? 't' : 'f';
        case 9: return `d${v.getTime()}`;
        default: return `r${v}`;
    }
};

/**
 * The values a dotted path reaches in a document, going through arrays like MongoDB does.
 * undefined stands for a missing field.
 */
const leaves = (doc, parts) => {
    const out = [];
    const walk = (value, i) => {
        if (i === parts.length) { out.push(value); return; }
        if (Array.isArray(value)) {
            if (isIndex(parts[i]) && Number(parts[i]) < value.length) walk(value[Number(parts[i])], i + 1);
            for (const item of value) if (isPlain(item)) walk(item, i);
            return;
        }
        if (isPlain(value)) { walk(Object.hasOwn(value, parts[i]) ? value[parts[i]] : undefined, i + 1); return; }
        out.push(undefined);
    };
    walk(doc, 0);
    return out;
};

const sortKey = (doc, parts, direction, strings) => {
    let best;
    let found = false;
    const take = (v) => {
        if (!found || compare(v, best, strings) * direction < 0) { best = v; found = true; }
    };
    for (const leaf of leaves(doc, parts)) {
        if (Array.isArray(leaf)) { if (leaf.length) leaf.forEach(take); else take(EMPTY_LIST); } else take(leaf);
    }
    return best;
};

const sortEntries = (sort) => {
    if (!sort) return [];
    const list = sort instanceof Map ? [...sort] : Array.isArray(sort) ? (Array.isArray(sort[0]) ? sort : sort.map((f) => [f, 1])) : Object.entries(sort);
    return list.map(([path, dir]) => {
        if (dir && typeof dir === 'object') throw new Error(`MySQL driver: unsupported sort ${JSON.stringify(dir)}`);
        return [path, dir === -1 || dir === '-1' || dir === 'desc' || dir === 'descending' ? -1 : 1];
    });
};

/** Stable sort of documents by a MongoDB sort specification. */
const sortDocs = (docs, sort, strings = null) => {
    const keys = sortEntries(sort).map(([path, dir]) => [path.split('.'), dir]);
    if (!keys.length) return docs;
    return docs
        .map((doc) => ({ doc, k: keys.map(([parts, dir]) => sortKey(doc, parts, dir, strings)) }))
        .sort((a, b) => {
            for (let i = 0; i < keys.length; i += 1) {
                const c = compare(a.k[i], b.k[i], strings);
                if (c) return c * keys[i][1];
            }
            return 0;
        })
        .map(({ doc }) => doc);
};

const unsupported = (what) => { throw new Error(`MySQL driver: ${what} is not supported`); };

module.exports = {
    ObjectId, Binary, Decimal128, isOid, isBinary, isPlain, isOperatorObject, isIndex, clean, typeRank, typeName,
    collatorOf, compare, equals, keyOf, leaves, sortEntries, sortDocs, unsupported,
};
