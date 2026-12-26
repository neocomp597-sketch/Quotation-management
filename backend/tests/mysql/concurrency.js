// Many requests at once on MySQL: number series, stock changes, upserts and transactions.
//   TEST_MYSQL_URI=mysql://root@127.0.0.1:33306/arcrm_test node tests/mysql/concurrency.js
const assert = require('node:assert/strict');
const { Mongoose } = require('mongoose');
const { driver } = require('../../database/mysql');

const main = async () => {
    const m = new Mongoose(); m.setDriver(driver);
    const Counter = m.model('C', new m.Schema({ type: String, year: Number, seq: { type: Number, default: 0 } }).index({ type: 1, year: 1 }, { unique: true }), 'cc_counters');
    const Stock = m.model('S', new m.Schema({ sku: String, qty: Number, history: [Number] }), 'cc_stock');
    const Move = m.model('M', new m.Schema({ from: m.Schema.Types.ObjectId, to: m.Schema.Types.ObjectId, n: Number }), 'cc_moves');
    await m.connect(process.env.TEST_MYSQL_URI, { maxPoolSize: 20 });
    for (const M of [Counter, Stock, Move]) { await m.connection.db.dropCollection(M.collection.name); delete M.$init; await M.init(); }
    const many = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

    const numbers = await many(300, () => Counter.findOneAndUpdate({ type: 'TKT', year: 2026 }, { $inc: { seq: 1 } }, { upsert: true, new: true }).then((c) => c.seq));
    assert.equal(new Set(numbers).size, 300); assert.equal(Math.max(...numbers), 300); assert.equal(await Counter.countDocuments(), 1);
    console.log('300 numbers at once: no repeats, no gaps, one counter row');

    const item = await Stock.create({ sku: 'A', qty: 50, history: [] });
    const sold = await many(200, (i) => Stock.updateOne({ _id: item._id, qty: { $gte: 1 } }, { $inc: { qty: -1 }, $push: { history: i } }).then((r) => r.modifiedCount));
    const after = await Stock.findById(item._id).lean();
    assert.equal(sold.reduce((a, b) => a + b), 50); assert.equal(after.qty, 0); assert.equal(after.history.length, 50);
    console.log('200 buyers for 50 pieces: exactly 50 sold');

    const [a, b] = await Stock.create([{ sku: 'X', qty: 100 }, { sku: 'Y', qty: 100 }]);
    // Reads first and writes what it computed: only correct if conflicting transactions are run again.
    await many(60, async (i) => {
        const session = await m.startSession(); const [from, to] = i % 2 ? [a, b] : [b, a];
        try {
            await session.withTransaction(async () => {
                const f = await Stock.findById(from._id).session(session); const t = await Stock.findById(to._id).session(session);
                f.qty -= 1; t.qty += 1; await f.save({ session }); await t.save({ session });
                await Move.create([{ from: from._id, to: to._id, n: 1 }], { session });
                if (i % 10 === 9) throw Object.assign(new Error('cancelled'), { cancelled: true });
            });
        } catch (e) { if (!e.cancelled) throw e; } finally { await session.endSession(); }
    });
    const [x, y] = [await Stock.findById(a._id).lean(), await Stock.findById(b._id).lean()];
    assert.equal(x.qty + y.qty, 200); assert.equal(await Move.countDocuments(), 54); assert.equal(x.qty, 100 - 24 + 30);
    console.log('60 opposite transfers at once, 6 cancelled: totals and records right');

    const dup = await Counter.create({ type: 'TKT', year: 2026 }).catch((e) => e);
    assert.equal(dup.code, 11000); assert.deepEqual(dup.keyPattern, { type: 1, year: 1 }); assert.equal(dup.keyValue.type, 'TKT');
    console.log('duplicate error:', dup.message);
    const evil = "x'); DROP TABLE cc_stock; -- \\' \"";
    await Stock.create({ sku: evil, qty: 1 }); assert.equal((await Stock.findOne({ sku: evil }).lean()).sku, evil);
    assert.equal(await Stock.countDocuments({ sku: { $ne: evil } }), 3);
    console.log('quotes and SQL in values are stored as text');
    for (const M of [Counter, Stock, Move]) await m.connection.db.dropCollection(M.collection.name);
    await m.disconnect();
};
main().catch((e) => { console.error(e); process.exit(1); });
