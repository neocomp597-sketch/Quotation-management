// My Team Tickets > Team Member (client, 2026-12-07): a manager picks one person of their team and
// sees that person's tickets; someone outside the team cannot be picked. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');
const { isBranchBypassed, runWithTenant } = require('../middlewares/tenantContext');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const managerId = oid();
const saketId = oid();
const outsiderId = oid();
const saketEngineerId = oid();
const ulariaId = oid();
let ticketFindBypassedBranch = [];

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
        const emails = [query.getFilter(), ...(query.getFilter().$or || [])].flatMap((c) => c.email?.$in || c.email || []);
        return emails.includes('saket@x.test') ? [{ _id: saketEngineerId }] : [];
    }
    if (name === 'Salesperson' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'find') { ticketFindBypassedBranch.push(isBranchBypassed()); return []; }
    if (name === 'Ticket' && query.op === 'distinct') return [ulariaId, null];
    if (name === 'Branch' && query.op === 'find') return [{ _id: ulariaId, name: 'ULARIA', code: 'ULR' }];
    if (name === 'Customer' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'countDocuments') return 0;
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => { db.reset(); ticketFindBypassedBranch = []; });

const manager = () => ({ id: String(managerId), email: 'rajesh@x.test', role: 'manager', companyId });
// Inside a request of the header's branch, as authMiddleware runs it.
const inBranch = (fn) => runWithTenant(companyId, fn, { branchScoped: true, branchIds: [String(oid())] });
const list = async (query) => {
    const res = makeRes();
    // A new user object each time: the hierarchy is cached per request user.
    await inBranch(() => ticketController.getTickets({ user: manager(), query: { tab: 'team', ...query } }, res));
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

test("the team's tickets come from every branch, not only the header's", async () => {
    const res = await list({});
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(ticketFindBypassedBranch, [true]);
    assert.equal(db.queries('Ticket', 'find')[0].getFilter().branchId, undefined);
});

test('the Branch filter of My Team Tickets keeps one branch', async () => {
    const res = await list({ teamBranch: String(ulariaId) });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(String(db.queries('Ticket', 'find')[0].getFilter().branchId), String(ulariaId));
    assert.equal((await list({ teamBranch: 'nonsense' })).statusCode, 400);
});

// Client, 2026-12-29: a ticket raised in another branch and assigned to someone did not show for them.
test("My Tickets lists the user's own tickets of every branch, or of the one picked", async () => {
    const own = { tab: 'my' };
    for (const query of [own, { ...own, branchView: 'all' }, { ...own, branchView: String(ulariaId) }, { tab: 'all' }]) {
        const res = makeRes();
        await inBranch(() => ticketController.getTickets({ user: manager(), query }, res));
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    }
    assert.deepEqual(ticketFindBypassedBranch, [true, true, false, false]);
    // Only their own: not the team's.
    const condition = db.queries('Ticket', 'find')[0].getFilter().$and.at(-1);
    assert.deepEqual(condition.$or.find((c) => c.createdBy).createdBy.$in.map(String), [String(managerId)]);
});

test("the team list names the branches of the team's tickets", async () => {
    const res = makeRes();
    await inBranch(() => ticketController.getTeamMembers({ user: manager(), query: {} }, res));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.branches.map((b) => b.name), ['ULARIA']);
    assert.ok(db.queries('Ticket', 'distinct')[0].getOptions().bypassBranch);
});

test("the Customer filter of My Team Tickets lists the team's customers of every branch", async () => {
    const res = makeRes();
    await inBranch(() => ticketController.getTicketCustomers({ user: manager(), query: { tab: 'team' } }, res));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const query = db.queries('Ticket', 'find')[0];
    assert.ok(query.getOptions().bypassBranch);
    assert.ok(query.getFilter().$and.some((c) => c.$or?.some((o) => o.createdBy?.$in?.some((id) => String(id) === String(saketId)))));
    db.reset();
    await inBranch(() => ticketController.getTicketCustomers({ user: manager(), query: {} }, makeRes()));
    assert.ok(!db.queries('Ticket', 'find')[0].getOptions().bypassBranch, 'the other tabs keep the header branch');
});
