// The employee a ticket is assigned to gets an email (client, 2026-12-26).
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');

// Replaced before the code under test loads it, so no test can send a real email.
const mailPath = require.resolve('../utils/sendEmail');
let mails;
let mailResult;
require.cache[mailPath] = {
    id: mailPath, filename: mailPath, loaded: true,
    exports: async (mail) => { mails.push(mail); if (mailResult instanceof Error) throw mailResult; return mailResult; }
};
const { sendTicketAssignedEmail } = require('../utils/ticketAssignedEmail');
const ticketController = require('../controllers/ticketController');
const Ticket = require('../models/Ticket');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const saket = { _id: oid(), name: 'Saket', email: 'Saket@test.local' };
const asha = { _id: oid(), name: 'Asha', email: '' };
const engineers = [saket, asha];
let stored;

const db = install((query) => {
    const { modelName } = query.model;
    const id = String(query.getFilter()._id || '');
    if (modelName === 'Engineer') {
        const found = engineers.find((e) => String(e._id) === id) || null;
        return query.op === 'find' ? engineers : found;
    }
    if (modelName === 'Ticket') return stored;
    if (modelName === 'Customer') return { customerName: 'A <b>& Co' };
    if (modelName === 'Product') return { productName: 'Laptop' };
    if (modelName === 'Priority') return { name: 'High' };
    return new Error(`unexpected query ${modelName}.${query.op}`);
});
after(() => db.restore());

const makeTicket = (engineerId = null) => {
    const ticket = new Ticket({
        ticketNo: 'CSM-2026-0841', companyId, customerId: oid(), productId: oid(), priorityId: oid(),
        issueTitle: 'No display', pincode: '400069', contactPhone: '9999999999', assignedEngineerId: engineerId
    });
    ticket.save = async () => ticket;
    return ticket;
};
beforeEach(() => { db.reset(); mails = []; mailResult = { success: true }; stored = makeTicket(); });

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const call = async (handler, body) => {
    const res = makeRes();
    await ticketController[handler]({ params: { id: String(stored._id) }, user: { id: String(oid()), name: 'Manager', companyId }, body }, res);
    await settle();
    return res;
};

test('the engineer is told which complaint was assigned, by whom and where to open it', async () => {
    await sendTicketAssignedEmail({ ticket: makeTicket(saket._id), previousEngineerId: null, assignedBy: 'Manager' });
    assert.equal(mails.length, 1);
    const [mail] = mails;
    assert.equal(mail.to, 'saket@test.local');
    assert.match(mail.subject, /CSM-2026-0841 has been assigned to you/);
    assert.equal(mail.variables.assigned_by, 'Manager');
    assert.equal(mail.variables.product_name, 'Laptop');
    assert.match(mail.variables.ticket_url, /\/csm\/tickets\/[0-9a-f]{24}$/);
    assert.ok(mail.html.includes('A &lt;b&gt;&amp; Co'), 'typed text is escaped');
    assert.ok(mail.template_id, 'without a template MSG91 would send the OTP email');
});

test('no email when unassigned, when it was already theirs or when they have no address', async () => {
    await sendTicketAssignedEmail({ ticket: makeTicket(), previousEngineerId: saket._id });
    await sendTicketAssignedEmail({ ticket: makeTicket(saket._id), previousEngineerId: String(saket._id) });
    await quietly(() => sendTicketAssignedEmail({ ticket: makeTicket(asha._id), previousEngineerId: null }));
    assert.equal(mails.length, 0);
});

test('Assign sends one email, and saving the same engineer again none', async () => {
    const body = { assignedEngineerId: String(saket._id) };
    assert.equal((await call('assignTicket', body)).statusCode, 200);
    assert.equal(mails.length, 1);
    await call('assignTicket', body);
    assert.equal(mails.length, 1);
});

test('Reassign emails the new engineer', async () => {
    stored = makeTicket(asha._id);
    assert.equal((await call('reassignTicket', { toEngineerId: String(saket._id), reason: 'Leave' })).statusCode, 200);
    assert.deepEqual(mails.map((mail) => mail.to), ['saket@test.local']);
});

test('a mail failure does not fail the assignment', async () => {
    mailResult = new Error('mail server down');
    const res = await quietly(() => call('assignTicket', { assignedEngineerId: String(saket._id) }));
    assert.equal(res.statusCode, 200);
    assert.equal(mails.length, 1);
});
