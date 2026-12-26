// Stands in for the MongoDB client that Mongoose talks to, with MySQL behind it:
// connection pool, tables, transactions.
const { EventEmitter } = require('node:events');
const mysql = require('mysql2/promise');
const { ObjectId, MongoServerError } = require('mongodb');
const { id, describe, columnSql, createTableSql, toRow, fromRow, indexName, sqlName, indexSql } = require('./tables');
const { MysqlCollection } = require('./collection');
const { unsupported } = require('./values');

const isOn = (url, name) => ['1', 'true'].includes(String(url.searchParams.get(name) || '').toLowerCase());
/**
 * How the password travels, from the address:
 *   ?ssl=true                      encrypted, the server's certificate is checked (&sslCa=/path/ca.pem for an own CA)
 *   ?allowPublicKeyRetrieval=true  not encrypted, for a private network only (app and MySQL on the same Docker network)
 */
const securityOf = (url) => {
    if (isOn(url, 'ssl')) return { ssl: url.searchParams.get('sslCa') ? { ca: require('node:fs').readFileSync(url.searchParams.get('sslCa')) } : {} };
    return isOn(url, 'allowPublicKeyRetrieval') ? { allowPublicKeyRetrieval: true } : {};
};

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isConflict = (error) => ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_CHECKREAD'].includes(error && error.code);
const conflictError = (cause) => {
    const error = new MongoServerError({ message: `Write conflict: ${cause.message}`, code: 112, errorLabels: ['TransientTransactionError'] });
    error.cause = cause;
    return error;
};

class ClientSession extends EventEmitter {
    constructor(client) {
        super();
        this.client = client;
        this.id = { id: new ObjectId() };
        this.hasEnded = false;
        this.transaction = { isActive: false, state: 'NO_TRANSACTION', options: {} };
        this.connection = null;
    }

    inTransaction() { return this.transaction.isActive; }

    startTransaction() {
        if (this.transaction.isActive) throw new Error('Transaction already in progress');
        this.transaction = { isActive: true, state: 'STARTING_TRANSACTION', options: {} };
    }

    /** The connection of the running transaction; opened by its first query. */
    async use() {
        if (!this.connection) {
            this.connection = (async () => {
                const connection = await this.client.pool.getConnection();
                // SERIALIZABLE: two transactions that read and then change the same rows conflict, and
                // one of them is run again, as MongoDB does. The setting is for this transaction only.
                await connection.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
                await connection.query('START TRANSACTION');
                return connection;
            })();
        }
        return this.connection;
    }

    async finish(command) {
        if (!this.transaction.isActive) throw new Error('No transaction started');
        const { connection } = this;
        this.connection = null;
        this.transaction = { isActive: false, state: command === 'COMMIT' ? 'TRANSACTION_COMMITTED' : 'TRANSACTION_ABORTED', options: {} };
        if (!connection) return;
        const c = await connection;
        try {
            await c.query(command);
            c.release();
        } catch (error) {
            c.destroy();
            if (command === 'COMMIT') throw isConflict(error) ? conflictError(error) : error;
        }
    }

    commitTransaction() { return this.finish('COMMIT'); }

    abortTransaction() { return this.finish('ROLLBACK'); }

    async withTransaction(work) {
        const until = Date.now() + 120000;
        for (let attempt = 1; ; attempt += 1) {
            this.startTransaction();
            try {
                const result = await work(this);
                if (this.transaction.isActive) await this.commitTransaction();
                return result;
            } catch (error) {
                if (this.transaction.isActive) await this.abortTransaction();
                const again = isConflict(error) || (error && typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'));
                if (!again || Date.now() > until) throw error;
                await wait(Math.min(20 * attempt, 500) * Math.random());
            }
        }
    }

    async endSession() {
        if (this.transaction.isActive) await this.abortTransaction();
        this.hasEnded = true;
        this.emit('ended', this);
    }

    toBSON() { throw new Error('ClientSession cannot be serialized to BSON.'); }
}

class MysqlDb {
    constructor(client, name) { this.client = client; this.databaseName = name; }

    collection(name) { return this.client.collection(name); }

    async createCollection(name) { await this.client.ensureTable(name); return this.collection(name); }

    listCollections(filter = {}) {
        const names = [...this.client.existing.keys()].filter((n) => !filter.name || n === filter.name);
        return { toArray: async () => names.map((name) => ({ name, type: 'collection' })) };
    }

    async dropCollection(name) { await this.client.dropTable(name); return true; }

    async dropDatabase() {
        // Only the tables of this app, one by one: never the whole database.
        for (const name of [...this.client.existing.keys()]) await this.client.dropTable(name);
        return true;
    }

    async command(command) {
        if (command.ping) { await this.client.run('SELECT 1'); return { ok: 1 }; }
        return unsupported(`database command ${Object.keys(command)[0]}`);
    }

    admin() { return { ping: () => this.command({ ping: 1 }), command: (c) => this.command(c) }; }
}

class MysqlClient extends EventEmitter {
    constructor(uri, options, schemaOf) {
        super();
        const url = new URL(uri);
        this.databaseName = decodeURIComponent(url.pathname.slice(1));
        if (!this.databaseName) throw new Error('The MySQL address needs a database name: mysql://user:password@host:3306/name');
        this.schemaOf = schemaOf;
        this.host = url.hostname;
        this.port = Number(url.port || 3306);
        this.pool = mysql.createPool({
            host: this.host,
            port: this.port,
            user: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
            database: this.databaseName,
            connectionLimit: options.maxPoolSize || 20,
            connectTimeout: options.serverSelectionTimeoutMS || 10000,
            ...securityOf(url),
            charset: 'utf8mb4',
            timezone: 'Z',
            jsonStrings: true,
            stringifyObjects: true,
            multipleStatements: false,
            enableKeepAlive: true,
        });
        this.pool.on('connection', (connection) => {
            // The first statement on every new connection. prefer_ordering_index=off: never scan a whole
            // table in key order just because the query has a LIMIT.
            connection.query("SET SESSION time_zone = '+00:00', transaction_isolation = 'READ-COMMITTED', "
                + "sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION', "
                + "optimizer_switch = 'prefer_ordering_index=off', sort_buffer_size = 4194304", (error) => { if (error) connection.destroy(); });
        });
        this.tables = new Map(); // name -> description from the schema
        this.existing = new Map(); // name -> Set of column names in the database
        this.indexes = new Map(); // name -> Map of index name -> { key, unique, sql: [index names], options }
        this.ready = new Map(); // name -> promise of ensureTable
        this.collections = new Map();
    }

    async connect() {
        const [[{ version }]] = await this.pool.query('SELECT VERSION() AS version');
        if (/mariadb/i.test(version) || Number(version.split('.')[0]) < 8) throw new Error(`MySQL 8 or newer is needed (this server is ${version})`);
        const [columns] = await this.pool.query('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?', [this.databaseName]);
        for (const { t, c } of columns) { if (!this.existing.has(t)) this.existing.set(t, new Set()); this.existing.get(t).add(c); }
        for (const t of [...this.existing.keys()]) if (!this.existing.get(t).has('_extra')) this.existing.delete(t); // not ours
        const [indexes] = await this.pool.query("SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS n, INDEX_COMMENT AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND INDEX_COMMENT LIKE '{%'", [this.databaseName]);
        for (const { t, n, c } of indexes) this.noteIndex(t, JSON.parse(c), [n]);
        this.sweeper = setInterval(() => { this.removeExpired().catch((error) => console.error('[MySQL] Removing expired rows failed:', error.message)); }, 60000);
        this.sweeper.unref();
        return this;
    }

    async close() { clearInterval(this.sweeper); await this.pool.end(); }

    db(name) { return new MysqlDb(this, name || this.databaseName); }

    startSession() { return new ClientSession(this); }

    async withSession(work) { const session = this.startSession(); try { return await work(session); } finally { await session.endSession(); } }

    collection(name) {
        if (!this.collections.has(name)) this.collections.set(name, new MysqlCollection(this, name));
        return this.collections.get(name);
    }

    // ---- Queries ----

    async run(text, params, session) {
        if (session && session.inTransaction()) {
            try { return await (await session.use()).query(text, params); } catch (error) { throw isConflict(error) ? conflictError(error) : error; }
        }
        for (let attempt = 1; ; attempt += 1) {
            try { return await this.pool.query(text, params); } catch (error) {
                if (!isConflict(error) || attempt >= 8) throw error;
                await wait(10 * attempt * Math.random());
            }
        }
    }

    /** Runs work(query) in one transaction: the one of the session, or a short one of its own. */
    async atomic(session, work) {
        if (session && session.inTransaction()) return work((text, params) => this.run(text, params, session));
        for (let attempt = 1; ; attempt += 1) {
            const connection = await this.pool.getConnection();
            try {
                await connection.query('START TRANSACTION');
                const result = await work((text, params) => connection.query(text, params));
                await connection.query('COMMIT');
                connection.release();
                return result;
            } catch (error) {
                try { await connection.query('ROLLBACK'); connection.release(); } catch { connection.destroy(); }
                if (!isConflict(error) || attempt >= 8) throw error;
                await wait(10 * attempt * Math.random());
            }
        }
    }

    // ---- Tables ----

    table(name) {
        const schema = this.schemaOf(name);
        const known = this.tables.get(name);
        if (known && known.schema === schema) return known;
        const table = { ...describe(name, schema), schema };
        this.tables.set(name, table);
        return table;
    }

    /** Creates the table, or adds the columns of fields that are new in the model. */
    ensureTable(name) {
        const table = this.table(name);
        const known = this.ready.get(name);
        if (known && known.schema === table.schema) return known.done;
        const done = this.buildTable(table);
        this.ready.set(name, { schema: table.schema, done });
        done.catch(() => this.ready.delete(name));
        return done;
    }

    async buildTable(table) {
        const columns = this.existing.get(table.name);
        if (!columns) {
            await this.pool.query(createTableSql(table));
            this.existing.set(table.name, new Set([...table.columns.keys(), '_extra']));
            return;
        }
        const missing = [...table.columns.values()].filter((c) => !columns.has(c.name));
        for (const column of missing) {
            try {
                await this.pool.query(`ALTER TABLE ${id(table.name)} ADD COLUMN ${columnSql(column)}`);
            } catch (error) { if (error.code !== 'ER_DUP_FIELDNAME') throw error; } // another process was first
            columns.add(column.name);
            // Values stored before the model knew the field move to their column.
            const path = `$.f.${JSON.stringify(column.name)}`;
            const [rows] = await this.pool.query(`SELECT * FROM ${id(table.name)} WHERE JSON_CONTAINS_PATH(\`_extra\`, 'one', ?)`, [path]);
            const old = { columns: new Map([...table.columns].filter(([n]) => n !== column.name)) };
            for (const row of rows) {
                const { [column.name]: ignored, ...rest } = row;
                const next = toRow(table, fromRow(old, Object.fromEntries(Object.entries(rest).filter(([n]) => n === '_extra' || old.columns.has(n)))));
                await this.pool.query(`UPDATE ${id(table.name)} SET ${id(column.name)} = ?, \`_extra\` = ? WHERE \`_id\` = ?`, [next[column.name], next._extra, row._id]);
            }
        }
    }

    async dropTable(name) {
        await this.pool.query(`DROP TABLE IF EXISTS ${id(name)}`);
        this.existing.delete(name); this.indexes.delete(name); this.ready.delete(name);
    }

    // ---- Indexes ----

    noteIndex(tableName, spec, sqlNames, options = {}) {
        if (!this.indexes.has(tableName)) this.indexes.set(tableName, new Map());
        const all = this.indexes.get(tableName);
        const entry = all.get(spec.name) || { ...spec, sql: [], options };
        entry.sql.push(...sqlNames);
        if (Object.keys(options).length) entry.options = options;
        all.set(spec.name, entry);
    }

    async createIndex(tableName, fields, options = {}) {
        const key = Object.fromEntries(fields instanceof Map ? fields : Object.entries(fields));
        const name = options.name || indexName(key);
        await this.ensureTable(tableName);
        const known = this.indexes.get(tableName) && this.indexes.get(tableName).get(name);
        // A unique index that failed on duplicates left only its search index: try again.
        if (known && (!options.unique || known.sql.includes(sqlName(name)))) { known.options = options; return name; }
        for (const statement of indexSql(this.table(tableName), key, options, name)) {
            const sqlIndex = /INDEX `((?:[^`]|``)+)`/.exec(statement)[1];
            try {
                await this.pool.query(`ALTER TABLE ${id(tableName)} ${statement}`);
            } catch (error) {
                if (error.code === 'ER_DUP_ENTRY') throw this.duplicateError(tableName, { sqlMessage: error.sqlMessage, key, name });
                if (error.code !== 'ER_DUP_KEYNAME') throw error;
            }
            this.noteIndex(tableName, { name, key, ...(options.unique ? { unique: true } : {}) }, [sqlIndex], options);
        }
        return name;
    }

    async dropIndex(tableName, name) {
        const entry = this.indexes.get(tableName) && this.indexes.get(tableName).get(name);
        if (!entry) throw new MongoServerError({ message: `index not found with name [${name}]`, code: 27 });
        for (const sqlIndex of entry.sql) await this.pool.query(`ALTER TABLE ${id(tableName)} DROP INDEX ${id(sqlIndex)}`);
        this.indexes.get(tableName).delete(name);
        return { ok: 1 };
    }

    /** MySQL's duplicate entry error as the E11000 error the app looks for. */
    duplicateError(tableName, error, doc) {
        let { key, name } = error;
        let value = {};
        if (!key) {
            const sqlIndex = /for key '(?:[^'.]+\.)?([^']+)'/.exec(error.sqlMessage || error.message)?.[1];
            const found = [...(this.indexes.get(tableName) || new Map()).values()].find((entry) => sqlName(entry.name) === sqlIndex);
            key = found ? found.key : { _id: 1 };
            name = found ? found.name : '_id_';
        }
        if (doc) value = Object.fromEntries(Object.keys(key).map((f) => [f, doc[f] === undefined ? null : doc[f]]));
        const show = (v) => (v && v._bsontype === 'ObjectId' ? `ObjectId('${v}')` : v instanceof Date ? `new Date(${v.getTime()})` : JSON.stringify(v));
        const text = Object.entries(value).map(([f, v]) => `${f}: ${show(v)}`).join(', ');
        const message = `E11000 duplicate key error collection: ${this.databaseName}.${tableName} index: ${name} dup key: { ${text} }`;
        return new MongoServerError({ message, errmsg: message, code: 11000, index: 0, keyPattern: key, keyValue: value });
    }

    // ---- Expiry (TTL indexes) ----

    async removeExpired() {
        for (const [tableName, all] of this.indexes) {
            for (const { key, options } of all.values()) {
                if (options.expireAfterSeconds === undefined) continue;
                const before = new Date(Date.now() - options.expireAfterSeconds * 1000);
                await this.run(`DELETE FROM ${id(tableName)} WHERE ${id(Object.keys(key)[0])} < ? LIMIT 5000`, [before]);
            }
        }
    }
}

module.exports = { MysqlClient, ClientSession };
