// The collection methods Mongoose calls, on one MySQL table.
const { EventEmitter } = require('node:events');
const { ObjectId, MongoServerError, MongoBulkWriteError } = require('mongodb');
const { WriteError, BulkWriteResult } = require('mongodb/lib/bulk/common');
const { id, toRow, fromRow, fits, toSql } = require('./tables');
const { translate, orderBy, rootsOf } = require('./where');
const { clean, keyOf, sortDocs, sortEntries, collatorOf, leaves, isPlain, unsupported } = require('./values');
const { compile } = require('./match');
const { applyUpdate, upsertDocument, isReplacement } = require('./update');
const { aggregate, compileProjection } = require('./aggregate');

const ROWS_PER_INSERT = 500;
const BYTES_PER_INSERT = 4 * 1024 * 1024;
const OPS_PER_TRANSACTION = 200;

/** The cursor a find or aggregate returns. The rows are read when the first one is asked for. */
class Cursor extends EventEmitter {
    constructor(load) { super(); this.load = load; this.rows = null; this.at = 0; this.closed = false; }

    async toArray() { if (!this.rows) this.rows = await this.load(); const rest = this.rows.slice(this.at); this.at = this.rows.length; return rest; }

    async next() {
        if (this.closed) return null;
        if (!this.rows) this.rows = await this.load();
        return this.at < this.rows.length ? this.rows[this.at++] : null;
    }

    async hasNext() { if (!this.rows) this.rows = await this.load(); return this.at < this.rows.length; }

    async close() { this.closed = true; this.rows = []; this.emit('close'); }

    addCursorFlag() { return this; }

    async* [Symbol.asyncIterator]() { for (let doc = await this.next(); doc !== null; doc = await this.next()) yield doc; }
}

/** Runs work(true); when MySQL refuses or gives up on a regular expression, again with those left to JavaScript. */
const withRegexFallback = async (work) => {
    try { return await work(true); } catch (error) {
        if (!String(error.code).startsWith('ER_REGEXP')) throw error;
        return work(false);
    }
};

class MysqlCollection {
    constructor(client, name) { this.client = client; this.name = name; this.collectionName = name; }

    get namespace() { return `${this.client.databaseName}.${this.name}`; }

    async table() { await this.client.ensureTable(this.name); return this.client.table(this.name); }

    // ---- Reading ----

    /**
     * The documents matching a filter. options: sort, skip, limit, projection, columns (Set of fields
     * to load), collation, session, query (function to run SQL with), lock (for a following update).
     */
    select(filter, options = {}) { return withRegexFallback((withRegex) => this.read(filter, options, withRegex)); }

    async read(filter, options, withRegex) {
        const table = await this.table();
        const run = options.query || ((text, params) => this.client.run(text, params, options.session));
        const where = translate(table, filter, options.collation, withRegex);
        const entries = sortEntries(options.sort);
        const skip = Number(options.skip || 0);
        const limit = Math.abs(Number(options.limit || 0));
        const projection = compileProjection(options.projection);

        let columns = [...table.columns.keys()];
        const wanted = options.columns || projection.roots;
        if (wanted) {
            const needed = new Set(['_id', ...wanted, ...entries.map(([p]) => p.split('.')[0]), ...(where.exact ? [] : rootsOf(filter))]);
            if (!needed.has('*')) columns = columns.filter((c) => needed.has(c));
        } else if (projection.omitted.length) {
            const inUse = new Set(['_id', ...entries.map(([p]) => p.split('.')[0]), ...(where.exact ? [] : rootsOf(filter))]);
            columns = columns.filter((c) => inUse.has(c) || !projection.omitted.includes(c));
        }
        const list = [...columns, '_extra'].map(id).join(', ');
        const from = `FROM ${id(this.name)} WHERE ${where.sql}`;
        const lock = options.lock ? ' FOR UPDATE' : '';
        const read = async (text, params) => (await run(text, params))[0].map((row) => fromRow(table, row));

        const order = orderBy(table, entries, options.collation);
        const paged = skip || limit;
        let docs;
        if (where.exact && order && paged) {
            if (limit === 1 && !skip && !entries.length) {
                docs = await read(`SELECT ${list} ${from} LIMIT 1${lock}`, where.params);
            } else {
                // First the ids of the page, then its rows: sorting whole rows with long texts is slow.
                const terms = entries.some(([p]) => p === '_id') ? order : [...order, '`_id` ASC'];
                const [ids] = await run(`SELECT \`_id\` ${from} ORDER BY ${terms.join(', ')} LIMIT ? OFFSET ?`, [...where.params, limit || 1e15, skip]);
                if (!ids.length) return [];
                const place = new Map(ids.map((row, i) => [row._id, i]));
                docs = await read(`SELECT ${list} FROM ${id(this.name)} WHERE \`_id\` IN (?)${lock}`, [[...place.keys()]]);
                docs.sort((a, b) => place.get(String(a._id)) - place.get(String(b._id)));
            }
        } else {
            docs = await read(`SELECT ${list} ${from}${lock}`, where.params);
            if (!where.exact) docs = docs.filter(compile(filter, options.collation));
            docs = sortDocs(docs, { _id: 1 });
            if (entries.length) docs = sortDocs(docs, entries, collatorOf(options.collation));
            if (paged) docs = docs.slice(skip, limit ? skip + limit : undefined);
        }
        return options.projection ? docs.map(projection.apply) : docs;
    }

    find(filter, options = {}) {
        const query = clean(filter || {}, null);
        const settings = { ...options, projection: clean(options.projection || options.fields) };
        return new Cursor(() => this.select(query, settings));
    }

    async findOne(filter, options = {}) { return (await this.find(filter, { ...options, limit: 1 }).toArray())[0] || null; }

    countDocuments(filter, options = {}) { return withRegexFallback((withRegex) => this.count(filter, options, withRegex)); }

    async count(filter, options, withRegex) {
        const table = await this.table();
        const query = clean(filter || {}, null);
        const where = translate(table, query, options.collation, withRegex);
        const skip = Number(options.skip || 0);
        const limit = Number(options.limit || 0);
        let count;
        if (where.exact) [[{ count }]] = await this.client.run(`SELECT COUNT(*) AS count FROM ${id(this.name)} WHERE ${where.sql}`, where.params, options.session);
        else count = (await this.select(query, { session: options.session, collation: options.collation, columns: rootsOf(query) })).length;
        count = Math.max(count - skip, 0);
        return limit ? Math.min(count, limit) : count;
    }

    estimatedDocumentCount(options) { return this.countDocuments({}, { session: options && options.session }); }

    distinct(field, filter, options = {}) { return withRegexFallback((withRegex) => this.distinctValues(field, filter, options, withRegex)); }

    async distinctValues(field, filter, options, withRegex) {
        const parts = field.split('.');
        const table = await this.table();
        const query = clean(filter || {}, null);
        const where = translate(table, query, options.collation, withRegex);
        const column = table.columns.get(field);
        const seen = new Map();
        if (column && column.scalar && column.node.t !== 'bin' && where.exact && !options.collation) {
            const [rows] = await this.client.run(`SELECT DISTINCT ${id(field)}, \`_extra\` FROM ${id(this.name)} WHERE ${where.sql}`, where.params, options.session);
            for (const doc of rows.map((row) => fromRow(table, row))) if (doc[field] !== undefined) seen.set(keyOf(doc[field]), doc[field]);
        } else {
            const docs = await this.select(query, { session: options.session, collation: options.collation, columns: new Set([parts[0], ...rootsOf(query)]) });
            for (const leaf of docs.flatMap((doc) => leaves(doc, parts))) for (const v of Array.isArray(leaf) ? leaf : [leaf]) if (v !== undefined && !seen.has(keyOf(v))) seen.set(keyOf(v), v);
        }
        return sortDocs([...seen.values()].map((v) => ({ v })), { v: 1 }).map(({ v }) => v);
    }

    aggregate(pipeline, options = {}) {
        if (!Array.isArray(pipeline)) pipeline = [pipeline];
        const stages = clean(pipeline, null);
        const context = { collection: (name) => this.client.collection(name), options: { session: options.session, collation: options.collation }, vars: {} };
        return new Cursor(() => aggregate(this, stages, context));
    }

    // ---- Writing: rows ----

    async insertRows(run, docs) {
        const table = this.client.table(this.name);
        const names = [...table.columns.keys(), '_extra'];
        const rows = docs.map((doc) => { const row = toRow(table, doc); return names.map((n) => row[n]); });
        await run(`INSERT INTO ${id(this.name)} (${names.map(id).join(', ')}) VALUES ?`, [rows]);
    }

    async insertRow(run, doc) {
        try { await this.insertRows(run, [doc]); } catch (error) { throw this.asMongoError(error, doc); }
    }

    /** Writes the columns in which two versions of a document differ; false when there are none. */
    async writeChanges(run, before, after) {
        const table = this.client.table(this.name);
        const old = toRow(table, before);
        const next = toRow(table, after);
        const same = (a, b) => a === b || (a instanceof Date && b instanceof Date && a.getTime() === b.getTime()) || (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b));
        const changed = Object.keys(next).filter((name) => !same(old[name], next[name]));
        if (!changed.length) return false;
        try {
            await run(`UPDATE ${id(this.name)} SET ${changed.map((n) => `${id(n)} = ?`).join(', ')} WHERE \`_id\` = ?`, [...changed.map((n) => next[n]), old._id]);
        } catch (error) { throw this.asMongoError(error, after); }
        return true;
    }

    asMongoError(error, doc) { return error.code === 'ER_DUP_ENTRY' ? this.client.duplicateError(this.name, error, doc) : error; }

    // ---- Writing: operations. Each works inside the transaction `run` belongs to. ----

    /**
     * { $set: { plain columns } } on an exact filter needs no reading first.
     * Returns null when the update is not that simple.
     */
    async quickUpdate(run, filter, update, options, many) {
        const table = this.client.table(this.name);
        const ops = Object.keys(update).filter((op) => op !== '$setOnInsert' && Object.keys(update[op]).length);
        if (options.upsert || ops.length !== 1 || ops[0] !== '$set') return null;
        const columns = Object.keys(update.$set).map((name) => table.columns.get(name));
        if (columns.some((c) => !c || !c.scalar || c.name === '_id' || !fits(update.$set[c.name], c.node.t))) return null;
        const where = translate(table, filter, options.collation, false);
        if (!where.exact) return null;
        const paths = columns.flatMap((c) => [`$.f.${JSON.stringify(c.name)}`, `$.n.${JSON.stringify(c.name)}`]);
        // A row that keeps one of these fields in `_extra` goes the long way.
        const plain = '(`_extra` IS NULL OR NOT JSON_CONTAINS_PATH(`_extra`, \'one\', ?))';
        const [[{ odd }]] = await run(`SELECT EXISTS(SELECT 1 FROM ${id(this.name)} WHERE (${where.sql}) AND NOT ${plain}) AS odd`, [...where.params, paths]);
        if (odd) return null;
        const [result] = await run(`UPDATE ${id(this.name)} SET ${columns.map((c) => `${id(c.name)} = ?`).join(', ')} WHERE (${where.sql})${many ? '' : ' LIMIT 1'}`,
            [...columns.map((c) => toSql(update.$set[c.name], c.node.t)), ...where.params]);
        return { matchedCount: result.affectedRows, modifiedCount: result.changedRows, upsertedCount: 0, upsertedId: null };
    }

    async doUpdate(run, filter, update, options, many) {
        if (!isReplacement(update) || !Object.keys(update).length) {
            try {
                const quick = await this.quickUpdate(run, filter, update, options, many);
                if (quick) return quick;
            } catch (error) {
                if (error.code !== 'ER_DUP_ENTRY') throw error;
                // Falls through: the row by row way reports which values are taken.
            }
        }
        const { docs, inserted } = await this.lockOrInsert(run, filter, update, options, many);
        if (inserted) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
        let modifiedCount = 0;
        for (const doc of docs) {
            const next = applyUpdate(doc, update, { filter, arrayFilters: options.arrayFilters, collation: options.collation });
            if (await this.writeChanges(run, doc, next)) modifiedCount += 1;
        }
        return { matchedCount: docs.length, modifiedCount, upsertedCount: 0, upsertedId: null };
    }

    /** The matching documents, locked for writing; with upsert, the new document when there are none. */
    async lockOrInsert(run, filter, update, options, many) {
        const read = () => this.select(filter, { query: run, lock: true, collation: options.collation, ...(many ? {} : { limit: 1, sort: options.sort }) });
        // A page is found by its ids first, so the match is checked again on the locked rows.
        const fresh = async () => {
            const docs = await read();
            return many || !options.sort || !docs.length ? docs : docs.filter(compile(filter, options.collation));
        };
        for (let attempt = 1; ; attempt += 1) {
            const docs = await fresh();
            if (docs.length || !options.upsert) return { docs };
            const inserted = upsertDocument(filter, update, { arrayFilters: options.arrayFilters, collation: options.collation });
            try {
                await this.insertRow(run, inserted);
                return { docs: [], inserted };
            } catch (error) {
                // Another request created it in between: update that one.
                if (error.code !== 11000 || attempt >= 3 || !(await fresh()).length) throw error;
            }
        }
    }

    async doDelete(run, filter, options, many) {
        const where = translate(this.client.table(this.name), filter, options.collation, false);
        if (where.exact) {
            const [result] = await run(`DELETE FROM ${id(this.name)} WHERE ${where.sql}${many ? '' : ' LIMIT 1'}`, where.params);
            return { deletedCount: result.affectedRows };
        }
        const docs = await this.select(filter, { query: run, lock: true, collation: options.collation, columns: rootsOf(filter), ...(many ? {} : { limit: 1 }) });
        if (docs.length) await run(`DELETE FROM ${id(this.name)} WHERE \`_id\` IN (?)`, [docs.map((d) => String(d._id))]);
        return { deletedCount: docs.length };
    }

    async write(session, work) { await this.table(); return this.client.atomic(session, work); }

    // ---- Writing: the MongoDB methods ----

    async insertOne(doc, options = {}) {
        if (doc._id === undefined) doc._id = new ObjectId();
        await this.table();
        await this.insertRow((text, params) => this.client.run(text, params, options.session), clean(doc));
        return { acknowledged: true, insertedId: doc._id };
    }

    insertMany(docs, options = {}) { return this.bulkWrite(docs.map((document) => ({ insertOne: { document } })), options); }

    async updateOne(filter, update, options = {}) { return this.update(filter, update, options, false); }

    async updateMany(filter, update, options = {}) { return this.update(filter, update, options, true); }

    async replaceOne(filter, doc, options = {}) { return this.update(filter, doc, options, false); }

    async update(filter, update, options, many) {
        const query = clean(filter || {}, null);
        const change = clean(update);
        const settings = { ...options, arrayFilters: clean(options.arrayFilters) };
        return { acknowledged: true, ...await this.write(options.session, (run) => this.doUpdate(run, query, change, settings, many)) };
    }

    async deleteOne(filter, options = {}) { return { acknowledged: true, ...await this.write(options.session, (run) => this.doDelete(run, clean(filter || {}, null), options, false)) }; }

    async deleteMany(filter, options = {}) { return { acknowledged: true, ...await this.write(options.session, (run) => this.doDelete(run, clean(filter || {}, null), options, true)) }; }

    async findOneAndUpdate(filter, update, options = {}) {
        const query = clean(filter || {}, null);
        const change = clean(update);
        const settings = { ...options, arrayFilters: clean(options.arrayFilters) };
        const { before, after, inserted } = await this.write(options.session, async (run) => {
            const found = await this.lockOrInsert(run, query, change, settings, false);
            if (found.inserted) return { before: null, after: found.inserted, inserted: found.inserted };
            if (!found.docs.length) return { before: null, after: null };
            const [doc] = found.docs;
            const next = applyUpdate(doc, change, { filter: query, arrayFilters: settings.arrayFilters, collation: options.collation });
            await this.writeChanges(run, doc, next);
            return { before: doc, after: next };
        });
        const value = this.shape(options.returnDocument === 'after' || options.returnOriginal === false ? after : before, options);
        if (!options.includeResultMetadata) return value;
        return { value, lastErrorObject: { n: after ? 1 : 0, updatedExisting: Boolean(before), ...(inserted ? { upserted: inserted._id } : {}) }, ok: 1 };
    }

    findOneAndReplace(filter, doc, options) { return this.findOneAndUpdate(filter, doc, options); }

    async findOneAndDelete(filter, options = {}) {
        const query = clean(filter || {}, null);
        const doc = await this.write(options.session, async (run) => {
            const [found] = await this.select(query, { query: run, lock: true, limit: 1, sort: options.sort, collation: options.collation });
            if (found) await run(`DELETE FROM ${id(this.name)} WHERE \`_id\` = ?`, [String(found._id)]);
            return found || null;
        });
        const value = this.shape(doc, options);
        return options.includeResultMetadata ? { value, lastErrorObject: { n: doc ? 1 : 0 }, ok: 1 } : value;
    }

    shape(doc, options) { return doc && options.projection ? compileProjection(clean(options.projection)).apply(doc) : doc; }

    async bulkWrite(operations, options = {}) {
        const ordered = options.ordered !== false && options.ordered !== 0;
        await this.table();
        const ops = operations.map((op) => {
            const [type] = Object.keys(op);
            const spec = op[type];
            if (type === 'insertOne') {
                const document = spec.document || spec;
                if (document._id === undefined) document._id = new ObjectId();
                return { type, doc: clean(document), given: document };
            }
            return { type, filter: clean(spec.filter || {}, null), update: clean(spec.update || spec.replacement), options: { upsert: spec.upsert, collation: spec.collation, arrayFilters: clean(spec.arrayFilters) } };
        });
        const total = { ok: 1, writeErrors: [], writeConcernErrors: [], insertedIds: [], nInserted: 0, nUpserted: 0, nMatched: 0, nModified: 0, nRemoved: 0, upserted: [] };
        ops.forEach((op, index) => { if (op.type === 'insertOne') total.insertedIds.push({ index, _id: op.given._id }); });

        let at = 0;
        while (at < ops.length) {
            const from = at;
            const isInsert = ops[from].type === 'insertOne';
            let bytes = 0;
            while (at < ops.length && at - from < (isInsert ? ROWS_PER_INSERT : OPS_PER_TRANSACTION) && (ops[at].type === 'insertOne') === isInsert && (at === from || bytes < BYTES_PER_INSERT)) {
                if (isInsert) bytes += sizeOf(ops[at].doc);
                at += 1;
            }
            const part = await this.write(options.session, (run) => (isInsert ? this.bulkInsert(run, ops, from, at, ordered) : this.bulkChange(run, ops, from, at, ordered)));
            for (const key of ['nInserted', 'nUpserted', 'nMatched', 'nModified', 'nRemoved']) total[key] += part[key] || 0;
            total.upserted.push(...part.upserted || []);
            total.writeErrors.push(...part.errors);
            if (ordered && part.errors.length) break;
        }
        const result = Object.assign(new BulkWriteResult(total, ordered), { acknowledged: true });
        if (total.writeErrors.length) {
            const [first] = total.writeErrors;
            throw new MongoBulkWriteError({ message: first.errmsg, code: first.code, writeErrors: total.writeErrors }, result);
        }
        return result;
    }

    async bulkInsert(run, ops, from, to, ordered) {
        const part = { nInserted: 0, errors: [] };
        try {
            await this.insertRows(run, ops.slice(from, to).map((op) => op.doc));
            part.nInserted = to - from;
            return part;
        } catch (error) { if (error.code !== 'ER_DUP_ENTRY') throw error; }
        // One of them is a duplicate, so none was stored: one at a time finds out which.
        for (let i = from; i < to; i += 1) {
            try { await this.insertRow(run, ops[i].doc); part.nInserted += 1; } catch (error) {
                part.errors.push(writeError(error, i, ops[i].given));
                if (ordered) break;
            }
        }
        return part;
    }

    async bulkChange(run, ops, from, to, ordered) {
        const part = { nUpserted: 0, nMatched: 0, nModified: 0, nRemoved: 0, upserted: [], errors: [] };
        for (let i = from; i < to; i += 1) {
            const { type, filter, update, options } = ops[i];
            try {
                if (type === 'updateOne' || type === 'updateMany' || type === 'replaceOne') {
                    const done = await this.doUpdate(run, filter, update, options, type === 'updateMany');
                    part.nMatched += done.matchedCount;
                    part.nModified += done.modifiedCount;
                    if (done.upsertedCount) { part.nUpserted += 1; part.upserted.push({ index: i, _id: done.upsertedId }); }
                } else if (type === 'deleteOne' || type === 'deleteMany') {
                    part.nRemoved += (await this.doDelete(run, filter, options, type === 'deleteMany')).deletedCount;
                } else unsupported(`bulk operation ${type}`);
            } catch (error) {
                part.errors.push(writeError(error, i, { q: filter, u: update }));
                if (ordered) break;
            }
        }
        return part;
    }

    // ---- Indexes ----

    createIndex(fields, options) { return this.client.createIndex(this.name, fields, options); }

    ensureIndex(fields, options) { return this.createIndex(fields, options); }

    async createIndexes(list) { const names = []; for (const { key, ...options } of list) names.push(await this.createIndex(key, options)); return names; }

    dropIndex(name) { return this.client.dropIndex(this.name, name); }

    async indexes() {
        return [{ v: 2, key: { _id: 1 }, name: '_id_' }, ...[...(this.client.indexes.get(this.name) || new Map()).values()].map(({ key, name, unique }) => ({ v: 2, key, name, ...(unique ? { unique } : {}) }))];
    }

    listIndexes() { return new Cursor(() => this.indexes()); }

    async indexInformation() { return Object.fromEntries((await this.indexes()).map(({ name, key }) => [name, Object.entries(key)])); }

    async drop() { await this.client.dropTable(this.name); return true; }

    watch() { return unsupported('watching for changes'); }
}

const sizeOf = (v) => {
    if (typeof v === 'string') return v.length;
    if (v && v._bsontype === 'Binary') return v.length() * 2;
    if (Array.isArray(v)) return v.reduce((sum, x) => sum + sizeOf(x), 8);
    if (isPlain(v)) return Object.values(v).reduce((sum, x) => sum + sizeOf(x) + 16, 8);
    return 24;
};

/** Failures of one operation of a bulk write; anything that is not about its data stops the whole write. */
const writeError = (error, index, op) => {
    if (!(error instanceof MongoServerError) || error.code === 112) throw error;
    return new WriteError({ index, code: error.code, errmsg: error.message, errInfo: undefined, op });
};

module.exports = { MysqlCollection, Cursor };
