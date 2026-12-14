// A reporting manager sees all tickets of the people reporting to them (client, 2026-12-14: Rajendra
// Rajpoot did not see Deepnarayan Kshatriya's), also when their own MGR access is limited, and when an
// employee's login has another email than Employee Master. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { reportingTeamOf } = require('../utils/reportingTeam');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const login = (name, employee, more = {}) => ({ _id: oid(), email: `${name}@x.test`, reportsTo: null, employeeProfileId: employee?._id || null, ...more });
const person = (name, manager, more = {}) => ({ _id: oid(), email: `${name}@x.test`, reportingTo: manager?._id || null, secondaryReportingTo: null, ...more });
const teamOf = (me, users, employees) => {
    const names = new Map(users.map((user) => [String(user._id), user.email.split('@')[0]]));
    return reportingTeamOf({ userId: String(me._id), email: me.email, users, employees }).userIds.map((id) => names.get(id)).sort();
};

test('an employee whose login has another email is in the team', () => {
    const boss = person('boss');
    const noMail = person('x', boss, { email: '' });
    const shared = person('mailbox', boss);
    const owner = person('mailbox');
    const ofOwner = person('stranger', owner);
    const me = login('boss', boss);
    const users = [me, login('sbui1', noMail), login('sbui2', shared), login('mailbox', owner), login('stranger', ofOwner)];
    // The login that holds the shared address counts, as before, but not the team of its owner.
    assert.deepEqual(teamOf(me, users, [boss, noMail, shared, owner, ofOwner]), ['mailbox', 'sbui1', 'sbui2']);
});

test('the tree is followed to the end through Reports To of the login and Reporting To, main and sub', () => {
    const boss = person('boss');
    const a = person('a', boss);
    const b = person('b');
    const c = person('c', null, { secondaryReportingTo: b._id });
    const me = login('boss', boss);
    const loginA = login('a', a);
    const users = [me, loginA, login('b', b, { reportsTo: loginA._id }), login('c', c), login('other', null)];
    assert.deepEqual(teamOf(me, users, [boss, a, b, c]), ['a', 'b', 'c']);
    assert.deepEqual(teamOf(users[3], users, [boss, a, b, c]), []);
});

test('people reporting to each other in a circle do not loop, and nobody is in their own team', () => {
    const a = person('a');
    const b = person('b', a);
    a.reportingTo = b._id;
    const me = login('a', a);
    assert.deepEqual(teamOf(me, [me, login('b', b)], [a, b]), ['b']);
});

const companyId = oid();
const it = oid();
const ind = oid();
const manager = person('rajendra');
const report = person('deepnarayan', manager, { email: 'erp@x.test' });
const managerLogin = login('rajendra', manager, { mgrAccess: [it] });
const reportLogin = login('deepnarayan', report);
const reportEngineer = oid();
const hiddenProduct = oid();
const db = install((query) => {
    const key = `${query.model.modelName}.${query.op}`;
    if (key === 'User.find') return [managerLogin, reportLogin];
    if (key === 'User.findOne') {
        const id = String(query.getFilter()._id);
        return [managerLogin, reportLogin].find((user) => String(user._id) === id) || null;
    }
    if (key === 'EmployeeProfile.find') return [manager, report];
    if (key === 'Engineer.find') {
        const linked = (query.getFilter().$or || []).flatMap((c) => c.employeeId?.$in || c.employeeId || []).map(String);
        return linked.includes(String(report._id)) ? [{ _id: reportEngineer }] : [];
    }
    if (key === 'MGR.find') return [{ _id: it, mgrType: 'MGR1' }, { _id: ind, mgrType: 'MGR1' }];
    if (key === 'Product.distinct') return [hiddenProduct];
    if (key === 'Ticket.countDocuments') return 0;
    if (['Salesperson.find', 'Ticket.find'].includes(key)) return [];
    return new Error(`unexpected query ${key}`);
});
after(() => db.restore());
beforeEach(() => db.reset());
const request = (query = {}) => ({ user: { id: String(managerLogin._id), email: managerLogin.email, role: 'manager', companyId }, query });
const has = (condition, field, id) => condition.$or.some((c) => c[field]?.$in?.some((value) => String(value) === String(id)));

test('MGR access does not hide the tickets of the people reporting to the user', async () => {
    const condition = await ticketController.getTicketMgrCondition(request());
    assert.ok(condition.$or.some((c) => c.productId), 'other tickets stay limited to the MGR values given');
    assert.ok(has(condition, 'createdBy', managerLogin._id), 'their own tickets');
    assert.ok(has(condition, 'createdBy', reportLogin._id), "tickets raised by their report");
    assert.ok(has(condition, 'assignedEngineerId', reportEngineer), 'tickets assigned to their report');
});

test("My Team Tickets lists the report's tickets, and the Team Member filter finds those assigned to them", async () => {
    const res = makeRes();
    await ticketController.getTickets(request({ tab: 'team', teamMember: String(reportLogin._id) }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const filter = db.queries('Ticket', 'find')[0].getFilter();
    const own = filter.$and.find((c) => c.$or.some((o) => String(o.createdBy) === String(reportLogin._id)));
    assert.ok(own.$or.some((o) => o.assignedEngineerId?.$in?.some((id) => String(id) === String(reportEngineer))));
    assert.ok(has(filter.$and.at(-1), 'createdBy', reportLogin._id));
});
