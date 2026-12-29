// A ticket assigned to an employee whose login has another email than Employee Master (the engineer
// record carries that one) did not show for them (client, 2026-12-29). Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const employeeId = oid();
const engineerId = oid();
const otherEngineerId = oid();
const login = { _id: oid(), email: 'sbui1@x.test', employeeProfileId: employeeId };
const stranger = { _id: oid(), email: 'stranger@x.test', employeeProfileId: oid() };
const logins = [login, stranger];
let ticketData;
let saved = 0;

const db = install((query) => {
    const filter = query.getFilter();
    const key = `${query.model.modelName}.${query.op}`;
    if (key === 'User.find') return logins;
    if (key === 'User.findOne') return logins.find((user) => String(user._id) === String(filter._id)) || null;
    if (key === 'EmployeeProfile.find') return [{ _id: employeeId, email: 'shared@x.test' }];
    if (key === 'Engineer.find') {
        const linked = (filter.$or || []).flatMap((c) => c.employeeId?.$in || c.employeeId || []).map(String);
        return linked.includes(String(employeeId)) ? [{ _id: engineerId }] : [];
    }
    if (key === 'Engineer.findOne') {
        // By email: nobody. By employee (exists): the engineer, when the ticket is theirs.
        const mine = String(filter.employeeId) === String(employeeId)
            && (filter._id?.$in || []).map(String).includes(String(engineerId));
        return mine ? { _id: engineerId } : null;
    }
    if (key === 'Ticket.findOne') {
        const doc = new (query.model)(ticketData);
        doc.save = async () => { saved += 1; return doc; };
        return doc;
    }
    if (key === 'Ticket.countDocuments') return 0;
    if (['Salesperson.find', 'Ticket.find'].includes(key)) return [];
    return new Error(`unexpected query ${key}`);
});
after(() => db.restore());
beforeEach(() => {
    db.reset();
    saved = 0;
    ticketData = { _id: oid(), companyId, ticketNo: 'T-1', status: 'Assigned', createdBy: oid(), assignedEngineerId: engineerId };
});
const userOf = (person) => ({ id: String(person._id), email: person.email, name: 'Test', role: 'employee', companyId });

for (const tab of ['my', 'all', '']) {
    test(`the register lists it for the assignee (tab "${tab}")`, async () => {
        const res = makeRes();
        await ticketController.getTickets({ user: userOf(login), query: { tab } }, res);
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        const filter = db.queries('Ticket', 'find')[0].getFilter();
        assert.ok(filter.$and.some((c) => c.$or?.some((o) => o.assignedEngineerId?.$in?.some((id) => String(id) === String(engineerId)))));
    });
}

test('the assignee can open it', async () => {
    assert.equal(await ticketController.canViewTicketDetails(userOf(login), ticketData), true);
    // As its engineer, not through the search for a team's tickets.
    assert.equal(db.queries('Ticket', 'findOne').length, 0);
});

const changeStatus = async (person) => {
    const res = makeRes();
    await ticketController.updateStatus({ user: userOf(person), params: { id: String(ticketData._id) }, body: { status: 'In Progress' } }, res);
    return res;
};
test('the assignee can change its status; others cannot', async () => {
    const own = await changeStatus(login);
    assert.equal(own.statusCode, 200, JSON.stringify(own.body));
    assert.equal(saved, 1);
    assert.equal((await changeStatus(stranger)).statusCode, 403);
    ticketData.assignedEngineerId = otherEngineerId;
    assert.equal((await changeStatus(login)).statusCode, 403);
    assert.equal(saved, 1);
});
