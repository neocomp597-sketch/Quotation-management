// Customer Master keeps employees' own customer records and customers that serial numbers, their
// transfer records or tickets still name, and records every delete in the audit log
// (client, 2026-12-01: a bulk delete in ULARIA emptied 64 employees' My Assets). Run: npm test
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const AuditLog = require('../models/AuditLog');
const customers = require('../controllers/customerController');

const oid = () => new mongoose.Types.ObjectId();
const user = { id: String(oid()), name: 'Branch User', companyId: oid(), role: 'admin' };

const employeeRecord = { _id: oid(), companyName: 'Patel Kishankumar Bharatbhai', externalCode: 'SBUI2308', employeeProfileId: oid() };
const utility = { _id: oid(), companyName: 'BD-JDVVNL', externalCode: 'BD1' }; // 17 serial numbers, 18 tickets
const pastHolder = { _id: oid(), companyName: 'Old Holder', externalCode: 'OH1' }; // only in transfer history
const unused = { _id: oid(), companyName: 'Duplicate Entry', externalCode: 'DUP1' };
const unused2 = { _id: oid(), companyName: 'Typo Customer', externalCode: 'TYPO' };
const all = [employeeRecord, utility, pastHolder, unused, unused2];

// Counts the aggregations answer, by model and field: { 'Asset.customerId': { id: n } }
const counts = {
    'Asset.customerId': { [utility._id]: 17 },
    'SerialTransfer.customerId': {},
    'SerialTransfer.previousCustomerId': { [pastHolder._id]: 2 },
    'Ticket.customerId': { [utility._id]: 18 }
};

let auditFails = false;
const recorded = [];
const realCreate = AuditLog.create;
AuditLog.create = async (docs) => {
    if (auditFails) throw new Error('audit log unavailable');
    recorded.push(...docs);
    return docs;
};

const db = install((query) => {
    const name = query.model.modelName;
    if (query.op === 'aggregate') {
        const field = Object.keys(query.pipeline[0].$match)[0];
        const ids = query.pipeline[0].$match[field].$in.map(String);
        return Object.entries(counts[`${name}.${field}`] || {})
            .filter(([id]) => ids.includes(id))
            .map(([id, count]) => ({ _id: new mongoose.Types.ObjectId(id), count }));
    }
    if (name === 'Customer' && query.op === 'findOne') return all.find((c) => String(c._id) === String(query.getFilter()._id)) || null;
    if (name === 'Customer' && query.op === 'find') {
        const ids = query.getFilter()._id.$in.map(String);
        return all.filter((c) => ids.includes(String(c._id)));
    }
    if (name === 'Customer' && query.op === 'deleteOne') return { deletedCount: 1 };
    if (name === 'Customer' && query.op === 'deleteMany') return { deletedCount: query.getFilter()._id.$in.length };
    return [];
});
after(() => { db.restore(); AuditLog.create = realCreate; });
beforeEach(() => { db.reset(); recorded.length = 0; auditFails = false; });

const deleteOne = async (id) => {
    const res = makeRes();
    await customers.deleteCustomer({ user, params: { id: String(id) } }, res);
    return res;
};
const bulkDelete = async (ids) => {
    const res = makeRes();
    await customers.bulkDeleteCustomers({ user, body: { ids: ids.map(String) } }, res);
    return res;
};
const deletes = () => [...db.queries('Customer', 'deleteOne'), ...db.queries('Customer', 'deleteMany')];

test("an employee's own customer record is not deleted", async () => {
    const res = await deleteOne(employeeRecord._id);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /Patel Kishankumar Bharatbhai cannot be deleted: it is an employee's own record/);
    assert.equal(deletes().length, 0);
    assert.equal(recorded.length, 0);
});

test('a customer that serial numbers and tickets still name is not deleted, in any branch', async () => {
    const res = await deleteOne(utility._id);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, 'BD-JDVVNL cannot be deleted: it still has 17 serial numbers and 18 tickets.');
    assert.equal(deletes().length, 0);
    db.queries('Asset', 'aggregate').forEach((query) => assert.equal(query.options.bypassBranch, true));
});

test('a customer only in Serial No Transfer history is not deleted either', async () => {
    const res = await deleteOne(pastHolder._id);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /: it still has 2 Serial No Transfer records\.$/);
});

test('an unused customer is deleted, after its whole record goes into the audit log', async () => {
    const res = await deleteOne(unused._id);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].action, 'CUSTOMER_DELETED');
    assert.equal(recorded[0].userName, 'Branch User');
    assert.deepEqual(recorded[0].oldValue, unused);
    assert.equal(String(db.queries('Customer', 'deleteOne')[0].getFilter()._id), String(unused._id));
});

test('nothing is deleted when the audit log cannot record it', async () => {
    auditFails = true;
    const res = await quietly(() => deleteOne(unused._id));
    assert.equal(res.statusCode, 500);
    assert.equal(deletes().length, 0);
});

test('bulk delete removes only the customers that may go and lists the ones it kept', async () => {
    const res = await bulkDelete(all.map((c) => c._id));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.deletedCount, 2);
    const [query] = db.queries('Customer', 'deleteMany');
    assert.deepEqual(query.getFilter()._id.$in.map(String).sort(), [unused._id, unused2._id].map(String).sort());
    assert.deepEqual(recorded.map((entry) => String(entry.entityId)).sort(), [unused._id, unused2._id].map(String).sort());
    assert.deepEqual(res.body.kept.map((c) => c.name), ['Patel Kishankumar Bharatbhai', 'BD-JDVVNL', 'Old Holder']);
    assert.equal(res.body.message, "2 customers deleted. 3 customers kept, because they are employees' own records or still have serial numbers or tickets.");
});

test('bulk delete of only protected customers deletes nothing', async () => {
    const res = await bulkDelete([employeeRecord._id, utility._id]);
    assert.equal(res.body.deletedCount, 0);
    assert.equal(res.body.kept.length, 2);
    assert.equal(deletes().length, 0);
    assert.equal(recorded.length, 0);
    assert.match(res.body.message, /^No customers were deleted\./);
});
