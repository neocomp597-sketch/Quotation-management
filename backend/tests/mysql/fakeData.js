// Fills an empty test MongoDB with invented records for every model. Never point it at real data.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27099/fake?replicaSet=rs0 node tests/mysql/fakeData.js
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const uri = process.env.TEST_MONGO_URI || '';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri)) throw new Error('TEST_MONGO_URI must be a local test database');
let state = 7;
// mulberry32: well spread, so that equal sort values stay rare
const rnd = () => { state = (state + 0x6D2B79F5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (list) => list[Math.floor(rnd() * list.length)];
const SIZES = { Customer: 20000, Asset: 30000, Ticket: 10000, Product: 4000, SerialTransfer: 20000, EmployeeProfile: 900, User: 900, Enquiry: 4000, Quotation: 3000, Planning: 6000, StockLedger: 5000, Attribute: 2000, CityMaster: 3000, Company: 2, Branch: 6, Counter: 0, RequestLock: 0, EmployeeDocument: 5, HelpManual: 3 };
const words = ['Pump', 'Relay', 'Nashik', 'Pune', 'Usgaon', 'Motor (3HP)', 'Panel', 'Service', 'Warranty', 'Site & Co', 'अमित', "D'Souza", 'Kit 10%', 'Meter', 'Cable'];
const id = (model, i) => new mongoose.Types.ObjectId(`${Buffer.from(model.padEnd(6, '_').slice(0, 6)).toString('hex')}${String(model.length).padStart(4, '0')}${i.toString(16).padStart(8, '0')}`);
const START = Date.UTC(2025, 3, 1);

const main = async () => {
    const folder = path.join(__dirname, '..', '..', 'models');
    mongoose.set('autoCreate', false); mongoose.set('autoIndex', false);
    for (const f of fs.readdirSync(folder)) if (f.endsWith('.js')) require(path.join(folder, f));
    await mongoose.connect(uri);
    await mongoose.connection.db.dropDatabase();
    const sizeOf = (m) => SIZES[m] ?? 40;
    const refTo = (m) => (mongoose.models[m] && sizeOf(m) ? id(m, Math.floor(rnd() * sizeOf(m))) : null);
    const value = (type, name, serial, model) => {
        const last = name.split('.').pop();
        const options = type.options || {};
        if (last === 'companyId') return id('Company', rnd() < 0.93 ? 0 : 1);
        if (!options.required && rnd() < 0.18) return rnd() < 0.5 ? null : undefined;
        if (type.enumValues && type.enumValues.length) return pick(type.enumValues.filter((v) => v !== null));
        if (type.schema && type.$isMongooseDocumentArray) return Array.from({ length: Math.floor(rnd() * 4) }, () => build(type.schema, serial, model));
        if (type.schema) return build(type.schema, serial, model);
        if (type.instance === 'Array') {
            const inner = type.embeddedSchemaType || type.caster;
            return Array.from({ length: Math.floor(rnd() * 3) }, () => value({ ...inner, enumValues: inner.enumValues, instance: inner.instance, options: { ...inner.options, required: true } }, name, serial, model)).filter((v) => v !== undefined && v !== null);
        }
        switch (type.instance) {
            case 'ObjectId': case 'ObjectID': return typeof options.ref === 'string' ? refTo(options.ref) : refTo('User');
            case 'Number': return /year/i.test(last) ? 2026 : /percent|discount/i.test(last) ? Math.floor(rnd() * 100) : Math.round(rnd() * 100000) / pick([1, 1, 100]);
            case 'Boolean': return /^is(Active)$/.test(last) ? rnd() < 0.9 : rnd() < 0.5;
            case 'Date': return new Date(START + Math.floor(rnd() * 700 * 86400000));
            case 'Buffer': return Buffer.from(`file ${serial}`);
            case 'Map': return { alpha: true, beta: false };
            case 'Mixed': return pick([{ b: 1, a: 'x' }, 'text', 5, null]);
            default:
                if (/email/i.test(last)) return `person${serial}@test.local`;
                if (/month$/i.test(last)) return `2026-${String(1 + (serial % 12)).padStart(2, '0')}`;
                if (/code|number|no$|key|prefix|slug|version|hash|sku/i.test(last)) return `${model.slice(0, 3).toUpperCase()}-${serial}`;
                return rnd() < 0.05 ? '' : `${pick(words)}${rnd() < 0.5 ? ` ${Math.floor(rnd() * 300)}` : ''}`;
        }
    };
    const build = (schema, serial, model) => {
        const doc = {};
        schema.eachPath((p, type) => {
            if (p === '__v' || p.includes('$*')) return;
            const v = p === '_id' ? (schema.options._id === false ? undefined : new mongoose.Types.ObjectId(Math.floor(rnd() * 1e15).toString(16).padStart(24, '0'))) : value(type, p, serial, model);
            if (v === undefined) return;
            const parts = p.split('.'); let at = doc;
            for (const part of parts.slice(0, -1)) { at[part] = at[part] || {}; at = at[part]; }
            at[parts[parts.length - 1]] = v;
        });
        return doc;
    };
    for (const [name, M] of Object.entries(mongoose.models)) {
        const n = sizeOf(name);
        for (const [fields, options] of M.schema.indexes()) await M.collection.createIndex(fields, options).catch((e) => console.log(name, e.message));
        for (let at = 0; at < n; at += 1000) {
            const docs = Array.from({ length: Math.min(1000, n - at) }, (_, k) => {
                const i = at + k; const doc = { ...build(M.schema, i, name), _id: id(name, i), __v: 0 };
                if (name === 'User') Object.assign(doc, { status: true, isActive: true, tokenVersion: 0, companyId: id('Company', 0), ...(i === 0 ? { role: 'super_admin' } : i === 1 ? { role: 'Admin' } : {}) });
                if (name === 'Company') Object.assign(doc, { isActive: true, status: 'ACTIVE' });
                return doc;
            });
            await M.collection.insertMany(docs, { ordered: false }).catch((e) => { if (e.code !== 11000) throw e; });
        }
    }
    const total = await Promise.all(Object.values(mongoose.models).map((M) => M.collection.countDocuments()));
    console.log('fake records:', total.reduce((a, b) => a + b, 0), 'empty:', Object.keys(mongoose.models).filter((_, i) => !total[i]).join(', '));
    await mongoose.disconnect();
};
main().catch((e) => { console.error(e); process.exit(1); });
