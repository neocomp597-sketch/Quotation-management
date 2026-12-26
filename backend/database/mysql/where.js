// Translates a MongoDB filter to SQL.
//
// Every translation says whether it is exact. A translation that is not exact always selects at
// least the matching rows (never fewer); the caller then checks the rows again with match.js.
const { isOid, isPlain, isOperatorObject, isIndex, typeRank, clean } = require('./values');
const { id, fits, toSql, toJson } = require('./tables');
const { toRegExp } = require('./match');

const ANY = { sql: 'TRUE', params: [], exact: false };
const YES = { sql: 'TRUE', params: [], exact: true };
const NO = { sql: 'FALSE', params: [], exact: true };
const sql = (text, params = [], exact = true) => ({ sql: text, params, exact });
const join = (list, word) => {
    if (!list.length) return word === 'AND' ? YES : NO;
    if (list.length === 1) return list[0];
    return { sql: `(${list.map((c) => c.sql).join(` ${word} `)})`, params: list.flatMap((c) => c.params), exact: list.every((c) => c.exact) };
};
const not = (c) => (c.exact ? { ...c, sql: `((${c.sql}) IS NOT TRUE)` } : ANY);

const COLLATED = { 1: 'utf8mb4_0900_ai_ci', 2: 'utf8mb4_0900_as_ci' };
/** The MySQL collation for a MongoDB one: undefined = binary, null = there is none. */
const collationOf = (collation) => {
    if (!collation || !collation.locale || collation.locale === 'simple') return undefined;
    return (!collation.numericOrdering && COLLATED[Number(collation.strength || 3)]) || null;
};

/** A regular expression MySQL reads the same way, else null. */
const portableRegex = (re) => {
    const { source, flags } = re;
    if (source.includes('\\p') && !flags.includes('u')) return null; // means something else in JavaScript then
    if (!source || source === '(?:)') return null;
    // Letters, digits, simple punctuation, escaped punctuation, \d \s \xA0 \p{L}, groups, simple classes and repeats.
    const simple = /^(?:[^\\[\]{}()]|\\[^a-zA-Z0-9]|\\[dDsS]|\\x[0-9A-Fa-f]{2}|\\p\{[LN]\}|\((?:\?:)?|\)|\{\d+(?:,\d*)?\}|\[\^?(?:[^\\[\]&]|\\[^a-zA-Z0-9]|\\[ds]|\\x[0-9A-Fa-f]{2}|\\p\{[LN]\})+\])*$/;
    if (!simple.test(source)) return null;
    // ICU knows only \n-like escapes for punctuation it treats as special; '/' and '-' need none.
    return source.replace(/\\([^a-zA-Z0-9])/g, (all, c) => ('\\^$.*+?()[]{}|-&#'.includes(c) ? all : c));
};

const jsonPath = (parts) => `$${parts.map((p) => (p === '*' ? '[*]' : `.${JSON.stringify(p)}`)).join('')}`;
const RANGE = { $gt: '>', $gte: '>=', $lt: '<', $lte: '<=' };

/**
 * Where a dotted path lives: a column, a value inside a JSON column, or a list of values
 * inside one. null when only JavaScript can tell.
 */
const locate = (table, path) => {
    const parts = path.split('.');
    const column = table.columns.get(parts[0]);
    if (!column) return null;
    if (parts.length === 1 && column.scalar) return { kind: 'column', column, type: column.node.t };
    if (column.scalar) return null;
    let { node } = column;
    const steps = [];
    let lists = 0;
    for (const part of parts.slice(1)) {
        if (node.t === 'arr') { if (isIndex(part)) return null; node = node.of; steps.push('*'); lists += 1; }
        if (node.t !== 'obj' || !node.fields[part]) return null;
        steps.push(part);
        node = node.fields[part];
    }
    if (['oid', 'str', 'num', 'date', 'bool'].includes(node.t)) return { kind: lists ? 'list' : 'value', column, steps, node, type: node.t };
    if (node.t === 'arr' && ['oid', 'str', 'num', 'date', 'bool'].includes(node.of.t)) {
        return { kind: 'list', column, steps, node: node.of, type: node.of.t, whole: lists === 0 };
    }
    return { kind: 'object', column, steps, node, lists, whole: lists === 0 && node.t === 'arr' };
};

const overflow = (column) => `$.f.${JSON.stringify(column.name)}`;
const explicitNull = (column) => `$.n.${JSON.stringify(column.name)}`;

/** withRegex = false leaves every regular expression to JavaScript (after MySQL refused one). */
const translate = (table, filter, collation, withRegex = true) => {
    const collate = collationOf(collation);

    const valueOf = (at) => (at.steps.length ? `JSON_EXTRACT(${id(at.column.name)}, ${quote(jsonPath(at.steps))})` : id(at.column.name));
    const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    const listOf = (at) => (at.whole ? valueOf(at) : `JSON_EXTRACT(${id(at.column.name)}, ${quote(jsonPath(at.steps))})`);
    const asJson = (v, node) => JSON.stringify(toJson(v, node));

    const isNull = (at) => {
        if (at.kind === 'column') {
            return sql(`(${id(at.column.name)} IS NULL AND JSON_CONTAINS_PATH(\`_extra\`, 'one', ${quote(overflow(at.column))}) IS NOT TRUE)`);
        }
        if (at.kind === 'value') return sql(`(${valueOf(at)} IS NULL OR JSON_TYPE(${valueOf(at)}) = 'NULL')`);
        return ANY;
    };
    const exists = (at) => {
        if (at.kind === 'column' || !at.steps.length) {
            return sql(`(${id(at.column.name)} IS NOT NULL OR JSON_CONTAINS_PATH(\`_extra\`, 'one', ${quote(overflow(at.column))}, ${quote(explicitNull(at.column))}) IS TRUE)`);
        }
        if (at.kind === 'value') return sql(`(${valueOf(at)} IS NOT NULL)`);
        return ANY;
    };

    /** field in [values]; none of the values is null or a regular expression. */
    const oneOf = (at, values) => {
        if (!values.length) return NO;
        if (values.some((v) => typeRank(v) === 4 || typeRank(v) === 5 || typeRank(v) === 6)) return ANY;
        const fitting = values.filter((v) => fits(v, at.type));
        if (at.kind === 'column') {
            const c = id(at.column.name);
            const tests = [];
            if (fitting.length) {
                const params = fitting.map((v) => toSql(v, at.type));
                const text = at.type === 'str';
                if (text && collate === null) return ANY;
                const left = text && collate ? `${c} COLLATE ${collate}` : c;
                tests.push(sql(params.length === 1 ? `${left} = ?` : `${left} IN (?)`, params.length === 1 ? params : [params], !(text && collate)));
            }
            // A value of another type can only be in `_extra`.
            if (fitting.length < values.length) tests.push(sql('`_extra` IS NOT NULL', [], false));
            return join(tests, 'OR');
        }
        if (at.type === 'str' && collate !== undefined) return ANY;
        if (at.kind === 'value') {
            if (values.length === 1) return sql(`${valueOf(at)} = CAST(? AS JSON)`, [asJson(values[0], at.node)]);
            return sql(`JSON_CONTAINS(CAST(? AS JSON), ${valueOf(at)})`, [`[${values.map((v) => asJson(v, at.node)).join()}]`]);
        }
        // JSON_OVERLAPS misses matches when the values are of different types, so it only gets long lists of one type.
        const [many, single] = fitting.length > 10 ? [fitting, values.filter((v) => !fitting.includes(v))] : [[], values];
        return join([
            ...(many.length ? [sql(`JSON_OVERLAPS(${listOf(at)}, CAST(? AS JSON))`, [`[${many.map((v) => asJson(v, at.node)).join()}]`])] : []),
            ...single.map((v) => sql(`JSON_CONTAINS(${listOf(at)}, CAST(? AS JSON))`, [asJson(v, at.node)])),
        ], 'OR');
    };

    const regex = (at, re) => {
        const source = withRegex ? portableRegex(re) : null;
        const flags = `${re.flags.includes('i') ? 'i' : 'c'}${re.flags.includes('m') ? 'm' : ''}${re.flags.includes('s') ? 'n' : ''}`;
        if (at.type !== 'str') return at.kind === 'column' ? sql('`_extra` IS NOT NULL', [], false) : ANY;
        if (at.kind === 'column') {
            const c = id(at.column.name);
            return source === null ? sql(`${c} IS NOT NULL OR \`_extra\` IS NOT NULL`, [], false) : sql(`REGEXP_LIKE(${c}, ?, '${flags}')`, [source]);
        }
        if (at.kind === 'value' && source !== null) return sql(`(JSON_TYPE(${valueOf(at)}) = 'STRING' AND REGEXP_LIKE(JSON_UNQUOTE(${valueOf(at)}), ?, '${flags}'))`, [source]);
        return ANY;
    };

    const equal = (at, value) => {
        if (value === null || value === undefined) return isNull(at);
        if (value instanceof RegExp) return regex(at, value);
        return oneOf(at, [value]);
    };

    const condition = (at, op, arg, all) => {
        switch (op) {
            case '$eq': return equal(at, arg);
            case '$ne': return not(equal(at, arg));
            case '$in': case '$nin': {
                if (!Array.isArray(arg)) return ANY;
                const plain = arg.filter((v) => v !== null && v !== undefined && !(v instanceof RegExp));
                const tests = [];
                if (plain.length) tests.push(oneOf(at, plain));
                if (arg.some((v) => v === null || v === undefined)) tests.push(isNull(at));
                arg.filter((v) => v instanceof RegExp).forEach((re) => tests.push(regex(at, re)));
                const any = join(tests, 'OR');
                return op === '$in' ? any : not(any);
            }
            case '$gt': case '$gte': case '$lt': case '$lte': {
                if (arg === null || arg === undefined) return op === '$gte' || op === '$lte' ? isNull(at) : NO;
                if (!fits(arg, at.type)) return at.kind === 'column' && !['bin'].includes(at.type) ? sql('`_extra` IS NOT NULL', [], false) : ANY;
                if (at.type === 'str' && collate !== undefined) return ANY;
                if (at.kind === 'column') return at.type === 'bin' ? ANY : sql(`${id(at.column.name)} ${RANGE[op]} ?`, [toSql(arg, at.type)]);
                if (at.kind !== 'value') return ANY;
                const types = { num: "'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL'", str: "'STRING'", date: "'STRING'", oid: "'STRING'", bool: "'BOOLEAN'" }[at.type];
                return sql(`(JSON_TYPE(${valueOf(at)}) IN (${types}) AND ${valueOf(at)} ${RANGE[op]} CAST(? AS JSON))`, [asJson(arg, at.node)]);
            }
            case '$exists': return arg ? exists(at) : not(exists(at));
            case '$regex': return regex(at, toRegExp(arg, all.$options));
            case '$options': return YES;
            case '$not': return not(arg instanceof RegExp ? regex(at, arg) : conditions(at, arg));
            case '$size': return at.whole ? sql(`(JSON_TYPE(${valueOf(at)}) = 'ARRAY' AND JSON_LENGTH(${valueOf(at)}) = ?)`, [Number(arg)]) : ANY;
            case '$type':
                if (at.kind === 'column' && { string: 'str', objectId: 'oid', date: 'date', bool: 'bool', number: 'num' }[arg] === at.type) return sql(`${id(at.column.name)} IS NOT NULL`);
                return ANY;
            default: return ANY;
        }
    };
    const conditions = (at, spec) => join(Object.keys(spec).map((op) => condition(at, op, spec[op], spec)), 'AND');

    const whole = (spec) => join(Object.keys(spec || {}).map((key) => {
        const value = spec[key];
        if (key === '$and') return join(value.map(whole), 'AND');
        if (key === '$or') return join(value.map(whole), 'OR');
        if (key === '$nor') return not(join(value.map(whole), 'OR'));
        if (key.startsWith('$')) return ANY;
        const at = locate(table, key);
        if (!at) return ANY;
        if (at.kind === 'object') {
            if (isPlain(value) && isOperatorObject(value)) {
                return join(Object.keys(value).map((op) => (['$exists', '$size'].includes(op) && !at.lists && !at.steps.length ? condition(at, op, value[op], value) : ANY)), 'AND');
            }
            return ANY;
        }
        return isOperatorObject(value) ? conditions(at, value) : equal(at, value);
    }), 'AND');

    return whole(filter);
};

/** ORDER BY terms, or null when the rows have to be sorted in JavaScript. */
const orderBy = (table, entries, collation) => {
    const collate = collationOf(collation);
    const terms = [];
    for (const [path, direction] of entries) {
        const at = locate(table, path);
        if (!at || at.kind !== 'column' || at.type === 'bin' || (at.type === 'str' && collate === null)) return null;
        terms.push(`${id(at.column.name)}${at.type === 'str' && collate ? ` COLLATE ${collate}` : ''} ${direction < 0 ? 'DESC' : 'ASC'}`);
    }
    return terms;
};

/** The top-level fields a filter looks at. */
const rootsOf = (filter, into = new Set()) => {
    for (const key of Object.keys(filter || {})) {
        if (['$and', '$or', '$nor'].includes(key)) filter[key].forEach((part) => rootsOf(part, into));
        else if (key === '$expr') expressionRoots(filter[key], into);
        else if (!key.startsWith('$')) into.add(key.split('.')[0]);
    }
    return into;
};
/** The top-level fields an aggregation expression reads; '*' for the whole document. */
const expressionRoots = (e, into = new Set()) => {
    if (typeof e === 'string') {
        if (/^\$\$(ROOT|CURRENT)/.test(e)) into.add('*');
        else if (e.startsWith('$') && !e.startsWith('$$')) into.add(e.slice(1).split('.')[0]);
    } else if (Array.isArray(e)) e.forEach((item) => expressionRoots(item, into));
    else if (isPlain(e)) Object.values(e).forEach((item) => expressionRoots(item, into));
    return into;
};

module.exports = { translate, orderBy, rootsOf, expressionRoots, clean, isOid };
