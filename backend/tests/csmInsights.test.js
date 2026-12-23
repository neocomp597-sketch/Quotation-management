// CSM Insights (client, 2026-12-22): charts of the CSM tickets for Ashok Advani's login only, with
// filters; the tickets are those of the CSM Dashboard. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const { canSeeCsmInsights, onlyCsmInsightsUsers } = require('../config/csmInsightsAccess');
const { getApiRequirement } = require('../config/apiPermissions');
const insights = require('../controllers/csmInsightsController');

const { parseFilters, buildInsights, slaState, granularityFor, istDay } = insights._internal;
const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const ashok = { id: String(oid()), companyId, role: 'admin', name: 'Ashok Advani', email: 'ashok.advani@stelmec.com' };
const otherAdmin = { ...ashok, id: String(oid()), name: 'Other', email: 'admin@stelmec.com' };

// ─── Who may open it ─────────────────────────────────────────────────────────
test('only Ashok Advani\'s login may open CSM Insights, whatever the role of the others', () => {
    assert.equal(canSeeCsmInsights(ashok), true);
    assert.equal(canSeeCsmInsights({ ...ashok, email: ' Ashok.Advani@Stelmec.com ' }), true);
    assert.equal(canSeeCsmInsights(otherAdmin), false);
    assert.equal(canSeeCsmInsights({ ...ashok, email: 'ashok.advani.abctest@stelmec.com' }), false);
    assert.equal(canSeeCsmInsights({ ...ashok, email: 'ho782@stelmec.com' }), false);
    assert.equal(canSeeCsmInsights({ role: 'SUPER_ADMIN' }), false);
    assert.equal(canSeeCsmInsights(null), false);
});

test('CSM_INSIGHTS_EMAILS on the server replaces the list', () => {
    process.env.CSM_INSIGHTS_EMAILS = 'boss@x.test, Second@X.test';
    try {
        assert.equal(canSeeCsmInsights({ email: 'second@x.test' }), true);
        assert.equal(canSeeCsmInsights(ashok), false);
    } finally {
        delete process.env.CSM_INSIGHTS_EMAILS;
    }
});

test('the route guard answers 403 to another login and lets Ashok through', () => {
    let passed = false;
    const res = makeRes();
    onlyCsmInsightsUsers({ user: otherAdmin }, res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(res.statusCode, 403);
    onlyCsmInsightsUsers({ user: ashok }, makeRes(), () => { passed = true; });
    assert.equal(passed, true);
});

test('the API also needs View on the CSM dashboards', async () => {
    assert.deepEqual(
        await getApiRequirement({ method: 'GET', originalUrl: '/api/csm/insights?from=2026-12-01' }),
        { anyOf: [['csm_dashboard', 'view'], ['csm_detail_dashboard', 'view']] }
    );
    assert.deepEqual(
        await getApiRequirement({ method: 'GET', originalUrl: '/api/csm/insights/filters' }),
        { anyOf: [['csm_dashboard', 'view'], ['csm_detail_dashboard', 'view']] }
    );
});

// ─── Filters ─────────────────────────────────────────────────────────────────
test('filters: dates are checked, unknown statuses and malformed ids are dropped, "none" is Not set', () => {
    const branch = oid();
    const filters = parseFilters({
        from: '2026-12-01', to: '2026-12-31',
        branches: `${branch},nonsense,none`,
        statuses: 'Open,Bogus,Closed',
        sources: 'Phone,none',
        sla: 'whatever'
    });
    assert.equal(filters.from.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.deepEqual(filters.branches.ids.map(String), [String(branch)]);
    assert.equal(filters.branches.none, true);
    assert.deepEqual(filters.statuses, ['Open', 'Closed']);
    assert.deepEqual(filters.sources, { values: ['Phone'], none: true });
    assert.equal(filters.sla, '');
    assert.throws(() => parseFilters({ from: '2026-02-30' }), /From date is not a valid date/);
    assert.throws(() => parseFilters({ from: '2026-12-10', to: '2026-12-01' }), /cannot be later/);
});

test('the trend is by day up to six weeks, then by week, then by month', () => {
    assert.equal(granularityFor(1), 'day');
    assert.equal(granularityFor(45), 'day');
    assert.equal(granularityFor(46), 'week');
    assert.equal(granularityFor(201), 'month');
});

test('a ticket raised at 00:30 in India counts on that Indian day, not the UTC day before', () => {
    assert.equal(istDay(new Date('2026-12-09T19:00:00.000Z')).toISOString().slice(0, 10), '2026-12-10');
    assert.equal(istDay(new Date('2026-12-09T18:00:00.000Z')).toISOString().slice(0, 10), '2026-12-09');
});

// ─── Figures ─────────────────────────────────────────────────────────────────
const now = new Date('2026-12-22T06:30:00.000Z');
const hoursAgo = (hours) => new Date(now.getTime() - hours * 3600000);
const high = { _id: oid(), name: 'High', color: '#f59e0b', resolutionSlaHours: 24 };
const low = { _id: oid(), name: 'Low', color: '#64748b', resolutionSlaHours: 72 };
const north = oid();
const engineer = oid();
const ticket = (more) => ({
    _id: oid(), ticketNo: 'CSM-2026-0001', issueTitle: 'Breaker trips', status: 'Open', priorityId: high._id,
    source: 'Phone', complaintType: '', branchId: north, customerId: null, assignedEngineerId: null, productId: null,
    createdAt: hoursAgo(10), slaResolutionDue: null, isSlaBreached: { resolution: false }, ...more
});

test('SLA: met / breached when resolved, on track / overdue while open, none when cancelled or without due', () => {
    assert.equal(slaState(ticket({ status: 'Resolved', resolvedAt: hoursAgo(5), slaResolutionDue: hoursAgo(2) }), now), 'met');
    assert.equal(slaState(ticket({ status: 'Closed', closedAt: hoursAgo(1), slaResolutionDue: hoursAgo(2) }), now), 'breached');
    assert.equal(slaState(ticket({ status: 'Closed', closedAt: hoursAgo(5), slaResolutionDue: hoursAgo(2), isSlaBreached: { resolution: true } }), now), 'breached');
    assert.equal(slaState(ticket({ slaResolutionDue: hoursAgo(-3) }), now), 'onTrack');
    assert.equal(slaState(ticket({ slaResolutionDue: hoursAgo(3) }), now), 'overdue');
    assert.equal(slaState(ticket({ status: 'Cancelled', slaResolutionDue: hoursAgo(3) }), now), 'none');
    assert.equal(slaState(ticket({}), now), 'none');
});

const names = {
    priorities: new Map([[String(high._id), high], [String(low._id), low]]),
    branches: new Map([[String(north), 'North']]),
    engineers: new Map([[String(engineer), 'Ravi']]),
    categories: new Map(),
    customers: new Map(),
    productMgr1: new Map(),
    mgr1: new Map()
};

test('cards, charts and the list of tickets needing a look', () => {
    const tickets = [
        ticket({ status: 'Closed', assignedEngineerId: engineer, createdAt: hoursAgo(30), closedAt: hoursAgo(20), slaResolutionDue: hoursAgo(6), isFirstCallResolved: true, feedback: { rating: 5 } }),
        ticket({ status: 'Resolved', assignedEngineerId: engineer, createdAt: hoursAgo(50), resolvedAt: hoursAgo(10), slaResolutionDue: hoursAgo(26), priorityId: low._id }),
        ticket({ ticketNo: 'OLD', status: 'Assigned', assignedEngineerId: engineer, createdAt: hoursAgo(100), slaResolutionDue: hoursAgo(76) }),
        ticket({ ticketNo: 'NEW', createdAt: hoursAgo(2), slaResolutionDue: hoursAgo(-22), source: ' ' }),
        ticket({ status: 'Cancelled', createdAt: hoursAgo(5) })
    ];
    const result = buildInsights({ tickets, closedInRange: tickets.slice(0, 2), previous: null, names, now, from: new Date('2026-12-15T00:00:00Z'), to: new Date('2026-12-22T00:00:00Z') });

    assert.deepEqual(
        { ...result.kpis },
        {
            total: 5, open: 2, closed: 2, cancelled: 1, unassigned: 1, overdue: 1, escalated: 0,
            closureRate: 50, slaMetPct: 50, avgResolutionHours: 25, medianResolutionHours: 25,
            fcrPct: 50, avgRating: 5, ratedCount: 1, closedInPeriod: 2
        }
    );
    assert.deepEqual(result.status.map((row) => [row.name, row.value]), [['Open', 1], ['Assigned', 1], ['Resolved', 1], ['Closed', 1], ['Cancelled', 1]]);
    assert.deepEqual(result.sla.map((row) => row.value), [1, 1, 1, 1]);
    // Shortest SLA first, with the master's colour.
    assert.deepEqual(result.priority.map((row) => [row.name, row.value, row.color]), [['High', 4, '#f59e0b'], ['Low', 1, '#64748b']]);
    assert.deepEqual(result.source.map((row) => [row.id, row.name, row.value]), [['Phone', 'Phone', 4], ['none', 'Not set', 1]]);
    assert.deepEqual(result.branch, [{ id: String(north), name: 'North', total: 5, open: 2, closed: 2, notStarted: 2, inProgress: 0, cancelled: 1 }]);
    assert.deepEqual(result.statusGroups.map((group) => [group.id, group.value]), [['notStarted', 2], ['inProgress', 0], ['closed', 2], ['cancelled', 1]]);
    assert.deepEqual(result.statusGroups[0].detail, [{ name: 'Open', value: 1 }, { name: 'Assigned', value: 1 }]);
    assert.deepEqual(result.engineers.map(({ name, assigned, open, closed, slaMetPct }) => ({ name, assigned, open, closed, slaMetPct })),
        [{ name: 'Ravi', assigned: 3, open: 1, closed: 2, slaMetPct: 50 }]);
    // Overdue first, then the oldest.
    assert.deepEqual(result.attention.map((row) => [row.ticketNo, row.overdue, row.ageDays]), [['OLD', true, 4], ['NEW', false, 0]]);
    assert.deepEqual(result.ageing.map((row) => row.value), [1, 0, 1, 0, 0, 0]);
    assert.deepEqual(result.resolutionTime.map((row) => row.value), [0, 1, 1, 0, 0]);
    // Eight days, by day; raised and closed counted on their Indian day.
    assert.equal(result.range.granularity, 'day');
    assert.equal(result.trend.length, 8);
    assert.equal(result.trend.reduce((sum, row) => sum + row.created, 0), 5);
    assert.equal(result.trend.reduce((sum, row) => sum + row.closed, 0), 2);
});

test('more than ten complaint types: the rest are one Others row', () => {
    const tickets = Array.from({ length: 12 }, (_, index) => ticket({ complaintType: `Type ${index}` }));
    const result = buildInsights({ tickets, closedInRange: [], previous: null, names, now, from: null, to: null });
    assert.equal(result.complaintType.length, 11);
    assert.deepEqual(result.complaintType[10], { id: null, name: 'Others', value: 2, others: true });
    assert.equal(result.range.openEnded, true);
});

test('Created: the tickets an engineer raised; one who only raised tickets still gets a row', () => {
    const meena = oid();
    const tickets = [ticket({ status: 'Closed', assignedEngineerId: engineer, closedAt: hoursAgo(1) }), ticket({})];
    const raised = new Map([[String(engineer), { name: 'Ravi', count: 2 }], [String(meena), { name: 'Meena', count: 1 }]]);
    const result = buildInsights({ tickets, closedInRange: [], previous: null, names, now, from: null, to: null, raised });
    assert.deepEqual(result.engineers.map(({ name, created, assigned, closed }) => ({ name, created, assigned, closed })), [
        { name: 'Ravi', created: 2, assigned: 1, closed: 1 },
        { name: 'Meena', created: 1, assigned: 0, closed: 0 }
    ]);
    // Without anything raised, every row says 0.
    const plain = buildInsights({ tickets, closedInRange: [], previous: null, names, now, from: null, to: null });
    assert.deepEqual(plain.engineers.map(({ name, created }) => [name, created]), [['Ravi', 0]]);
});

// ─── The request ─────────────────────────────────────────────────────────────
const product = oid();
const mgrIt = oid();
// What a test makes the database answer, per model: an array, or a function of the query.
let answers = {};
const db = install((query) => {
    const name = query.model.modelName;
    if (answers[name]) return typeof answers[name] === 'function' ? answers[name](query) : answers[name];
    if (name === 'Ticket' && query.op === 'find') return [];
    if (name === 'Product' && query.op === 'distinct') return [product];
    return [];
});
after(() => db.restore());
beforeEach(() => { db.reset(); answers = {}; });

const getInsights = async (query) => {
    const res = makeRes();
    await insights.getInsights({ user: ashok, query }, res);
    return res;
};

test('the filters go into the ticket query, within the CSM Dashboard\'s scope', async () => {
    const res = await getInsights({
        from: '2026-12-01', to: '2026-12-31', branches: String(north), statuses: 'Open', mgr1Ids: String(mgrIt), engineers: 'none'
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const [raised, , previous] = db.queries('Ticket', 'find');
    const filter = raised.getFilter();
    assert.equal(String(filter.companyId), String(companyId));
    const conditions = filter.$and;
    assert.deepEqual(conditions.find((c) => c.branchId).branchId.$in.map(String), [String(north)]);
    assert.deepEqual(conditions.find((c) => c.status).status, { $in: ['Open'] });
    assert.deepEqual(conditions.find((c) => c.assignedEngineerId).assignedEngineerId, { $in: [null] });
    assert.deepEqual(conditions.find((c) => c.productId).productId.$in.map(String), [String(product)]);
    // 1 Dec 00:00 to 1 Jan 00:00 in India.
    assert.deepEqual(conditions.find((c) => c.createdAt).createdAt, {
        $gte: new Date('2026-11-30T18:30:00.000Z'), $lt: new Date('2026-12-31T18:30:00.000Z')
    });
    // The 31 days before, for the comparison.
    assert.equal(previous.getFilter().$and.find((c) => c.createdAt).createdAt.$gte.toISOString(), '2026-10-30T18:30:00.000Z');
    assert.equal(res.body.range.granularity, 'day');
});

test('a malformed date is answered with 400, not a server error', async () => {
    const res = await quietly(() => getInsights({ from: '31-12-2026' }));
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /From date/);
});

// ─── Created: who raised the tickets ────────────────────────────────────────
const raviLogin = oid();
const meenaLogin = oid();
const adminLogin = oid();
const meenaProfile = oid();
const meenaEngineer = oid();
const engineerDocs = [
    { _id: engineer, name: 'Ravi', email: 'ravi@stelmec.com', employeeId: null },
    { _id: meenaEngineer, name: 'Meena', email: 'meena.old@stelmec.com', employeeId: meenaProfile }
];
const loginDocs = [
    // Matched by email (any case), and by employee profile.
    { _id: raviLogin, email: 'Ravi@Stelmec.com', employeeProfileId: null },
    { _id: meenaLogin, email: 'meena@stelmec.com', employeeProfileId: meenaProfile },
    { _id: adminLogin, email: 'admin@stelmec.com', employeeProfileId: null }
];

test('Created counts the tickets in view raised by each engineer\'s own login', async () => {
    const raisedTickets = [
        ticket({ assignedEngineerId: engineer, createdBy: raviLogin }),
        ticket({ createdBy: meenaLogin }),
        ticket({ createdBy: adminLogin }),
        ticket({ createdBy: null })
    ];
    answers = {
        Ticket: (query) => (query.op === 'find' ? raisedTickets : []),
        User: (query) => (query.getFilter()._id ? loginDocs : []),
        Engineer: engineerDocs
    };
    const res = await getInsights({});
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.engineers.map(({ name, created, assigned }) => ({ name, created, assigned })), [
        { name: 'Ravi', created: 1, assigned: 1 },
        { name: 'Meena', created: 1, assigned: 0 }
    ]);
    // Only the company's own logins and engineer records are looked at.
    const [users] = db.queries('User', 'find');
    assert.equal(String(users.getFilter().companyId), String(companyId));
    assert.deepEqual(users.getFilter()._id.$in.map(String).sort(), [raviLogin, meenaLogin, adminLogin].map(String).sort());
    assert.equal(String(db.queries('Engineer', 'find')[0].getFilter().companyId), String(companyId));
});

test('with an engineer picked, Created counts what they raised whoever it is assigned to', async () => {
    answers = {
        Ticket: (query) => {
            if (query.op !== 'find') return [];
            const filter = query.getFilter();
            return filter.$and?.some((c) => c.createdBy)
                ? [ticket({ createdBy: raviLogin }), ticket({ createdBy: raviLogin, assignedEngineerId: meenaEngineer })]
                : [ticket({ assignedEngineerId: engineer, createdBy: adminLogin })];
        },
        User: (query) => (query.getFilter().$or ? [loginDocs[0]] : []),
        Engineer: (query) => (query.getFilter()._id ? [engineerDocs[0]] : engineerDocs)
    };
    const res = await getInsights({ from: '2026-12-01', to: '2026-12-31', engineers: String(engineer) });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.engineers.map(({ name, created, assigned }) => ({ name, created, assigned })), [
        { name: 'Ravi', created: 2, assigned: 1 }
    ]);
    const raisedQuery = db.queries('Ticket', 'find').find((query) => query.getFilter().$and?.some((c) => c.createdBy));
    const conditions = raisedQuery.getFilter().$and;
    assert.deepEqual(conditions.find((c) => c.createdBy).createdBy.$in.map(String), [String(raviLogin)]);
    assert.equal(conditions.some((c) => c.assignedEngineerId), false);
    assert.ok(conditions.find((c) => c.createdAt), 'the same period');
});
