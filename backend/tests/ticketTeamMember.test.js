// My Team Tickets > Team Member (client, 2026-12-07): a manager picks one person of their team and
// sees that person's tickets; someone outside the team cannot be picked. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const managerId = oid();
const saketId = oid();
const outsiderId = oid();
const saketEngineerId = oid();

const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'User' && query.op === 'find') {
        return [
            { _id: managerId, email: 'rajesh@x.test', reportsTo: null },
            { _id: saketId, email: 'saket@x.test', reportsTo: managerId, name: 'Saket Kadave' },
            { _id: outsiderId, email: 'other@x.test', reportsTo: null },
        ];
    }
    if (name === 'User' && query.op === 'findOne') return { _id: saketId, email: 'saket@x.test' };
    if (name === 'EmployeeProfile' && query.op === 'find') return [];
    if (name === 'Engineer' && query.op === 'find') {
        return query.getFilter().email === 'saket@x.test' || query.getFilter().email?.$in?.includes('saket@x.test') ? [{ _id: saketEngineerId }] : [];
    }
    if (name === 'Salesperson' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'countDocuments') return 0;
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => db.reset());

const list = async (query) => {
    const res = makeRes();
    // A new user object each time: the hierarchy is cached per request user.
    await ticketController.getTickets({ user: { id: String(managerId), email: 'rajesh@x.test', role: 'manager', companyId }, query: { tab: 'team', ...query } }, res);
    return res;
};

test("picking a team member lists that person's tickets only", async () => {
    const res = await list({ teamMember: String(saketId) });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const filter = db.queries('Ticket', 'find')[0].getFilter();
    const personOr = filter.$and.find((condition) => condition.$or?.some((c) => c.createdBy && String(c.createdBy) === String(saketId)));
    assert.ok(personOr, 'the person condition is applied');
    assert.ok(personOr.$or.some((c) => c.assignedEngineerId?.$in?.some((id) => String(id) === String(saketEngineerId))), 'their engineer record counts too');
});

test('someone outside the team is refused', async () => {
    const res = await list({ teamMember: String(outsiderId) });
    assert.equal(res.statusCode, 403);
    assert.equal(db.queries('Ticket', 'find').length, 0);
});
