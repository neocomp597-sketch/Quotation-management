// Tickets list > Priority: picking another priority (PUT /csm/tickets/:id { priorityId }) moves the SLA
// deadlines to the new priority's hours from when the ticket was raised, and records it in the timeline
// (client, 2026-12-02). Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const raisedAt = new Date('2026-12-01T10:00:00Z');
const medium = { _id: oid(), name: 'Medium', responseSlaHours: 8, resolutionSlaHours: 48, companyId };
const high = { _id: oid(), name: 'High', responseSlaHours: 2, resolutionSlaHours: 12, companyId };
const ticketId = oid();
const ticket = { _id: ticketId, companyId, ticketNo: 'TKT-1', status: 'Open', priorityId: medium._id, createdAt: raisedAt };
const priorities = [medium, high];

const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'Ticket' && query.op === 'findOne') return new (query.model)(ticket);
    if (name === 'Ticket' && query.op === 'findOneAndUpdate') return { ...ticket, ...query.getUpdate().$set };
    if (name === 'Priority' && query.op === 'findOne') {
        const f = query.getFilter();
        return priorities.find(p => String(p._id) === String(f._id) && (!f.companyId || String(p.companyId) === String(f.companyId))) || null;
    }
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => db.reset());

const update = async (body) => {
    const res = makeRes();
    await ticketController.updateTicket({ user: { id: String(oid()), name: 'Akshat', role: 'admin', companyId }, params: { id: String(ticketId) }, body }, res);
    return res;
};

test('a new priority moves the SLA deadlines and is recorded in the timeline', async () => {
    const res = await update({ priorityId: String(high._id) });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const change = db.queries('Ticket', 'findOneAndUpdate')[0].getUpdate();
    assert.equal(String(change.$set.priorityId), String(high._id));
    assert.equal(change.$set.slaResponseDue.toISOString(), '2026-12-01T12:00:00.000Z');
    assert.equal(change.$set.slaResolutionDue.toISOString(), '2026-12-01T22:00:00.000Z');
    const entry = change.$push.timeline.$each[0];
    assert.equal(entry.activityType, 'PriorityChanged');
    assert.equal(entry.description, 'Priority changed from Medium to High by Akshat');
});

test("another company's priority is refused", async () => {
    const res = await update({ priorityId: String(oid()) });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, 'Invalid priority selected');
    assert.equal(db.queries('Ticket', 'findOneAndUpdate').length, 0);
});

test('the same priority changes nothing about the SLA', async () => {
    const res = await update({ priorityId: String(medium._id) });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const change = db.queries('Ticket', 'findOneAndUpdate')[0].getUpdate();
    assert.ok(!('priorityId' in change.$set));
    assert.ok(!('slaResolutionDue' in change.$set));
    assert.ok(!change.$push);
});
