// Raise Ticket with photos: the ticket is saved, then the photos are added to it as a comment
// (POST /csm/tickets/:id/comments). An employee who raised the ticket was refused that comment
// ("You can only add comments to complaints assigned to you"), so the page reported a failure
// for a ticket that had been saved (client, 2026-12-22). Comments and escalation now follow the
// same rule as editing: admins and managers, whoever raised the ticket, and its engineers.
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const ticketId = oid();
const raiserId = oid();
const engineer = { _id: oid(), email: 'engineer@test.local', companyId };
const ticketData = { _id: ticketId, companyId, ticketNo: 'TKT-1', status: 'Open', createdBy: raiserId, assignedEngineerId: engineer._id };

let saved = [];
const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'Ticket' && query.op === 'findOne') {
        const doc = new (query.model)(ticketData);
        doc.save = async () => { saved.push(doc); return doc; };
        return doc;
    }
    if (name === 'Engineer' && query.op === 'findOne') {
        return query.getFilter().email === engineer.email ? engineer : null;
    }
    // The logins here are not linked to an employee.
    if (name === 'User' && query.op === 'findOne') return null;
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => { db.reset(); saved = []; });

const employee = (id, email) => ({ id: String(id), name: 'Test Employee', role: 'employee', email, companyId });
const raiser = employee(raiserId, 'raiser@test.local');
const stranger = employee(oid(), 'stranger@test.local');
const assignedEngineer = employee(oid(), engineer.email);

const comment = async (user) => {
    const res = makeRes();
    await ticketController.addComment({
        user,
        params: { id: String(ticketId) },
        body: { text: 'Support ticket attachments uploaded during registration.', attachments: ['/uploads/front.jpg'] }
    }, res);
    return res;
};

const escalate = async (user) => {
    const res = makeRes();
    await ticketController.escalateTicket({ user, params: { id: String(ticketId) }, body: {} }, res);
    return res;
};

test('the employee who raised the ticket can add its photos as a comment', async () => {
    const res = await comment(raiser);
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.attachments, ['/uploads/front.jpg']);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].comments.length, 1);
});

test('the assigned engineer can still comment', async () => {
    const res = await comment(assignedEngineer);
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
});

test('an employee who neither raised nor is assigned the ticket is refused', async () => {
    const res = await comment(stranger);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.message, /you raised or that are assigned to you/);
    assert.equal(saved.length, 0);
});

test('the employee who raised the ticket can escalate it; others cannot', async () => {
    const ok = await escalate(raiser);
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'Escalated');
    const refused = await escalate(stranger);
    assert.equal(refused.statusCode, 403);
});
