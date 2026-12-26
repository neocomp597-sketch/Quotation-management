// Searching several email IDs at once, the MGR dashboard's email filter, the assign dropdown's whole
// list (client, 2026-12-26). Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { searchPattern, matchingMasterIds } = require('../utils/assetSearch');
const serialTransfers = require('../controllers/serialTransferController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const holder = oid();
const people = Array.from({ length: 30 }, (_, i) => ({ _id: oid(), name: `Person ${i}`, status: 'Active' }));
const db = install((query) => {
    const { modelName } = query.model;
    if (query.op === 'distinct') return modelName === 'Customer' ? [holder] : [];
    if (modelName === 'EmployeeProfile') return people;
    if (modelName === 'Customer') return people.map((p) => ({ _id: oid(), companyName: p.name, employeeProfileId: p._id }));
    return [];
});
after(() => db.restore());
beforeEach(() => db.reset());
const admin = { id: String(oid()), companyId, role: 'admin', name: 'Admin' };

test('several email IDs match any of them in full, whatever separates them', () => {
    for (const text of ['ram@a.com, sita@a.com', 'ram@a.com;sita@a.com', 'ram@a.com sita@a.com', 'ram@a.com, sita@a.com, gee']) {
        const pattern = searchPattern(text);
        assert.ok(pattern.test('Ram@A.com') && pattern.test('sita@a.com'), text);
        assert.ok(!pattern.test('sriram@a.com') && !pattern.test('ram@aXcom'), text);
    }
});

test('other searches are unchanged', () => {
    assert.ok(searchPattern('Dell  Laptop').test('a dell laptop 15'));
    assert.ok(searchPattern('ram@').test('sriram@a.com'));
    assert.ok(searchPattern('A.1, B').test('x a.1, b'));
});

test("a customer's own email is searched only for an email ID", async () => {
    const fields = () => db.queries('Customer', 'distinct')[0].getFilter().$or.map((condition) => Object.keys(condition)[0]);
    await matchingMasterIds(companyId, searchPattern('ram@a.com, sita@a.com'));
    assert.ok(fields().includes('email'));
    db.reset();
    await matchingMasterIds(companyId, searchPattern('laptop'));
    assert.ok(!fields().includes('email'));
});

test('the MGR dashboard counts only what the searched people hold', async () => {
    const res = makeRes();
    await serialTransfers.mgrAssetSummary({ user: admin, query: { emails: 'ram@a.com, sita@a.com' } }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const match = JSON.stringify(db.queries('Asset', 'aggregate')[0].pipeline[0].$match);
    assert.ok(match.includes(String(holder)), match);
});

test('the assign dropdown lists every employee; a search still gives ten', async () => {
    const list = async (query) => {
        const res = makeRes();
        await serialTransfers.searchEmployeeCustomers({ user: admin, query }, res);
        return res.body.data.length;
    };
    assert.equal(await list({ all: 'true' }), 30);
    assert.equal(await list({ search: 'person' }), 10);
    assert.equal(await list({}), 0);
});
