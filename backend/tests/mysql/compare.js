// Runs the same random operations on a real MongoDB and on MySQL and compares every answer.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27099/x?replicaSet=rs0 TEST_MYSQL_URI=mysql://root@127.0.0.1:33306/arcrm_test node tests/mysql/compare.js [rounds] [seed]
// Both databases are emptied first: use throwaway ones.
const { Mongoose, Types } = require('mongoose');
const { keyOf } = require('../../database/mysql/values');

const [rounds, seed] = [Number(process.argv[2] || 3000), Number(process.argv[3] || 1)];
let state = seed * 7919;
const rnd = () => { state = (state + 0x6D2B79F5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (list) => list[Math.floor(rnd() * list.length)];
const some = (list, n) => Array.from({ length: n }, () => pick(list));

const ids = Array.from({ length: 8 }, (_, i) => new Types.ObjectId(`6500000000000000000000a${i}`));
const words = ['Open', 'open', 'Closed', 'IN PROGRESS', 'a+b (x)', "O'Neil \\ \"q\"", '', 'Zürich', 'पुणे', '10%', 'item 2', 'item 10', '😀 ok'];
const dates = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(2026, i * 2, 28, 19 + i, 45, 1, i)));
const numbers = [0, 1, 2, 5, 10, -3, 2.5, 1e6, 0.1];
const maybe = (v) => { const r = rnd(); return r < 0.15 ? undefined : r < 0.27 ? null : v; };

const makeSchema = (S) => {
    const s = new S({
        name: String, code: String, status: String, qty: Number, active: Boolean, when: Date, ref: S.Types.ObjectId, companyId: S.Types.ObjectId,
        tags: [String], refs: [S.Types.ObjectId], address: { city: String, pin: Number, geo: { at: Date, by: S.Types.ObjectId } },
        items: [{ _id: false, sku: String, n: Number, p: S.Types.ObjectId, at: Date, sub: [{ _id: false, k: String, v: Number }] }],
        meta: S.Types.Mixed, perms: { type: Map, of: Boolean },
    }, { strict: false, minimize: false, versionKey: false });
    s.index({ companyId: 1, code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string', $gt: '' } }, collation: { locale: 'en', strength: 2 } });
    s.index({ status: 1, when: -1 });
    s.index({ refs: 1 });
    return s;
};
let serial = 0;
const item = () => ({ sku: maybe(pick(words)), n: maybe(pick(numbers)), p: maybe(pick(ids)), at: maybe(pick(dates)), sub: rnd() < 0.5 ? [{ k: pick(words), v: pick(numbers) }, { k: pick(words) }] : [] });
const strip = (o) => (Array.isArray(o) ? o.map(strip) : o && Object.getPrototypeOf(o) === Object.prototype ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, strip(v)])) : o);
const doc = () => {
    serial += 1;
    return strip({
        _id: new Types.ObjectId(serial.toString(16).padStart(24, '0')),
        name: maybe(pick(words)), code: rnd() < 0.3 ? undefined : pick([`C-${Math.floor(rnd() * 400)}`, `c-${Math.floor(rnd() * 400)}`, '']), status: maybe(pick(words)),
        qty: maybe(pick(numbers)), active: maybe(rnd() < 0.5), when: maybe(pick(dates)), ref: maybe(pick(ids)), companyId: maybe(pick(ids.slice(0, 3))),
        tags: maybe(some(words, Math.floor(rnd() * 4))), refs: maybe(some(ids, Math.floor(rnd() * 4))),
        address: maybe({ city: maybe(pick(words)), pin: maybe(pick(numbers)), geo: maybe({ at: maybe(pick(dates)), by: maybe(pick(ids)) }) }),
        items: maybe(Array.from({ length: Math.floor(rnd() * 4) }, item)),
        meta: maybe(pick([{ zeta: 1, a: [1, { x: pick(ids) }], when: pick(dates) }, 'text', 7, [1, 'b', null], { $odd: 1, b: '' }])),
        extra: maybe(pick(['x', 5, pick(ids), pick(dates), { q: 1 }])),
    });
};

const FIELDS = {
    name: words, status: words, code: ['C-1', 'c-2', 'C-30'], qty: numbers, active: [true, false], when: dates, ref: ids, companyId: ids.slice(0, 3), tags: words, refs: ids,
    'address.city': words, 'address.pin': numbers, 'address.geo.at': dates, 'address.geo.by': ids, 'items.sku': words, 'items.n': numbers, 'items.p': ids, 'items.at': dates,
    'items.sub.k': words, 'items.sub.v': numbers, 'items.0.sku': words, 'meta.zeta': [1, 2], meta: ['text', 7], extra: ['x', 5],
};
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const regexes = () => { const w = escape(pick(words).slice(0, 4)); return pick([new RegExp(w, 'i'), new RegExp(`^${w}`), new RegExp(`${w}$`, 'i'), new RegExp(`^${w}$`, 'i'), /^item \d+$/, /[a-c]\+/, /open|closed/i, /\bok\b/, /^\s*$/, /item[\s\xA0]+1/i, /o[^\p{L}\p{N}]*k/iu, /\bq\b|^\w{4}$/]); };
const condition = (field) => {
    const values = FIELDS[field]; const v = pick(values); const text = typeof v === 'string';
    return pick([
        () => v, () => v, () => null, () => ({ $ne: v }), () => ({ $ne: null }), () => ({ $in: some(values, 2) }), () => ({ $in: [v, null] }), () => ({ $nin: some(values, 2) }), () => ({ $nin: [null, v] }),
        () => ({ $gt: v }), () => ({ $gte: v }), () => ({ $lt: v }), () => ({ $lte: v, $gte: pick(values) }), () => ({ $exists: rnd() < 0.5 }), () => ({ $not: { $gt: v } }), () => ({ $in: [] }), () => ({ $in: [...values, ...ids, 3, null] }),
        ...(text ? [regexes, regexes, () => ({ $regex: escape(v.slice(0, 3)), $options: 'i' }), () => ({ $not: regexes() }), () => ({ $in: [regexes(), v] }), () => ({ $type: 'string' })] : []),
        ...(['tags', 'refs', 'items'].includes(field) ? [() => ({ $size: Math.floor(rnd() * 3) }), () => ({ $all: some(values, 2) })] : []),
    ])();
};
const filter = (depth = 0) => {
    const f = {};
    for (let i = 0; i < 1 + Math.floor(rnd() * 2); i += 1) { const k = pick(Object.keys(FIELDS)); f[k] = condition(k); }
    const r = rnd();
    if (depth < 2 && r < 0.2) f.$or = [filter(depth + 1), filter(depth + 1)];
    else if (depth < 2 && r < 0.3) f.$and = [filter(depth + 1), filter(depth + 1)];
    else if (depth < 2 && r < 0.36) f.$nor = [filter(depth + 1)];
    else if (r < 0.42) f.items = pick([{ $elemMatch: { sku: pick(words), n: { $gte: 0 } } }, { $size: 2 }, { $exists: false }, { $ne: [] }]);
    else if (r < 0.45) f.$expr = { $eq: ['$name', '$status'] };
    return f;
};
const usesExpr = (f) => require('node:util').inspect(f, { depth: 9 }).includes('$expr'); // not supported with a collation
const sort = () => ({ ...pick([{}, { name: 1 }, { when: -1 }, { qty: -1, status: 1 }, { 'address.city': 1 }, { tags: 1 }, { active: 1 }]), _id: 1 });
const projection = () => pick([undefined, undefined, { name: 1 }, { items: 0, meta: 0 }, { 'items.sku': 1, status: 1 }, { 'address.geo': 0 }, { _id: 0, tags: 1, 'address.city': 1 }]);
const collation = () => (rnd() < 0.12 ? pick([{ locale: 'en', strength: 2 }, { locale: 'en', numericOrdering: true }]) : undefined);
const update = () => pick([
    () => ({ $set: { status: pick(words), qty: pick(numbers) } }), () => ({ $set: { status: null } }), () => ({ $set: { 'address.city': pick(words) } }), () => ({ $inc: { 'address.pin': 2 } }), () => ({ $inc: { qty: 1.5 }, $set: { when: pick(dates) } }),
    () => ({ $unset: { name: '', 'address.pin': '' } }), () => ({ $push: { tags: pick(words) } }), () => ({ $push: { tags: { $each: some(words, 2), $slice: -3 } } }), () => ({ $addToSet: { refs: pick(ids) } }), () => ({ $addToSet: { tags: { $each: some(words, 2) } } }),
    () => ({ $pull: { tags: pick(words) } }), () => ({ $pull: { items: { sku: pick(words) } } }), () => ({ $pull: { refs: { $in: some(ids, 2) } } }), () => ({ $push: { items: { $each: [strip(item())], $sort: { n: 1 } } } }),
    () => ({ $set: { extra: pick([null, 'x', 9]) }, $setOnInsert: { name: 'made' } }), () => ({ $set: { active: rnd() < 0.5, code: `C-${Math.floor(rnd() * 400)}` } }), () => ({ $min: { qty: 1 }, $max: { when: pick(dates) } }), () => ({ $set: { 'items.0.n': 4 } }), () => ({ $set: { 'address.pin': 'many' } }),
    () => ({ $set: { 'items.$[].n': 3 } }),
])();
const pipeline = () => [{ $match: filter() }, ...pick([
    () => [{ $group: { _id: '$status', n: { $sum: 1 }, total: { $sum: '$qty' }, avg: { $avg: '$qty' }, max: { $max: '$when' }, min: { $min: '$name' } } }],
    () => [{ $group: { _id: { s: '$status', a: '$active' }, n: { $sum: { $cond: [{ $gt: ['$qty', 2] }, 1, 0] } } } }],
    () => [{ $unwind: '$items' }, { $group: { _id: '$items.sku', n: { $sum: '$items.n' } } }],
    () => [{ $unwind: { path: '$items', preserveNullAndEmptyArrays: true } }, { $unwind: { path: '$items.sub', preserveNullAndEmptyArrays: true } }, { $sort: { _id: 1 } }, { $project: { k: '$items.sub.k', v: { $ifNull: ['$items.sub.v', 0] } } }],
    () => [{ $sort: sort() }, { $skip: 2 }, { $limit: 5 }],
    () => [{ $count: 'n' }],
    () => [{ $facet: { rows: [{ $sort: sort() }, { $limit: 4 }], total: [{ $count: 'count' }] } }],
    () => [{ $group: { _id: { $dateToString: { format: pick(['%Y-%m', '%Y-%m-%d', '%G-W%V']), date: '$when', timezone: pick(['UTC', 'Asia/Kolkata']) } }, n: { $sum: 1 } } }],
    () => [{ $sort: { _id: 1 } }, { $lookup: { from: 'things', localField: 'ref', foreignField: 'refs', as: 'j' } }, { $addFields: { j: { $size: '$j' }, first: { $arrayElemAt: ['$tags', 0] } } }, { $project: { j: 1, first: 1 } }],
    () => [{ $sort: { _id: 1 } }, { $lookup: { from: 'things', let: { r: '$ref', c: '$companyId' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$ref', '$$r'] }, { $eq: ['$companyId', '$$c'] }] }, active: true } }, { $sort: { _id: 1 } }, { $limit: 2 }, { $project: { name: 1 } }], as: 'j' } }],
    () => [{ $group: { _id: null, r: { $sum: { $round: [{ $divide: [{ $ifNull: [pick(['$qty', '$address.pin']), 0] }, 4] }, 1] } }, y: { $min: { $year: '$when' } }, m: { $max: { $month: '$when' } } } }],
    () => [{ $project: { up: { $toLower: '$status' }, t: { $trim: { input: { $ifNull: ['$name', ' x '] } } }, big: { $filter: { input: { $ifNull: ['$items', []] }, as: 'i', cond: { $gte: ['$$i.n', 1] } } }, not: { $not: { $in: ['$status', ['Open', 'Closed']] } } } }],
])()];
const isGrouped = (p) => !p.some((s) => s.$sort || s.$facet || s.$count); // without a sort the order is not fixed
/** Sums of decimals may differ in the last digit. */
const near = (v) => (typeof v === 'number' ? Number(v.toPrecision(12)) : Array.isArray(v) ? v.map(near) : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, near(x)])) : v);

const main = async () => {
    const mongo = new Mongoose();
    const sqlSide = new Mongoose();
    const { Connection, Collection } = require('../../database/mysql').driver;
    sqlSide.setDriver({ Connection, Collection });
    const [A, B] = [mongo, sqlSide].map((m) => m.model('Thing', makeSchema(m.Schema), 'things'));
    await mongo.connect(process.env.TEST_MONGO_URI);
    await sqlSide.connect(process.env.TEST_MYSQL_URI);
    for (const m of [mongo, sqlSide]) await m.connection.db.dropDatabase();
    for (const M of [A, B]) { delete M.$init; await M.init(); }
    const problems = [];
    const counts = {};
    const attempt = async (fn) => { try { return { ok: await fn() }; } catch (e) { return { error: e.code || e.name, message: e.message, writes: e.writeErrors && e.writeErrors.map((w) => [w.index, (w.err || w).code]) }; } };
    const both = async (kind, detail, run, unordered) => {
        counts[kind] = (counts[kind] || 0) + 1;
        const [a, b] = await Promise.all([attempt(() => run(A.collection, mongo)), attempt(() => run(B.collection, sqlSide))]);
        const norm = (r) => (r.error ? `error ${kind === 'aggregate' || r.writes ? '' : r.error} ${JSON.stringify((r.writes || []).sort((x, y) => x[0] - y[0]))}` : keyOf(unordered && Array.isArray(r.ok) ? r.ok.map((d) => keyOf(near(d))).sort() : near(r.ok)));
        if (norm(a) !== norm(b)) problems.push({ kind, detail, mongo: a, mysql: b });
        return !a.error;
    };
    const state = async () => both('state', '', (c) => c.find({}, { sort: { _id: 1 } }).toArray());
    const util = require('node:util');
    for (let i = 0; i < rounds && problems.length < 6; i += 1) {
        const r = rnd();
        if (i % 25 === 0) {
            const docs = Array.from({ length: 12 }, doc); const ordered = rnd() < 0.3;
            await both('insertMany', docs, (c) => c.insertMany(docs, { ordered }).then((x) => x.insertedCount));
        }
        if (r < 0.45) { const f = filter(); const o = { sort: sort(), projection: projection(), collation: usesExpr(f) ? undefined : collation(), ...(rnd() < 0.4 ? { limit: 5, skip: Math.floor(rnd() * 4) } : {}) }; await both('find', [f, o], (c) => c.find(f, o).toArray()); }
        else if (r < 0.55) { const f = filter(); const o = { collation: usesExpr(f) ? undefined : collation() }; await both('count', [f, o], (c) => c.countDocuments(f, o)); }
        else if (r < 0.6) { const f = filter(); const k = pick(['status', 'tags', 'items.sku', 'ref', 'address.city', 'qty', 'extra']); await both('distinct', [k, f], (c) => c.distinct(k, f).then((l) => l.map(keyOf).sort())); }
        else if (r < 0.8) { const p = pipeline(); await both('aggregate', p, (c) => c.aggregate(p).toArray(), isGrouped(p)); }
        else {
            const u = update(); const target = ids && { _id: new Types.ObjectId((1 + Math.floor(rnd() * serial)).toString(16).padStart(24, '0')) };
            const kind = pick(['updateOne', 'updateMany', 'findOneAndUpdate', 'upsert', 'bulk', 'delete', 'findOneAndDelete', 'replace']);
            const tidy = ({ matchedCount, modifiedCount, upsertedCount }) => ({ matchedCount, modifiedCount, upsertedCount });
            if (kind === 'updateOne') await both(kind, [target, u], (c) => c.updateOne(target, u).then(tidy));
            else if (kind === 'updateMany') {
                // A failure half way leaves MongoDB with half of the changes and MySQL with none, so only updates that cannot fail.
                const safe = Object.keys(u)[0] === '$set' && ['status', 'extra'].includes(Object.keys(u.$set)[0]) ? u : { $set: { status: pick(words) } };
                const f = filter(); await both(kind, [f, safe], (c) => c.updateMany(f, safe).then(tidy));
            } else if (kind === 'findOneAndUpdate') await both(kind, [target, u], (c) => c.findOneAndUpdate(target, u, { returnDocument: pick(['after']) }));
            else if (kind === 'upsert') { serial += 1; const f = { $and: [{ _id: new Types.ObjectId(serial.toString(16).padStart(24, '0')) }, { companyId: pick(ids) }, { active: { $ne: false } }] }; await both(kind, [f, u], (c) => c.findOneAndUpdate(f, u, { upsert: true, returnDocument: 'after' })); }
            else if (kind === 'bulk') {
                const ops = [{ updateOne: { filter: target, update: u } }, { insertOne: { document: doc() } }, { updateOne: { filter: { 'items.sku': 'Open', _id: target._id }, update: { $set: { 'items.$.n': 42 } } } }, { deleteOne: { filter: { _id: pick(ids) } } }];
                await both(kind, ops, (c) => c.bulkWrite(ops, { ordered: rnd() < 0 }).then((x) => [x.insertedCount, x.matchedCount, x.modifiedCount, x.deletedCount]));
            } else if (kind === 'delete') await both(kind, target, (c) => c.deleteOne(target).then((x) => x.deletedCount));
            else if (kind === 'findOneAndDelete') await both(kind, target, (c) => c.findOneAndDelete(target));
            else { const d = strip({ name: pick(words), qty: pick(numbers), items: [item()] }); await both(kind, [target, d], (c) => c.replaceOne(target, d).then(tidy)); }
            if (i % 5 === 0) await state();
        }
        if (problems.length && problems[problems.length - 1].kind === 'state') break;
    }
    await state();
    for (const p of problems.slice(0, 6)) {
        console.log(`\n--- ${p.kind}`, util.inspect(p.detail, { depth: 9, breakLength: 180 }).slice(0, 700));
        const brief = (x) => (Array.isArray(x.ok) ? `${x.ok.length} rows ${util.inspect(x.ok.slice(0, 40).map((d) => (d && d._id ? String(d._id._bsontype ? String(d._id).slice(-4) : util.inspect(d._id)) : d)), { breakLength: 200, maxArrayLength: 40 })}` : util.inspect(x, { depth: 4 }));
        console.log('mongo', brief(p.mongo).slice(0, 700)); console.log('mysql', brief(p.mysql).slice(0, 700));
        if (Array.isArray(p.mongo.ok) && Array.isArray(p.mysql.ok) && p.mongo.ok.length === p.mysql.ok.length) {
            const at = p.mongo.ok.findIndex((d, i) => keyOf(d) !== keyOf(p.mysql.ok[i]));
            if (at >= 0) console.log('first difference', util.inspect(p.mongo.ok[at], { depth: 8, breakLength: 200 }).slice(0, 900), '\n   mysql        ', util.inspect(p.mysql.ok[at], { depth: 8, breakLength: 200 }).slice(0, 900));
        }
    }
    console.log(JSON.stringify(counts), 'rows', await A.collection.countDocuments({}), problems.length ? `${problems.length} DIFFERENCES` : 'all the same', 'seed', seed);
    await mongo.disconnect(); await sqlSide.disconnect();
    process.exitCode = problems.length ? 1 : 0;
};
main().catch((e) => { console.error(e); process.exit(1); });
