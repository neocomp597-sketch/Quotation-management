// Tickets Register column sorting (client, 2026-12-08): every column heading sorts the list; the
// sort covers all matching tickets, not only the page shown. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const managerId = oid();
const day = 24 * 60 * 60 * 1000;
const now = Date.now();

const ticket = (ticketNo, extra) => ({ _id: oid(), ticketNo, createdAt: new Date(now - extra.age * day), ...extra });
const tickets = [
    ticket('CSM-2026-0009', { age: 1, status: 'Closed', customerId: { customerName: 'zeta traders' } }),
    ticket('CSM-2026-0010', { age: 9, status: 'Open', customerId: { customerName: 'Alpha Ltd' } }),
    ticket('CSM-2026-0100', { age: 3, status: 'In Progress', customerId: null }),
    ticket('CSM-2026-0011', { age: 5, status: 'Assigned', customerId: { customerName: 'Beta Co' } }),
];

const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'User' && query.op === 'find') return [{ _id: managerId, email: 'manager@x.test', reportsTo: null }];
    if (name === 'User' && query.op === 'findOne') return { _id: managerId, email: 'manager@x.test' };
    if (['EmployeeProfile', 'Engineer', 'Salesperson'].includes(name) && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'find') {
        const ids = query.getFilter()._id?.$in;
        // The page's tickets come back in the database's own order, not the sorted one.
        return ids ? tickets.filter((t) => ids.some((id) => String(id) === String(t._id))).reverse() : tickets;
    }
    if (name === 'Ticket' && query.op === 'countDocuments') return tickets.length;
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => db.reset());

const list = async (query) => {
    const res = makeRes();
    await ticketController.getTickets({ user: { id: String(managerId), email: 'manager@x.test', role: 'admin', companyId }, query: { tab: 'all', ...query } }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return res.body;
};
const numbers = (body) => body.data.map((t) => t.ticketNo);

test('customer sorts A to Z across all tickets, a ticket without one last; only the page is loaded', async () => {
    const body = await list({ sortBy: 'customer', sortOrder: 'asc', page: 1, limit: 2 });
    assert.deepEqual(numbers(body), ['CSM-2026-0010', 'CSM-2026-0011']);
    assert.equal(body.pagination.total, 4);
    assert.equal(body.pagination.pages, 2);
    assert.equal(db.queries('Ticket', 'find')[1].getFilter()._id.$in.length, 2);
    assert.deepEqual(numbers(await list({ sortBy: 'customer', sortOrder: 'desc', limit: 10 })), ['CSM-2026-0009', 'CSM-2026-0011', 'CSM-2026-0010', 'CSM-2026-0100']);
});

test('days pending: most pending first when descending; closed tickets are not pending and go last', async () => {
    assert.deepEqual(numbers(await list({ sortBy: 'pending', sortOrder: 'desc', limit: 10 })), ['CSM-2026-0010', 'CSM-2026-0011', 'CSM-2026-0100', 'CSM-2026-0009']);
    assert.deepEqual(numbers(await list({ sortBy: 'pending', sortOrder: 'asc', limit: 10 })), ['CSM-2026-0100', 'CSM-2026-0011', 'CSM-2026-0010', 'CSM-2026-0009']);
});

test('status follows the ticket flow; ticket numbers sort as numbers', async () => {
    assert.deepEqual(numbers(await list({ sortBy: 'status', sortOrder: 'asc', limit: 10 })), ['CSM-2026-0010', 'CSM-2026-0011', 'CSM-2026-0100', 'CSM-2026-0009']);
    assert.deepEqual(numbers(await list({ sortBy: 'ticketNo', sortOrder: 'asc', limit: 10 })), ['CSM-2026-0009', 'CSM-2026-0010', 'CSM-2026-0011', 'CSM-2026-0100']);
});

test('Created On sorts in the database, newest first by default', async () => {
    await list({});
    assert.deepEqual(db.queries('Ticket', 'find')[0].getOptions().sort, { createdAt: -1, _id: -1 });
    db.reset();
    await list({ sortBy: 'createdAt', sortOrder: 'asc' });
    assert.deepEqual(db.queries('Ticket', 'find')[0].getOptions().sort, { createdAt: 1, _id: -1 });
    db.reset();
    await list({ sortBy: 'nonsense' });
    assert.deepEqual(db.queries('Ticket', 'find')[0].getOptions().sort, { createdAt: -1, _id: -1 });
});

test('Assigned To sorts by the engineer shown: the one assigned, else the first of an older list; unassigned last', async () => {
    const before = tickets.map((t) => ({ ...t }));
    const [a, b, c, d] = tickets;
    a.assignedEngineerId = { _id: oid(), name: 'Meera' };
    a.assignedEngineerIds = [{ _id: oid(), name: 'Aarav' }]; // left over from before a reassignment
    b.assignedEngineerIds = [{ _id: oid(), name: 'Bela' }];
    c.assignedEngineerId = { _id: oid(), name: 'Zoya' };
    d.assignedEngineerIds = [];
    try {
        assert.deepEqual(numbers(await list({ sortBy: 'assignedTo', sortOrder: 'asc', limit: 10 })), [b, a, c, d].map((t) => t.ticketNo));
        assert.deepEqual(numbers(await list({ sortBy: 'assignedTo', sortOrder: 'desc', limit: 10 })), [c, a, b, d].map((t) => t.ticketNo));
    } finally {
        tickets.forEach((t, i) => { delete t.assignedEngineerId; delete t.assignedEngineerIds; Object.assign(t, before[i]); });
    }
});
