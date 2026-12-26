// Opening a ticket of another branch: a user who may work in that branch is told which one it is, so
// the ticket page switches to it by itself (client, 2026-12-26); nobody else learns it exists.
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const usgaon = { _id: oid(), name: 'USGOAN' };
const home = oid();
const ticketId = oid();
let exists = true;
const db = install((query) => {
    const key = `${query.model.modelName}.${query.op}`;
    // Only the lookup across branches (it reads the branch alone) finds the ticket.
    if (key === 'Ticket.findOne') return exists && query.getOptions().bypassBranch ? { _id: ticketId, branchId: usgaon } : null;
    if (key.startsWith('Branch.')) return { _id: usgaon._id };
    if (/\.(find|distinct)$/.test(key)) return [];
    return null;
});
after(() => db.restore());
beforeEach(() => { db.reset(); exists = true; });
const open = async (user) => {
    const res = makeRes();
    await ticketController.getTicketById({
        params: { id: String(ticketId) }, query: {},
        user: { id: String(oid()), email: 'a@x.test', companyId, activeBranchId: String(home), ...user }
    }, res);
    return res;
};

test('an admin is given the branch to switch to', async () => {
    const res = await open({ role: 'admin', branchId: home });
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'TICKET_IN_OTHER_BRANCH');
    assert.deepEqual(res.body.branch, usgaon);
});

test('so is a user who was given that branch', async () => {
    const res = await open({ role: 'employee', assignedBranches: [home, usgaon._id] });
    assert.equal(res.body.code, 'TICKET_IN_OTHER_BRANCH');
});

test('a user without that branch only gets "not found"', async () => {
    const res = await open({ role: 'employee', assignedBranches: [home] });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { message: 'Ticket not found' });
});

test('a ticket that does not exist is "not found" for an admin too', async () => {
    exists = false;
    const res = await open({ role: 'admin', branchId: home });
    assert.deepEqual(res.body, { message: 'Ticket not found' });
});
