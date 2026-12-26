// How a Mongoose schema becomes a MySQL table, and how documents become rows.
//
//   - every plain top-level field is a real column (text, number, date, boolean, 24-character id)
//   - nested objects and lists are JSON columns; ids and dates inside them are plain strings
//   - `_extra` keeps what does not fit: fields the schema does not know, values of another type
//     than the schema says ("f"), and fields that are explicitly null ("n")
const crypto = require('node:crypto');
const { ObjectId, Binary, Decimal128, isOid, isBinary, isPlain, unsupported } = require('./values');

const KEY_LENGTH = 500; // characters of an indexed text column
const MAX_KEY_BYTES = 3072;

const id = (name) => `\`${String(name).replace(/`/g, '``')}\``;

const SCALARS = { ObjectId: 'oid', ObjectID: 'oid', String: 'str', Number: 'num', Date: 'date', Boolean: 'bool', Buffer: 'bin' };

const typeNode = (type) => {
    if (type.schema && type.$isMongooseDocumentArray) return { t: 'arr', of: schemaNode(type.schema) };
    if (type.schema) return schemaNode(type.schema);
    if (type.instance === 'Array') {
        const inner = type.embeddedSchemaType || type.caster;
        return { t: 'arr', of: inner && inner.instance ? typeNode(inner) : { t: 'any' } };
    }
    return { t: SCALARS[type.instance] || 'any' };
};
const schemaNode = (schema) => {
    const root = { t: 'obj', fields: {} };
    schema.eachPath((path, type) => {
        const parts = path.split('.');
        let at = root;
        for (const part of parts.slice(0, -1)) {
            at.fields[part] = at.fields[part] || { t: 'obj', fields: {} };
            at = at.fields[part];
        }
        // Map values are declared as 'field.$*': the map itself is already in the list.
        if (at.t === 'obj' && !parts.includes('$*')) at.fields[parts[parts.length - 1]] = typeNode(type);
    });
    return root;
};
const hasFreeForm = (node) => node.t === 'any' || (node.t === 'arr' && hasFreeForm(node.of)) || (node.t === 'obj' && Object.values(node.fields).some(hasFreeForm));

// ---- JSON ----

/** A document value as JSON. Values the schema does not announce are tagged, so they come back as they were. */
const toJson = (v, node = { t: 'any' }) => {
    if (v === null || v === undefined) return null;
    if (isOid(v)) return node.t === 'oid' ? v.toString() : { $oid: v.toString() };
    if (v instanceof Date) return node.t === 'date' && !Number.isNaN(v.getTime()) ? v.toISOString() : { $date: Number.isNaN(v.getTime()) ? null : v.toISOString() };
    if (typeof v === 'string') return node.t === 'oid' || node.t === 'date' ? { $str: v } : v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : { $num: String(v) };
    if (typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.map((item) => toJson(item, node.t === 'arr' ? node.of : undefined));
    if (isBinary(v)) return { $bin: (Buffer.isBuffer(v) ? v : Buffer.from(v.buffer)).toString('base64') };
    if (v._bsontype === 'Decimal128') return { $dec: v.toString() };
    if (!isPlain(v)) return unsupported(`storing a ${v._bsontype || v.constructor.name}`);
    const out = {};
    for (const key of Object.keys(v)) out[key] = toJson(v[key], node.t === 'obj' ? node.fields[key] : undefined);
    return Object.keys(v).some((k) => k.startsWith('$')) ? { $obj: out } : out;
};

const untag = { $oid: (v) => new ObjectId(v), $date: (v) => new Date(v === null ? NaN : v), $str: (v) => v, $num: Number, $bin: (v) => new Binary(Buffer.from(v, 'base64')), $dec: (v) => Decimal128.fromString(v) };
const plainObject = (v, node) => {
    const out = {};
    // MySQL does not keep the order of keys in JSON columns: the schema order is used first.
    if (node.t === 'obj') for (const key of Object.keys(node.fields)) if (Object.hasOwn(v, key)) out[key] = fromJson(v[key], node.fields[key]);
    for (const key of Object.keys(v)) if (!Object.hasOwn(out, key)) out[key] = fromJson(v[key], node.t === 'obj' ? node.fields[key] : undefined);
    return out;
};
const fromJson = (v, node = { t: 'any' }) => {
    if (v === null) return null;
    if (typeof v === 'string') {
        if (node.t === 'oid') return new ObjectId(v);
        return node.t === 'date' ? new Date(v) : v;
    }
    if (typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((item) => fromJson(item, node.t === 'arr' ? node.of : undefined));
    const keys = Object.keys(v);
    if (keys.length === 1) {
        if (untag[keys[0]]) return untag[keys[0]](v[keys[0]]);
        if (keys[0] === '$obj') return plainObject(v.$obj, node);
    }
    return plainObject(v, node);
};

// ---- Columns ----

const MIN_DATE = Date.UTC(1000, 0, 1);
const MAX_DATE = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/** Whether a value can be kept in a column of this type (else it goes to `_extra`). */
const fits = (v, t) => {
    switch (t) {
        case 'oid': return isOid(v);
        case 'str': return typeof v === 'string';
        case 'num': return typeof v === 'number' && Number.isFinite(v);
        case 'bool': return typeof v === 'boolean';
        case 'date': return v instanceof Date && v.getTime() >= MIN_DATE && v.getTime() <= MAX_DATE;
        case 'bin': return isBinary(v);
        default: return true; // JSON holds anything
    }
};
const toSql = (v, t) => {
    switch (t) {
        case 'oid': return v.toString();
        case 'bool': return v ? 1 : 0;
        case 'bin': return Buffer.isBuffer(v) ? v : Buffer.from(v.buffer);
        case 'str': case 'num': case 'date': return v;
        default: return unsupported(`column type ${t}`);
    }
};

const COLUMN_TYPES = {
    oid: 'CHAR(24) CHARACTER SET ascii COLLATE ascii_bin', num: 'DOUBLE', date: 'DATETIME(3)', bool: 'TINYINT(1)', bin: 'LONGBLOB',
    str: 'MEDIUMTEXT', key: `VARCHAR(${KEY_LENGTH})`, json: 'JSON',
    // Free-form data keeps its key order, which the JSON type would not.
    free: 'LONGTEXT',
};

const describe = (name, schema) => {
    const table = { name, columns: new Map(), node: { t: 'obj', fields: {} } };
    if (schema) table.node = schemaNode(schema);
    table.node.fields = { _id: { t: 'oid' }, ...table.node.fields }; // first column, the schema's own type
    const indexed = new Set(['_id']);
    if (schema) for (const [fields] of schema.indexes()) Object.keys(fields).filter((f) => fields[f] !== 'text').forEach((f) => indexed.add(f));
    const lower = new Map();
    for (const [field, node] of Object.entries(table.node.fields)) {
        const clash = lower.get(field.toLowerCase());
        if (clash) throw new Error(`${name}: the fields ${clash} and ${field} differ only in upper/lower case, which MySQL columns cannot do`);
        lower.set(field.toLowerCase(), field);
        const scalar = Object.values(SCALARS).includes(node.t);
        let type = scalar ? node.t : hasFreeForm(node) ? 'free' : 'json';
        if (type === 'str' && indexed.has(field)) type = 'key';
        table.columns.set(field, { name: field, node, scalar, type });
    }
    return table;
};

const columnSql = (column) => `${id(column.name)} ${COLUMN_TYPES[column.type]}${column.name === '_id' ? ' NOT NULL' : ' NULL'}`;
const createTableSql = (table) => `CREATE TABLE IF NOT EXISTS ${id(table.name)} (\n  ${[
    ...[...table.columns.values()].map(columnSql), '`_extra` JSON NULL', 'PRIMARY KEY (`_id`)',
].join(',\n  ')}\n) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`;

/** One document as { column: sql value }, `_extra` included. */
const toRow = (table, doc) => {
    const row = {};
    const fields = {};
    const nulls = {};
    for (const name of table.columns.keys()) row[name] = null;
    for (const name of Object.keys(doc)) {
        const v = doc[name];
        const column = table.columns.get(name);
        if (v === undefined) continue;
        if (v === null) nulls[name] = 1;
        else if (!column) fields[name] = toJson(v);
        else if (!column.scalar) row[name] = JSON.stringify(toJson(v, column.node));
        else if (fits(v, column.node.t)) row[name] = toSql(v, column.node.t);
        else fields[name] = toJson(v);
    }
    const extra = {};
    if (Object.keys(fields).length) extra.f = fields;
    if (Object.keys(nulls).length) extra.n = nulls;
    row._extra = Object.keys(extra).length ? JSON.stringify(extra) : null;
    return row;
};

const fromRow = (table, row) => {
    const doc = {};
    const extra = row._extra ? JSON.parse(row._extra) : null;
    for (const name of Object.keys(row)) {
        if (name === '_extra') continue;
        const v = row[name];
        if (v === null) {
            if (extra && extra.n && extra.n[name]) doc[name] = null;
            continue;
        }
        const { node, scalar } = table.columns.get(name);
        if (!scalar) doc[name] = fromJson(JSON.parse(v), node);
        else if (node.t === 'oid') doc[name] = new ObjectId(v);
        else if (node.t === 'bool') doc[name] = v === 1;
        else if (node.t === 'bin') doc[name] = new Binary(v);
        else doc[name] = v;
    }
    if (extra) {
        if (extra.f) for (const name of Object.keys(extra.f)) if (Object.hasOwn(row, name) || !table.columns.has(name)) doc[name] = fromJson(extra.f[name]);
        if (extra.n) for (const name of Object.keys(extra.n)) if (!table.columns.has(name)) doc[name] = null;
    }
    return doc;
};

// ---- Indexes ----

const indexName = (fields) => Object.entries(fields).map(([f, d]) => `${f}_${d}`).join('_');
const sqlName = (name) => (name.length <= 60 ? name : `${name.slice(0, 50)}_${crypto.createHash('md5').update(name).digest('hex').slice(0, 9)}`);

/** The SQL condition of a partial index; only the forms the models use. */
const partialSql = (table, filter) => Object.entries(filter).map(([field, value]) => {
    const column = table.columns.get(field);
    if (!column || !column.scalar) return unsupported(`a partial index on ${field}`);
    const spec = isPlain(value) ? value : { $eq: value };
    return Object.entries(spec).map(([op, arg]) => {
        if (op === '$type' && { string: 'str', objectId: 'oid', number: 'num', date: 'date', bool: 'bool' }[arg] === column.node.t) return `${id(field)} IS NOT NULL`;
        if (op === '$exists' && arg === true) return `${id(field)} IS NOT NULL`;
        if (op === '$gt' && arg === '') return `${id(field)} <> ''`;
        if (op === '$eq' && typeof arg === 'boolean') return `${id(field)} = ${arg ? 1 : 0}`;
        return unsupported(`a partial index with ${op}`);
    }).join(' AND ');
}).join(' AND ');

/**
 * The statements for one MongoDB index. MongoDB counts missing fields as equal in a unique index
 * and MySQL does not, so uniqueness is kept by a hash of all fields, next to a normal index for searching.
 */
const indexSql = (table, fields, options, name) => {
    // The MongoDB definition is kept with the index, so it can be listed and dropped by its own name.
    const comment = ` COMMENT '${JSON.stringify({ name, key: fields, ...(options.unique ? { unique: true } : {}) }).replace(/'/g, "''")}'`;
    const columns = [];
    let bytes = 0;
    const names = Object.keys(fields);
    const usable = [];
    for (const field of names) {
        const column = table.columns.get(field);
        if (!column || fields[field] === 'text') break;
        if (!column.scalar) {
            if (!usable.length && names.length === 1 && column.node.t === 'arr' && column.node.of.t === 'oid') {
                return [`ADD INDEX ${id(sqlName(name))} ((CAST(${id(field)} AS CHAR(24) ARRAY)))${comment}`];
            }
            break;
        }
        usable.push(column);
        bytes += { oid: 25, num: 9, date: 8, bool: 2 }[column.node.t] || 0;
    }
    const texts = usable.filter((c) => c.node.t === 'str').length;
    const prefix = texts ? Math.min(KEY_LENGTH, Math.floor((MAX_KEY_BYTES - bytes) / texts / 4) - 1) : 0;
    for (const column of usable) {
        const length = column.node.t === 'str' && (prefix < KEY_LENGTH || column.type !== 'key') ? `(${prefix})` : '';
        columns.push(`${id(column.name)}${length}${fields[column.name] === -1 ? ' DESC' : ''}`);
    }
    const statements = [];
    const plain = `ADD INDEX ${id(sqlName(options.unique ? `${name}_find` : name))} (${columns.join(', ')})`;
    if (columns.length) statements.push(plain);
    if (options.unique) {
        const insensitive = options.collation && Number(options.collation.strength) <= 2;
        const parts = names.map((field) => {
            const column = table.columns.get(field);
            if (!column || !column.scalar) return unsupported(`a unique index on ${field}`);
            const value = insensitive && column.node.t === 'str' ? `LOWER(${id(field)})` : id(field);
            return `IFNULL(CONCAT('=', ${value}), '-')`;
        });
        let hash = `SHA2(CONCAT_WS(CHAR(10), ${parts.join(', ')}), 256)`;
        const conditions = [];
        if (options.partialFilterExpression) conditions.push(partialSql(table, options.partialFilterExpression));
        if (options.sparse) conditions.push(`(${names.map((f) => `${id(f)} IS NOT NULL`).join(' OR ')})`);
        if (conditions.length) hash = `IF(${conditions.join(' AND ')}, ${hash}, NULL)`;
        statements.push(`ADD UNIQUE INDEX ${id(sqlName(name))} ((${hash}))`);
    }
    return statements.map((statement) => statement + comment);
};

module.exports = { id, describe, columnSql, createTableSql, toRow, fromRow, toJson, fromJson, fits, toSql, indexName, sqlName, indexSql, COLUMN_TYPES };
