// Serial No Transfer > User Log (client, 2026-12-30): date, user, branch, serial, User ID, email and
// action of each transfer, branch transfer and edit. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { listUserLog } = require('../controllers/serialUserLogController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const [assetId, nashik, userId, employeeId] = [oid(), oid(), oid(), oid()];
const by = { createdBy: userId, createdByName: 'Asha Patil' };
const at = (day) => new Date(`2026-12-${day}T06:00:00Z`);
const base = { assetId, serialNumber: 'SR-1' };
const records = [
    { _id: oid(), ...base, ...by, entryType: 'Transferred', companyName: 'New Co', previousCustomerName: 'Old Co', branchId: nashik, createdAt: at('20') },
    { _id: oid(), ...base, ...by, entryType: 'Assigned', companyName: 'Old Co', branchId: nashik, createdAt: at('10') }
];
const moves = [{ _id: oid(), ...base, ...by, fromBranchName: 'ULARIA', toBranchName: 'NASHIK', transferNo: 'BT-1', transferDate: at('15') }];
const edit = (action, oldValue, newValue, day) => ({ _id: oid(), action, entityId: assetId, userId, userName: 'Asha Patil', oldValue, newValue, timestamp: at(day) });
const edits = [
    edit('ASSET_NO_UPDATED', { assetNo: '' }, { assetNo: 'A-7' }, '18'),
    edit('WARRANTY_END_UPDATED', { warrantyEnd: null }, { warrantyEnd: null }, '19'),
    edit('ATTRIBUTES_UPDATED', { attributes: [{ code: 'RAM', value: '8 GB' }, { code: 'Brand', value: '' }] }, { attributes: [{ code: 'RAM', value: '16 GB' }, { code: 'Brand', value: 'HP' }] }, '17')
];
let assetInScope;

const db = install((query) => {
    const name = `${query.model.modelName}.${query.op}`;
    const filter = query.getFilter?.() || {};
    if (name === 'SerialTransfer.find') return records;
    if (name === 'SerialTransfer.countDocuments') return records.length;
    if (name === 'SerialBranchTransfer.find') return moves;
    if (name === 'SerialBranchTransfer.countDocuments') return moves.length;
    if (name === 'AuditLog.find') return edits.filter((log) => filter.action.$in.includes(log.action));
    if (name === 'Asset.find') return assetInScope ? [{ _id: assetId, serialNumber: 'SR-1', branchId: nashik }] : [];
    if (name === 'Branch.find') return [{ _id: nashik, name: 'NASHIK' }];
    if (name === 'User.find') return [{ _id: userId, name: 'Asha Patil', email: 'asha@x.test', employeeProfileId: employeeId }];
    if (name === 'EmployeeProfile.find') return [{ _id: employeeId, employeeId: 'EMP9', externalEmployeeCode: 'HO811' }];
    if (name === 'User.distinct') return [userId];
    if (name === 'EmployeeProfile.distinct') return [];
    if (name === 'User.findOne') return null;
    return new Error(`unexpected query ${name}`);
});
after(() => db.restore());
beforeEach(() => { db.reset(); assetInScope = true; });

const log = async (query = {}) => {
    const res = makeRes();
    await listUserLog({ user: { id: String(oid()), role: 'admin', companyId: String(companyId), allowedBranchIds: null }, query, headers: {} }, res);
    return res;
};

test('every action, newest first, with who did it and the branch the serial was in then', async () => {
    const res = await log();
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.map((row) => [row.action, row.branch]), [
        ['Transferred to New Co (from Old Co)', 'NASHIK'],
        ['Asset No changed from blank to A-7', 'NASHIK'],
        ['RAM changed from 8 GB to 16 GB, Brand changed from blank to HP', 'NASHIK'],
        ['Branch transfer from ULARIA to NASHIK (BT-1)', 'ULARIA'],
        ['Assigned to Old Co', 'ULARIA']
    ]);
    const [row] = res.body.data;
    assert.deepEqual([row.updatedBy, row.serialNumber, row.userId, row.email], ['Asha Patil', 'SR-1', 'HO811', 'asha@x.test']);
    assert.equal(res.body.pagination.total, 5, 'an edit that changed nothing is not counted');
});

test('pages go on where the last one ended', async () => {
    const res = await log({ page: 2, limit: 4 });
    assert.deepEqual(res.body.data.map((row) => row.action), ['Assigned to Old Co']);
    assert.deepEqual([res.body.pagination.total, res.body.pagination.pages], [5, 2]);
});

test("the invoice's own customer is not an action of the user", async () => {
    await log();
    const types = db.queries('SerialTransfer', 'find')[0].getFilter().$and[0].entryType.$in;
    assert.deepEqual(types, ['Transferred', 'Assigned', 'Returned', 'Past Entry']);
});

test('the action filter reads only that kind', async () => {
    const res = await log({ action: 'Branch Transfer' });
    assert.deepEqual(res.body.data.map((row) => row.type), ['Branch Transfer']);
    assert.equal(db.queries('SerialTransfer').length, 0);
    assert.equal((await log({ action: 'nonsense' })).statusCode, 400);
});

test('edits of serials the user cannot see are left out', async () => {
    assetInScope = false;
    assert.ok(!(await log()).body.data.some((row) => row.type === 'Asset No'));
});

test('dates filter on when the action was saved', async () => {
    await log({ fromDate: '2026-12-10', toDate: '2026-12-20' });
    const range = db.queries('SerialTransfer', 'find')[0].getFilter().$and[0].createdAt;
    assert.equal(range.$gte.toISOString(), '2026-12-09T18:30:00.000Z');
    assert.equal(range.$lt.toISOString(), '2026-12-20T18:30:00.000Z');
    assert.equal((await log({ fromDate: '2026-12-20', toDate: '2026-12-10' })).statusCode, 400);
});
