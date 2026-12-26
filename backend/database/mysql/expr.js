// Aggregation expressions ({ $sum: ['$a', 1] }, '$items.qty', ...) evaluated on one document.
const { ObjectId, isPlain, compare, equals, unsupported, typeName, isOid } = require('./values');

const nullish = (v) => v === undefined || v === null;
const truthy = (v) => !(nullish(v) || v === false || v === 0);

/** '$a.b' on a document: arrays on the way are mapped, missing items left out. */
const readPath = (value, parts, i = 0) => {
    if (i === parts.length) return value;
    if (Array.isArray(value)) return value.map((item) => (isPlain(item) || Array.isArray(item) ? readPath(item, parts, i) : undefined)).filter((v) => v !== undefined);
    if (!isPlain(value) || !Object.hasOwn(value, parts[i])) return undefined;
    return readPath(value[parts[i]], parts, i + 1);
};

const formatters = new Map();
const dateParts = (date, timezone = 'UTC') => {
    const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(timezone);
    if (offset || timezone === 'UTC' || timezone === 'GMT') {
        const shift = offset ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] || 0)) * 60000 : 0;
        return new Date(date.getTime() + shift);
    }
    if (!formatters.has(timezone)) {
        formatters.set(timezone, new Intl.DateTimeFormat('en-US', {
            timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        }));
    }
    const p = Object.fromEntries(formatters.get(timezone).formatToParts(date).map(({ type, value }) => [type, Number(value)]));
    return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, date.getUTCMilliseconds()));
};
const DAY = 86400000;
const isoWeek = (d) => {
    const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const thursday = new Date(day + (4 - (d.getUTCDay() || 7)) * DAY);
    const year = thursday.getUTCFullYear();
    return { year, week: Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY / 7) + 1 };
};
const dayOfYear = (d) => Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1;
const pad = (n, size = 2) => String(n).padStart(size, '0');
const formatDate = (date, format, timezone) => {
    const d = dateParts(date, timezone);
    return format.replace(/%(.)/g, (all, code) => {
        switch (code) {
            case 'Y': return pad(d.getUTCFullYear(), 4);
            case 'm': return pad(d.getUTCMonth() + 1);
            case 'd': return pad(d.getUTCDate());
            case 'H': return pad(d.getUTCHours());
            case 'M': return pad(d.getUTCMinutes());
            case 'S': return pad(d.getUTCSeconds());
            case 'L': return pad(d.getUTCMilliseconds(), 3);
            case 'j': return pad(dayOfYear(d), 3);
            case 'u': return String(d.getUTCDay() || 7);
            case 'w': return String(d.getUTCDay() + 1);
            case 'V': return pad(isoWeek(d).week);
            case 'G': return pad(isoWeek(d).year, 4);
            case '%': return '%';
            default: return unsupported(`date format %${code}`);
        }
    });
};

const roundEven = (value, place = 0) => {
    const factor = 10 ** place;
    const scaled = Number((value * factor).toPrecision(15));
    const floor = Math.floor(scaled);
    const diff = scaled - floor;
    const whole = diff === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
    return whole / factor;
};

const toDate = (v) => {
    if (nullish(v) || v instanceof Date) return v;
    if (isOid(v)) return v.getTimestamp();
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new Error(`Error parsing date string '${v}'`);
    return d;
};
const toText = (v) => (v instanceof Date ? v.toISOString() : String(v));

const isSystemVar = { ROOT: 1, CURRENT: 1, NOW: 1, REMOVE: 1 };

const evaluate = (e, doc, vars = {}) => {
    if (typeof e === 'string') {
        if (e.startsWith('$$')) {
            const [name, ...rest] = e.slice(2).split('.');
            if (name === 'REMOVE') return undefined;
            if (name === 'NOW') return new Date();
            if (!isSystemVar[name] && !Object.hasOwn(vars, name)) throw new Error(`Use of undefined variable: ${name}`);
            return readPath(isSystemVar[name] ? doc : vars[name], rest);
        }
        return e.startsWith('$') ? readPath(doc, e.slice(1).split('.')) : e;
    }
    if (Array.isArray(e)) return e.map((item) => { const v = evaluate(item, doc, vars); return v === undefined ? null : v; });
    if (!isPlain(e)) return e;
    const keys = Object.keys(e);
    if (keys.length === 1 && keys[0].startsWith('$')) return operator(keys[0], e[keys[0]], doc, vars);
    const out = {};
    for (const key of keys) {
        const v = evaluate(e[key], doc, vars);
        if (v !== undefined) out[key] = v;
    }
    return out;
};

const needNumbers = (op, values) => {
    for (const v of values) if (!nullish(v) && typeof v !== 'number') throw new (require('mongodb').MongoServerError)({ message: `${op} only supports numeric types, not ${typeName(v)}`, code: 7157719 });
    return values;
};

const operator = (op, arg, doc, vars) => {
    const ev = (x) => evaluate(x, doc, vars);
    const list = () => (Array.isArray(arg) ? arg.map(ev) : [ev(arg)]);
    const one = () => ev(Array.isArray(arg) && arg.length === 1 ? arg[0] : arg);
    const numbers = (fold) => { const v = needNumbers(op, list()); return v.some(nullish) ? null : v.reduce(fold); };
    const math = (fn) => { const v = one(); return nullish(v) ? null : fn(v); };
    const datePart = (fn) => {
        const isSpec = isPlain(arg) && 'date' in arg;
        const v = toDate(isSpec ? ev(arg.date) : one());
        return nullish(v) ? null : fn(dateParts(v, isSpec && arg.timezone ? ev(arg.timezone) : 'UTC'));
    };
    switch (op) {
        case '$literal': return arg;
        case '$and': return list().every(truthy);
        case '$or': return list().some(truthy);
        case '$not': return !truthy(one());
        case '$eq': { const [a, b] = list(); return a === undefined || b === undefined ? a === b : equals(a, b); }
        case '$ne': { const [a, b] = list(); return !(a === undefined || b === undefined ? a === b : equals(a, b)); }
        case '$gt': case '$gte': case '$lt': case '$lte': case '$cmp': {
            const [a, b] = list();
            const c = a === undefined && b === null ? -1 : a === null && b === undefined ? 1 : compare(a, b);
            return { $gt: c > 0, $gte: c >= 0, $lt: c < 0, $lte: c <= 0, $cmp: c }[op];
        }
        case '$cond': {
            const [test, yes, no] = Array.isArray(arg) ? arg : [arg.if, arg.then, arg.else];
            return ev(truthy(ev(test)) ? yes : no);
        }
        case '$ifNull': {
            for (const item of arg.slice(0, -1)) { const v = ev(item); if (!nullish(v)) return v; }
            return ev(arg[arg.length - 1]);
        }
        case '$switch': {
            for (const branch of arg.branches) if (truthy(ev(branch.case))) return ev(branch.then);
            if (!('default' in arg)) throw new Error('$switch could not find a matching branch for an input, and no default was specified');
            return ev(arg.default);
        }
        case '$add': {
            const v = list();
            if (v.some(nullish)) return null;
            needNumbers(op, v.filter((x) => !(x instanceof Date)));
            const date = v.find((x) => x instanceof Date);
            const sum = total(v.map((x) => (x instanceof Date ? x.getTime() : x)));
            return date ? new Date(sum) : sum;
        }
        case '$subtract': {
            const [a, b] = list();
            if (nullish(a) || nullish(b)) return null;
            needNumbers(op, [a, b].filter((x) => !(x instanceof Date)));
            return a instanceof Date && !(b instanceof Date) ? new Date(a.getTime() - b) : a - b;
        }
        case '$multiply': return numbers((a, b) => a * b);
        case '$divide': {
            const [a, b] = needNumbers(op, list());
            if (nullish(a) || nullish(b)) return null;
            if (b === 0) throw new Error("can't $divide by zero");
            return a / b;
        }
        case '$mod': { const [a, b] = needNumbers(op, list()); return nullish(a) || nullish(b) ? null : a % b; }
        case '$abs': return math((v) => Math.abs(needNumbers(op, [v])[0]));
        case '$ceil': return math((v) => Math.ceil(needNumbers(op, [v])[0]));
        case '$floor': return math((v) => Math.floor(needNumbers(op, [v])[0]));
        case '$round': { const [v, place] = needNumbers(op, list()); return nullish(v) ? null : roundEven(v, place || 0); }
        case '$sum': case '$avg': case '$min': case '$max': {
            const v = list();
            return accumulate(op, v.length === 1 && Array.isArray(v[0]) ? v[0] : v);
        }
        case '$in': {
            const [v, options] = list();
            if (!Array.isArray(options)) throw new Error('$in requires an array as a second argument');
            return options.some((o) => (v === undefined ? false : equals(v, o)));
        }
        case '$size': {
            const v = one();
            if (!Array.isArray(v)) throw new Error('The argument to $size must be an array');
            return v.length;
        }
        case '$isArray': return Array.isArray(one());
        case '$arrayElemAt': {
            const [v, i] = list();
            return nullish(v) || nullish(i) ? null : v[i < 0 ? v.length + i : i];
        }
        case '$first': case '$last': { const v = one(); return nullish(v) ? null : v[op === '$first' ? 0 : v.length - 1]; }
        case '$slice': {
            const [v, a, n] = list();
            if (nullish(v)) return null;
            if (n === undefined) return a < 0 ? v.slice(a) : v.slice(0, a);
            const start = a < 0 ? Math.max(v.length + a, 0) : a;
            return v.slice(start, start + n);
        }
        case '$concatArrays': { const v = list(); return v.some(nullish) ? null : v.flat(1); }
        case '$setUnion': { const v = list(); if (v.some(nullish)) return null; return v.flat(1).filter((x, i, all) => all.findIndex((y) => equals(x, y)) === i); }
        case '$filter': {
            const input = ev(arg.input);
            if (nullish(input)) return null;
            return input.filter((item) => truthy(evaluate(arg.cond, doc, { ...vars, [arg.as || 'this']: item })));
        }
        case '$map': {
            const input = ev(arg.input);
            if (nullish(input)) return null;
            return input.map((item) => { const v = evaluate(arg.in, doc, { ...vars, [arg.as || 'this']: item }); return v === undefined ? null : v; });
        }
        case '$reduce': {
            const input = ev(arg.input);
            return nullish(input) ? null : input.reduce((value, item) => evaluate(arg.in, doc, { ...vars, value, this: item }), ev(arg.initialValue));
        }
        case '$let': return evaluate(arg.in, doc, { ...vars, ...Object.fromEntries(Object.entries(arg.vars).map(([k, v]) => [k, ev(v)])) });
        case '$mergeObjects': return Object.assign({}, ...list().filter((v) => !nullish(v)));
        case '$concat': { const v = list(); return v.some(nullish) ? null : v.join(''); }
        case '$toLower': { const v = one(); return nullish(v) ? '' : toText(v).toLowerCase(); }
        case '$toUpper': { const v = one(); return nullish(v) ? '' : toText(v).toUpperCase(); }
        case '$trim': { if (arg.chars) unsupported('$trim with chars'); const v = ev(arg.input); return nullish(v) ? null : v.trim(); }
        case '$strLenCP': return [...one()].length;
        case '$split': { const [v, by] = list(); return nullish(v) ? null : v.split(by); }
        case '$toString': return math(toText);
        case '$toInt': case '$toLong': return math((v) => Math.trunc(v instanceof Date ? v.getTime() : Number(v)));
        case '$toDouble': return math((v) => (v instanceof Date ? v.getTime() : Number(v)));
        case '$toDate': return math(toDate);
        case '$toObjectId': return math((v) => (isOid(v) ? v : new ObjectId(v)));
        case '$type': return typeName(one());
        case '$dateToString': {
            const date = toDate(ev(arg.date));
            if (nullish(date)) return 'onNull' in arg ? ev(arg.onNull) : null;
            const timezone = arg.timezone ? ev(arg.timezone) : 'UTC';
            return formatDate(date, arg.format ? ev(arg.format) : '%Y-%m-%dT%H:%M:%S.%LZ', timezone);
        }
        case '$year': return datePart((d) => d.getUTCFullYear());
        case '$month': return datePart((d) => d.getUTCMonth() + 1);
        case '$dayOfMonth': return datePart((d) => d.getUTCDate());
        case '$dayOfWeek': return datePart((d) => d.getUTCDay() + 1);
        case '$dayOfYear': return datePart(dayOfYear);
        case '$hour': return datePart((d) => d.getUTCHours());
        case '$minute': return datePart((d) => d.getUTCMinutes());
        case '$isoWeek': return datePart((d) => isoWeek(d).week);
        case '$isoWeekYear': return datePart((d) => isoWeek(d).year);
        default: return unsupported(`aggregation operator ${op}`);
    }
};

/** Adds numbers with a running correction (Neumaier), so 0.1 + 0.2 + ... does not collect rounding errors. */
const total = (numbers) => {
    let sum = 0;
    let lost = 0;
    for (const n of numbers) {
        const next = sum + n;
        lost += Math.abs(sum) >= Math.abs(n) ? (sum - next) + n : (n - next) + sum;
        sum = next;
    }
    return Number.isFinite(lost) ? sum + lost : sum;
};

/** A group accumulator over the values its expression gave for each document. */
const accumulate = (op, values) => {
    switch (op) {
        case '$sum': return total(values.filter((v) => typeof v === 'number'));
        case '$avg': { const n = values.filter((v) => typeof v === 'number'); return n.length ? total(n) / n.length : null; }
        case '$min': case '$max': {
            const present = values.filter((v) => !nullish(v));
            if (!present.length) return null;
            const direction = op === '$min' ? -1 : 1;
            return present.reduce((best, v) => (compare(v, best) * direction > 0 ? v : best));
        }
        case '$first': return values[0] === undefined ? null : values[0];
        case '$last': return values[values.length - 1] === undefined ? null : values[values.length - 1];
        case '$push': return values.filter((v) => v !== undefined);
        case '$addToSet': {
            const seen = new Map();
            const { keyOf } = require('./values');
            for (const v of values) if (v !== undefined) { const k = keyOf(v); if (!seen.has(k)) seen.set(k, v); }
            return [...seen.values()];
        }
        case '$count': return values.length;
        case '$mergeObjects': return Object.assign({}, ...values.filter((v) => !nullish(v)));
        default: return unsupported(`group accumulator ${op}`);
    }
};

module.exports = { evaluate, accumulate, readPath, truthy };
