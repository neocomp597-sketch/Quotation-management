// My Profile (client, 2026-12-06): leaves are counted without Sundays, checked against the year's
// balance and other requests, approved only by the employee's Reporting To manager; documents are
// the owner's only. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const LeaveRequest = require('../models/LeaveRequest');
const myProfile = require('../controllers/myProfileController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const employeeId = oid();
const userId = oid();
const user = { id: String(userId), name: 'Rajshri Jadhav', role: 'it_infra', companyId: String(companyId) };

let data;
const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'User' && query.op === 'findOne') return data.linked ? { _id: userId, employeeProfileId: employeeId } : { _id: userId, employeeProfileId: null };
    if (name === 'EmployeeProfile' && query.op === 'findOne') return { _id: employeeId, name: 'Rajshri Jadhav', companyId };
    if (name === 'EmployeeProfile' && query.op === 'distinct') return data.reportees;
    if (name === 'LeaveRequest' && query.op === 'aggregate') return data.used;
    if (name === 'LeaveRequest' && query.op === 'findOne') return data.clash;
    if (name === 'LeaveRequest' && query.op === 'countDocuments') return 7;
    if (name === 'LeaveRequest' && query.op === 'findOneAndUpdate') return data.updated;
    if (name === 'EmployeeDocument' && query.op === 'findOne') return data.document;
    if (query.op === 'updateOne') return { matchedCount: 1 };
    return new Error(`unexpected query ${name}.${query.op}`);
});
const realCreate = LeaveRequest.create;
let created;
LeaveRequest.create = async (doc) => { created = doc; return { ...doc, _id: oid() }; };
after(() => { db.restore(); LeaveRequest.create = realCreate; });
beforeEach(() => {
    db.reset();
    created = null;
    data = { linked: true, used: [], clash: null, reportees: [], updated: null, document: null };
});

const call = async (handler, req) => {
    const res = makeRes();
    await handler({ user, query: {}, params: {}, body: {}, ...req }, res);
    return res;
};
const apply = (body) => call(myProfile.applyLeave, { body: { type: 'Casual Leave', reason: 'Family function', ...body } });

test('leave days leave out Sundays; a half day is half a day', () => {
    const { countLeaveDays } = myProfile._test;
    assert.equal(countLeaveDays('2026-12-04', '2026-12-08', false), 4); // Fri..Tue, Sunday 6th left out
    assert.equal(countLeaveDays('2026-12-06', '2026-12-06', false), 0);
    assert.equal(countLeaveDays('2026-12-07', '2026-12-07', true), 0.5);
    assert.equal(countLeaveDays('2026-12-08', '2026-12-07', false), 0);
});

test('a valid request is saved as pending with its working days and a request number', async () => {
    const res = await apply({ from: '2026-12-04', to: '2026-12-08', contact: '+91 98200 00000' });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(created.days, 4);
    assert.equal(created.year, 2026);
    assert.equal(created.requestNo, 'LV-2026-0008');
    assert.equal(String(created.employeeProfileId), String(employeeId));
    assert.equal(created.status, undefined); // the model's default, Pending
});

test('more days than the balance are refused', async () => {
    data.used = [{ _id: { type: 'Casual Leave', status: 'Approved' }, days: 10 }, { _id: { type: 'Casual Leave', status: 'Pending' }, days: 1 }];
    const res = await apply({ from: '2026-12-07', to: '2026-12-08' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, 'Not enough Casual Leave balance. Available: 1 day(s), requested: 2.');
    assert.equal(created, null);
});

test('overlapping dates, only-Sunday dates, reversed dates and a missing reason are refused', async () => {
    data.clash = { requestNo: 'LV-2026-0003' };
    assert.match((await apply({ from: '2026-12-07', to: '2026-12-08' })).body.message, /already have a leave request \(LV-2026-0003\)/);
    data.clash = null;
    assert.match((await apply({ from: '2026-12-06', to: '2026-12-06' })).body.message, /only Sundays/);
    assert.match((await apply({ from: '2026-12-08', to: '2026-12-07' })).body.message, /cannot be before/);
    assert.match((await apply({ from: '2026-12-07', to: '2026-12-07', reason: ' ' })).body.message, /reason/);
    assert.match((await apply({ from: '2026-12-30', to: '2027-01-02' })).body.message, /next year/);
    assert.equal(created, null);
});

test('a login without an employee record is told so', async () => {
    data.linked = false;
    const res = await apply({ from: '2026-12-07', to: '2026-12-07' });
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /not linked to an Employee Master record/);
});

test('only the Reporting To manager decides, and only pending requests', async () => {
    const res = await call(myProfile.decideTeamLeave, { params: { id: String(oid()) }, body: { decision: 'Approved' } });
    assert.equal(res.statusCode, 400);
    const filter = db.queries('LeaveRequest', 'findOneAndUpdate')[0].getFilter();
    assert.deepEqual(filter.employeeProfileId, { $in: [] }); // nobody reports to this user
    assert.equal(filter.status, 'Pending');
});

test("someone else's document is not found", async () => {
    const res = await call(myProfile.downloadDocument, { params: { id: String(oid()) } });
    assert.equal(res.statusCode, 404);
    const filter = db.queries('EmployeeDocument', 'findOne')[0].getFilter();
    assert.equal(String(filter.employeeProfileId), String(employeeId));
});

test('the photo is kept on the employee record, or on the login when it has none', async () => {
    const photo = 'data:image/jpeg;base64,AAAA';
    assert.equal((await call(myProfile.setPhoto, { body: { photo } })).body.photo, photo);
    assert.equal(db.queries('User', 'updateOne').length, 0);
    assert.equal(db.queries('EmployeeProfile', 'updateOne')[0].getUpdate().$set.photo, photo);

    db.reset();
    data.linked = false;
    assert.equal((await call(myProfile.setPhoto, { body: { photo } })).statusCode, 200);
    assert.equal(db.queries('EmployeeProfile', 'updateOne').length, 0);
    const [update] = db.queries('User', 'updateOne');
    assert.equal(String(update.getFilter()._id), String(userId));
    assert.equal(update.getUpdate().$set.photo, photo);
});
