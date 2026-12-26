// Copies all data from MongoDB to an empty MySQL database and checks every record afterwards.
//
//   SOURCE_MONGO_URI=mongodb://... TARGET_MYSQL_URL=mysql://user:password@host:3306/name node scripts/migrateMongoToMysql.js
//
// MongoDB is only read. The target must be empty; --replace first removes this app's tables from it.
// Stop the app while it runs, or the records changed in between are missed.
// Exit code 0 means: every record was copied and reads back identical.
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const mongoose = require('mongoose');
const mysqlDriver = require('../database/mysql');
const { clean, keyOf, isPlain } = require('../database/mysql/values');
const { toRow } = require('../database/mysql/tables');

const { SOURCE_MONGO_URI: source, TARGET_MYSQL_URL: target } = process.env;
const BATCH = 500;
const TOGETHER = 4; // collections copied at the same time

/** The same, except that numbers may differ in the 16th digit: MySQL rounds there inside JSON columns. */
const nearlySame = (a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a === b || Math.abs(a - b) <= Math.abs(a) * 4e-16;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => nearlySame(v, b[i]));
    if (isPlain(a) && isPlain(b)) { const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && nearlySame(a[k], b[k])); }
    return keyOf(a) === keyOf(b);
};

const main = async () => {
    if (!source || !target) throw new Error('Set SOURCE_MONGO_URI and TARGET_MYSQL_URL.');
    mysqlDriver.install();
    mongoose.set('autoCreate', false);
    mongoose.set('autoIndex', false);
    const folder = path.join(__dirname, '..', 'models');
    for (const file of fs.readdirSync(folder)) if (file.endsWith('.js')) require(path.join(folder, file));

    const mongo = await new MongoClient(source).connect();
    await mongoose.connect(target, { autoCreate: false, autoIndex: false, maxPoolSize: 10 });
    const { client } = mongoose.connection;
    if (client.existing.size) {
        if (!process.argv.includes('--replace')) throw new Error(`The MySQL database already has ${client.existing.size} tables of this app. Use --replace to remove them first.`);
        await mongoose.connection.db.dropDatabase();
    }

    const db = mongo.db();
    const present = (await db.listCollections({ type: 'collection' }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.'));
    const modelOf = new Map(Object.values(mongoose.models).map((m) => [m.collection.name, m]));
    const names = [...new Set([...modelOf.keys(), ...present])].sort();
    const problems = [];
    const rounded = [];
    const notes = [];
    const oddFields = new Map();
    let copied = 0;

    const copy = async (name) => {
        await client.ensureTable(name);
        if (!present.includes(name)) return;
        const table = client.table(name);
        const to = client.collection(name);
        let batch = [];
        let count = 0;
        const flush = async () => {
            if (!batch.length) return;
            const docs = batch;
            batch = [];
            await to.insertMany(docs);
            const back = new Map((await to.find({ _id: { $in: docs.map((d) => d._id) } }).toArray()).map((d) => [String(d._id), d]));
            for (const doc of docs) {
                const stored = back.get(String(doc._id));
                if (stored && keyOf(clean(stored)) !== keyOf(clean(doc)) && nearlySame(clean(doc), clean(stored))) rounded.push(`${name} ${doc._id}`);
                else if (!stored || keyOf(clean(stored)) !== keyOf(clean(doc))) problems.push(`${name} ${doc._id}: ${stored ? 'reads back differently' : 'missing'}`);
                const { _extra } = toRow(table, clean(doc));
                if (_extra && table.schema) for (const field of Object.keys(JSON.parse(_extra).f || {})) { const key = `${name}.${field}${table.columns.has(field) ? ' (value of another type)' : ' (not in the model)'}`; oddFields.set(key, (oddFields.get(key) || 0) + 1); }
            }
            count += docs.length;
        };
        for await (const doc of db.collection(name).find({}, { batchSize: BATCH })) { batch.push(doc); if (batch.length >= (table.columns.has('data') ? 5 : BATCH)) await flush(); }
        await flush();
        const [expected, stored] = [await db.collection(name).countDocuments(), await to.countDocuments({})];
        if (expected !== stored) problems.push(`${name}: ${expected} records in MongoDB, ${stored} in MySQL`);
        copied += count;
        if (count) console.log(`${name}: ${count}${table.schema ? '' : ' (no model: kept as is)'}`);
    };
    const queue = [...names];
    await Promise.all(Array.from({ length: TOGETHER }, async () => { while (queue.length) { const name = queue.shift(); try { await copy(name); } catch (error) { problems.push(`${name}: ${error.message.slice(0, 400)}`); } } }));

    console.log('Creating indexes...');
    for (const [name, model] of modelOf) {
        for (const [fields, options] of model.schema.indexes()) {
            try { await client.createIndex(name, fields, options); } catch (error) {
                const line = `${name} index ${JSON.stringify(fields)}: ${error.message.slice(0, 300)}`;
                // Duplicates that MongoDB holds too, because its own unique index is missing.
                const there = present.includes(name) ? await db.collection(name).indexes() : [];
                const enforced = there.some((i) => i.unique && JSON.stringify(i.key) === JSON.stringify(fields));
                if (error.code === 11000 && !enforced) notes.push(line); else problems.push(line);
            }
        }
    }

    if (oddFields.size) console.log(`\nKept in _extra (nothing lost):\n${[...oddFields].sort().map(([k, n]) => `  ${k}: ${n}`).join('\n')}`);
    console.log(`\n${copied} records in ${names.length} tables.`);
    if (rounded.length) console.log(`${rounded.length} records have a number rounded in its 16th digit.`);
    if (notes.length) console.log(`Unique indexes that are missing in MongoDB too, because of duplicates in the data:\n${notes.map((n) => `  ${n}`).join('\n')}`);
    if (problems.length) { console.log(`${problems.length} PROBLEMS:\n${problems.slice(0, 50).map((p) => `  ${p}`).join('\n')}`); process.exitCode = 1; } else console.log(rounded.length ? 'Every record was read back; apart from that rounding all are identical.' : 'Every record was read back and is identical.');
    await mongoose.disconnect();
    await mongo.close();
};
main().catch((error) => { console.error('Migration stopped:', error.message); process.exit(1); });
