// MGR access: everyone sees every MGR value until a manager removes some (client, 2026-12-21).
// Users saved before that keep their list of allowed values until it is saved again.
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const mgrAccess = require('../utils/mgrAccess');
const userController = require('../controllers/userController');
const AuditLog = require('../models/AuditLog');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const userId = oid();
const ind = { _id: oid(), mgrType: 'MGR1', code: 'IND' };
const it = { _id: oid(), mgrType: 'MGR1', code: 'IT' };
const lap = { _id: oid(), mgrType: 'MGR2', code: 'LAP' };
const hidden = oid();

let saved; // the user's saved access
let master; // the company's MGR values
const db = install((query) => {
    const key = `${query.model.modelName}.${query.op}`;
    if (key === 'User.findOne') return { _id: userId, name: 'Asha', role: 'employee', companyId, ...saved };
    if (key === 'User.updateOne') return { modifiedCount: 1 };
    if (key === 'MGR.find') {
        const ids = query.getFilter()._id?.$in?.map(String);
        return ids ? master.filter((mgr) => ids.includes(String(mgr._id))) : master;
    }
    if (key === 'Product.distinct') return [hidden];
    return new Error(`unexpected query ${key}`);
});
const realAuditCreate = AuditLog.create;
let audit;
AuditLog.create = async (entry) => { audit.push(entry); return entry; };
after(() => { db.restore(); AuditLog.create = realAuditCreate; });
beforeEach(() => { db.reset(); saved = {}; master = [ind, it, lap]; audit = []; });

const user = (role = 'employee') => ({ id: String(userId), name: 'Asha', role, companyId });
const request = (role) => ({ user: user(role), query: {}, params: {}, body: {} });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('a new employee, with nothing saved, sees every MGR value', async () => {
    assert.equal(await mgrAccess.getUserMgrAccess(user()), null);
    saved = { mgrRemoved: [], mgrAccess: [] };
    assert.equal(await mgrAccess.mgrAccessCondition(request()), null);
});

test('only products carrying a removed value are hidden: not blank levels, new values or records without a product', async () => {
    saved = { mgrRemoved: [it._id] };
    const access = await mgrAccess.getUserMgrAccess(user());
    assert.deepEqual(plain(mgrAccess.hiddenProductCondition(access)), plain({ $or: [{ mgr1: { $in: [it._id] } }] }));

    // The same when values are added to the master afterwards.
    master = [...master, { _id: oid(), mgrType: 'MGR1', code: 'NEW' }];
    const later = await mgrAccess.getUserMgrAccess(user());
    assert.deepEqual(plain(mgrAccess.hiddenProductCondition(later)), plain({ $or: [{ mgr1: { $in: [it._id] } }] }));

    const condition = await mgrAccess.mgrAccessCondition(request());
    assert.deepEqual(plain(condition), plain({ productId: { $nin: [hidden] } }));
    assert.equal(mgrAccess.conditionAllowsId(condition, null), true);
    assert.equal(mgrAccess.conditionAllowsId(condition, hidden), false);
    assert.equal(mgrAccess.conditionAllowsId(condition, oid()), true);
});

test('the screens get what is left of the limited levels and what was removed', async () => {
    saved = { mgrRemoved: [it._id] };
    const described = await mgrAccess.describeMgrAccess(await mgrAccess.getUserMgrAccess(user()));
    assert.deepEqual(described.mgr1.map((mgr) => mgr.code), ['IND']);
    assert.equal(described.mgr2, undefined, 'a level nothing was removed from is not limited');
    assert.deepEqual(described.removed.mgr1.map((mgr) => mgr.code), ['IT']);
});

test('the reason a product is hidden names the removed value', async () => {
    saved = { mgrRemoved: [it._id, lap._id] };
    const access = await mgrAccess.getUserMgrAccess(user());
    assert.deepEqual(mgrAccess.hiddenReasons(access, { mgr1: ind._id, mgr2: lap._id }), [{ field: 'mgr2', value: String(lap._id) }]);
});

test('removed values that were deleted from the MGR master hide nothing; admins are never limited', async () => {
    saved = { mgrRemoved: [oid()] };
    assert.equal(await mgrAccess.getUserMgrAccess(user()), null);
    saved = { mgrRemoved: [it._id] };
    assert.equal(await mgrAccess.getUserMgrAccess(user('admin')), null);
});

test('an earlier list of allowed values still limits as before', async () => {
    saved = { mgrAccess: [ind._id] };
    const access = await mgrAccess.getUserMgrAccess(user());
    assert.deepEqual(plain(access), plain({ mgr1: [ind._id] }));
    assert.ok(mgrAccess.hiddenProductCondition(access).$and, 'the rule for allowed values');
    assert.deepEqual(plain(await mgrAccess.mgrAccessCondition(request())), plain({ productId: { $nin: [hidden], $ne: null } }));
    assert.equal((await mgrAccess.describeMgrAccess(access)).removed, undefined);
});

const save = async (body) => {
    const res = makeRes();
    await userController.updateUserMgrAccess({ user: { ...user('admin'), name: 'Admin' }, params: { id: String(userId) }, body }, res);
    return res;
};

test('saving stores the removed values and drops the earlier list', async () => {
    saved = { mgrAccess: [ind._id] };
    const res = await save({ mgrRemoved: [String(it._id), String(it._id)] });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(plain(db.queries('User', 'updateOne')[0].getUpdate().$set), { mgrRemoved: [String(it._id)], mgrAccess: [] });
    assert.deepEqual(res.body.mgrRemoved, [String(it._id)]);
    assert.deepEqual(audit[0].newValue, { mgrRemoved: ['MGR1 IT'] });
    assert.deepEqual(plain(audit[0].oldValue), { mgrRemoved: [], mgrAccess: [String(ind._id)] });
});

test('a page still sending allowed values is refused, not read the other way round', async () => {
    const res = await save({ mgrAccess: [String(ind._id)] });
    assert.equal(res.statusCode, 409);
    assert.equal(db.queries('User', 'updateOne').length, 0);
    assert.equal((await save({ mgrRemoved: ['x'] })).statusCode, 400);
    assert.equal((await save({ mgrRemoved: [String(oid())] })).statusCode, 400, 'a value that is not in the master');
});
