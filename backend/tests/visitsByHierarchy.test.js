// Service Visits follow the reporting tree (client, 2026-12-16: an employee saw every visit of the
// branch), and the Tickets Register's Status filter takes several statuses. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const visitController = require('../controllers/serviceVisitController');
const ticketController = require('../controllers/ticketController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const employeeId = oid();
const juniorId = oid();
const ownEngineerId = oid();
const juniorEngineerId = oid();
const ownTicketId = oid();
const juniorTicketId = oid();

const db = install((query) => {
    const name = query.model.modelName;
    const filter = query.getFilter ? query.getFilter() : {};
    if (name === 'User' && query.op === 'find') {
        return [
            { _id: employeeId, email: 'employee@x.test', reportsTo: null },
            { _id: juniorId, email: 'junior@x.test', reportsTo: employeeId },
        ];
    }
    if (name === 'User' && query.op === 'findOne') return { mgrAccess: [] };
    if (name === 'EmployeeProfile' && query.op === 'find') return [];
    if (name === 'Engineer' && query.op === 'find') {
        const emails = [filter, ...(filter.$or || [])].flatMap((c) => c.email?.$in || c.email || []);
        return [
            ...(emails.includes('employee@x.test') ? [{ _id: ownEngineerId }] : []),
            ...(emails.includes('junior@x.test') ? [{ _id: juniorEngineerId }] : []),
        ];
    }
    if (name === 'Salesperson' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'distinct') return [ownTicketId, juniorTicketId];
    if (name === 'Ticket' && query.op === 'findOne') return null;
    if (name === 'ServiceVisit' && query.op === 'find') return [];
    if (name === 'ServiceVisit' && query.op === 'findOne') return null;
    if (name === 'Ticket' && query.op === 'find') return [];
    if (name === 'Ticket' && query.op === 'countDocuments') return 0;
    if (name === 'Customer' && query.op === 'find') return [];
    return new Error(`unexpected query ${name}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => db.reset());

const user = (role) => ({ id: String(employeeId), email: 'employee@x.test', role, companyId });
const req = (role, extra = {}) => ({ user: user(role), query: {}, params: {}, body: {}, ...extra });
const ids = (list) => list.map(String).sort();

test('an employee sees the visits of their own and their team\'s tickets and engineers only', async () => {
    const res = makeRes();
    await visitController.getVisits(req('employee'), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));

    const [ticketsSeen] = db.queries('Ticket', 'distinct');
    const ticketOr = ticketsSeen.getFilter().$or;
    const creators = ticketOr.find((c) => c.createdBy).createdBy.$in;
    assert.deepEqual(ids(creators), ids([employeeId, juniorId]), 'tickets raised by the employee or the team');
    assert.deepEqual(ids(ticketOr.find((c) => c.assignedEngineerId).assignedEngineerId.$in), ids([ownEngineerId, juniorEngineerId]));

    const visitFilter = db.queries('ServiceVisit', 'find')[0].getFilter();
    const [visible] = visitFilter.$and;
    assert.deepEqual(ids(visible.$or[0].ticketId.$in), ids([ownTicketId, juniorTicketId]));
    assert.deepEqual(ids(visible.$or[1].engineerId.$in), ids([ownEngineerId, juniorEngineerId]));
});

test('admins and managers still see every visit of the branch', async () => {
    for (const role of ['admin', 'manager']) {
        db.reset();
        const res = makeRes();
        await visitController.getVisits(req(role), res);
        assert.equal(res.statusCode, 200);
        assert.equal(db.queries('Ticket', 'distinct').length, 0);
        assert.equal(db.queries('ServiceVisit', 'find')[0].getFilter().$and, undefined);
    }
});

test('a visit outside the employee\'s tree cannot be opened, checked in, checked out or rescheduled', async () => {
    const id = String(oid());
    for (const action of ['getVisitById', 'checkIn', 'checkOut', 'rescheduleVisit']) {
        db.reset();
        const res = makeRes();
        await visitController[action](req('employee', { params: { id }, body: { actionType: 'close_visit' } }), res);
        assert.equal(res.statusCode, 404, action);
        const filter = db.queries('ServiceVisit', 'findOne')[0].getFilter();
        assert.equal(String(filter._id), id);
        assert.ok(filter.$and?.[0]?.$or, `${action} looks only among the visible visits`);
    }
});

test('a visit is scheduled only for a ticket the employee sees in the register', async () => {
    const res = makeRes();
    await visitController.createVisit(req('employee', { body: { ticketId: String(oid()), engineerId: String(oid()), scheduledDate: new Date() } }), res);
    assert.equal(res.statusCode, 404);
    const filter = db.queries('Ticket', 'findOne')[0].getFilter();
    assert.ok(filter.$or.some((c) => c.createdBy), 'the hierarchy condition is applied');
});

test('Status filter: several statuses and groups at once', () => {
    const { statusCondition } = ticketController;
    assert.equal(statusCondition(''), null);
    assert.equal(statusCondition('all'), null);
    assert.deepEqual(statusCondition('Pending Customer'), { status: 'Pending Customer' });
    assert.deepEqual(statusCondition('Open,Assigned,Open'), { status: { $in: ['Open', 'Assigned'] } });
    assert.deepEqual(statusCondition('open_tickets'), { status: { $nin: ['Closed', 'Cancelled', 'Resolved'] } });
    assert.deepEqual(statusCondition('closed_tickets,Escalated'), {
        $or: [{ status: { $in: ['Resolved', 'Closed'] } }, { status: 'Escalated' }]
    });
});

test('the register applies several statuses, and the dashboard cards keep their own status rule', async () => {
    const list = async (query) => {
        db.reset();
        const res = makeRes();
        await ticketController.getTickets({ user: user('admin'), query: { tab: 'all', ...query } }, res);
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        return db.queries('Ticket', 'find')[0].getFilter();
    };
    const both = await list({ status: 'closed_tickets,Pending Customer' });
    assert.equal(both.status, undefined);
    assert.ok(both.$and.some((c) => c.$or?.some((s) => s.status === 'Pending Customer')));

    assert.deepEqual((await list({ status: 'Open,Escalated' })).status, { $in: ['Open', 'Escalated'] });
    assert.deepEqual((await list({ unassigned: 'true' })).status, { $nin: ['Resolved', 'Closed', 'Cancelled'] });
    assert.deepEqual((await list({ unassigned: 'true', status: 'Open,Assigned' })).status, { $in: ['Open', 'Assigned'] });
});

// Service Visits screen (client, 2026-12-29): own visits only, for admins and managers too.
test('?scope=self lists only the visits the user is the engineer of, whatever the role', async () => {
    for (const role of ['admin', 'manager']) {
        db.reset();
        const res = makeRes();
        await visitController.getVisits(req(role, { query: { scope: 'self' } }), res);
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        const { $and } = db.queries('ServiceVisit', 'find')[0].getFilter();
        assert.equal($and.length, 1);
        assert.deepEqual(ids($and[0].engineerId.$in), ids([ownEngineerId]), 'not the junior\'s');
    }
    db.reset();
    await visitController.getVisits(req('employee', { query: { scope: 'self' } }), makeRes());
    const { $and } = db.queries('ServiceVisit', 'find')[0].getFilter();
    assert.deepEqual(ids($and[0].engineerId.$in), ids([ownEngineerId]));
    assert.ok($and[1].$or, 'within what the employee may open');
});

test('Date filter of the register: whole Indian days, wrong dates refused', async () => {
    const { createdDateCondition } = ticketController;
    assert.equal(createdDateCondition({}), null);
    assert.deepEqual(createdDateCondition({ createdFrom: '2026-12-01', createdTo: '2026-12-01' }).condition, {
        createdAt: { $gte: new Date('2026-11-30T18:30:00.000Z'), $lt: new Date('2026-12-01T18:30:00.000Z') }
    });
    assert.deepEqual(createdDateCondition({ createdTo: '2026-12-31' }).condition, { createdAt: { $lt: new Date('2026-12-31T18:30:00.000Z') } });
    for (const query of [{ createdFrom: '2026-02-30' }, { createdFrom: 'x' }, { createdFrom: '2026-12-02', createdTo: '2026-12-01' }]) {
        const res = makeRes();
        await ticketController.getTickets({ user: user('admin'), query: { tab: 'all', ...query } }, res);
        assert.equal(res.statusCode, 400);
    }
    db.reset();
    await ticketController.getTickets({ user: user('admin'), query: { tab: 'all', createdFrom: '2026-12-01', status: 'Open' } }, makeRes());
    const filter = db.queries('Ticket', 'find')[0].getFilter();
    assert.equal(filter.status, 'Open');
    assert.deepEqual(filter.$and.find((c) => c.createdAt).createdAt, { $gte: new Date('2026-11-30T18:30:00.000Z') });
});
