const mongoose = require('mongoose');
const Ticket = require('../models/Ticket');
const Branch = require('../models/Branch');
const Priority = require('../models/Priority');
const Engineer = require('../models/Engineer');
const User = require('../models/User');
const TicketCategory = require('../models/TicketCategory');
const ComplaintType = require('../models/ComplaintType');
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const MGR = require('../models/MGR');
const { dashboardTicketScope } = require('./csmDashboardController');
const { listSelectableBranches } = require('../utils/branchScope');
const { getMgrAccess, allowedMgr1Ids, accessCondition } = require('../utils/mgrAccess');

/**
 * CSM Insights: charts of the tickets for the logins in config/csmInsightsAccess.js. The tickets
 * counted are those of the CSM Dashboard (dashboardTicketScope: company, branches given, register
 * visibility, MGR access), narrowed by this screen's own filters. Dates are calendar days in India.
 */

const STATUSES = ['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Escalated', 'Resolved', 'Closed', 'Cancelled'];
/** The donut's groups of statuses; Not started and In progress together are the Open card. */
const STATUS_GROUPS = [
    { id: 'notStarted', name: 'Not started', statuses: ['Open', 'Assigned'] },
    { id: 'inProgress', name: 'In progress', statuses: ['In Progress', 'Pending Customer', 'Escalated'] },
    { id: 'closed', name: 'Closed', statuses: ['Resolved', 'Closed'] },
    { id: 'cancelled', name: 'Cancelled', statuses: ['Cancelled'] }
];
const groupOf = (status) => STATUS_GROUPS.find((group) => group.statuses.includes(status))?.id || 'notStarted';
const DONE = new Set(['Resolved', 'Closed']);
const NOT_OPEN = new Set(['Resolved', 'Closed', 'Cancelled']);
/** The "Not set" choice of a list filter. */
const NONE = 'none';
const NOT_SET = 'Not set';

const IST_OFFSET_MS = 330 * 60000;
const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const MAX_LIST = 200;
const CROSS_BRANCH = { bypassBranch: true };

const TICKET_FIELDS = [
    'ticketNo', 'issueTitle', 'status', 'priorityId', 'source', 'complaintType', 'categoryId', 'branchId',
    'assignedEngineerId', 'productId', 'customerId', 'createdBy', 'createdAt', 'resolvedAt', 'closedAt', 'slaResolutionDue',
    'isSlaBreached', 'isFirstCallResolved', 'escalationLevel', 'feedback.rating'
].join(' ');
const DONE_FIELDS = 'status resolvedAt closedAt slaResolutionDue isSlaBreached';

const httpError = (status, message) => Object.assign(new Error(message), { status });

// ─── Dates ──────────────────────────────────────────────────────────────────
/** A YYYY-MM-DD value as the UTC midnight of that date, or null when blank. */
const parseDay = (value, label) => {
    const text = String(value || '').trim();
    if (!text) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const day = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    if (!day || day.getUTCDate() !== Number(match[3])) throw httpError(400, `${label} is not a valid date.`);
    return day;
};
/** The moment calendar day `day` starts in India. */
const istStart = (day) => new Date(day.getTime() - IST_OFFSET_MS);
/** The calendar day in India of an instant, as the UTC midnight of that date. */
const istDay = (date) => {
    const shifted = new Date(new Date(date).getTime() + IST_OFFSET_MS);
    return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
};
const dayKey = (day) => day.toISOString().slice(0, 10);
const addDays = (day, days) => new Date(day.getTime() + days * DAY_MS);

/** The trend's step for a period of `days`: days up to six weeks, then weeks, then months. */
const granularityFor = (days) => (days <= 45 ? 'day' : days <= 200 ? 'week' : 'month');
/** The first day of the step `day` falls in (weeks start on Monday). */
const bucketStart = (day, granularity) => {
    if (granularity === 'week') return addDays(day, -((day.getUTCDay() + 6) % 7));
    if (granularity === 'month') return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
    return day;
};
const nextBucket = (day, granularity) => {
    if (granularity === 'week') return addDays(day, 7);
    if (granularity === 'month') return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1));
    return addDays(day, 1);
};

// ─── Filters ────────────────────────────────────────────────────────────────
const listParam = (value) => {
    const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
    return [...new Set(raw.map((item) => String(item).trim()).filter(Boolean))].slice(0, MAX_LIST);
};
/** The ids of a list filter, and whether "Not set" was picked; anything else is ignored. */
const idParam = (value) => {
    const values = listParam(value);
    return {
        ids: values.filter((item) => /^[a-f0-9]{24}$/i.test(item)).map((item) => new mongoose.Types.ObjectId(item)),
        none: values.includes(NONE)
    };
};
const textParam = (value) => {
    const values = listParam(value);
    return { values: values.filter((item) => item !== NONE), none: values.includes(NONE) };
};

/** The screen's filters from the query string; a malformed date is refused, unknown values dropped. */
const parseFilters = (query = {}) => {
    const from = parseDay(query.from, 'From date');
    const to = parseDay(query.to, 'To date');
    if (from && to && from > to) throw httpError(400, 'From date cannot be later than To date.');
    return {
        from,
        to,
        branches: idParam(query.branches),
        statuses: listParam(query.statuses).filter((status) => STATUSES.includes(status)),
        priorities: idParam(query.priorities),
        sources: textParam(query.sources),
        complaintTypes: textParam(query.complaintTypes),
        categories: idParam(query.categories),
        engineers: idParam(query.engineers),
        mgr1: idParam(query.mgr1Ids).ids,
        sla: ['met', 'breached'].includes(query.sla) ? query.sla : ''
    };
};

const idCondition = (field, { ids, none }) => (
    ids.length || none ? { [field]: { $in: [...ids, ...(none ? [null] : [])] } } : null
);
const textCondition = (field, { values, none }) => (
    values.length || none ? { [field]: { $in: [...values, ...(none ? [null, ''] : [])] } } : null
);

/**
 * The database conditions of the filters other than the dates, SLA (worked out per ticket) and
 * engineer (engineerCondition: the Created column looks past it).
 */
const filterConditions = async (filters) => {
    const conditions = [
        idCondition('branchId', filters.branches),
        filters.statuses.length ? { status: { $in: filters.statuses } } : null,
        idCondition('priorityId', filters.priorities),
        textCondition('source', filters.sources),
        textCondition('complaintType', filters.complaintTypes),
        idCondition('categoryId', filters.categories),
        // Tickets of the products carrying any of the MGR 1 values picked.
        filters.mgr1.length ? await accessCondition({ mgr1: filters.mgr1 }) : null
    ];
    return conditions.filter(Boolean);
};
const engineerCondition = (filters) => idCondition('assignedEngineerId', filters.engineers);

const withConditions = (base, ...conditions) => {
    const all = [...(base.$and || []), ...conditions.filter(Boolean)];
    return all.length ? { ...base, $and: all } : base;
};
const createdBetween = (start, end) => (
    start || end ? { createdAt: { ...(start ? { $gte: start } : {}), ...(end ? { $lt: end } : {}) } } : null
);
const doneBetween = (start, end) => {
    if (!start && !end) return null;
    const range = { ...(start ? { $gte: start } : {}), ...(end ? { $lt: end } : {}) };
    return { $or: [{ resolvedAt: range }, { resolvedAt: null, closedAt: range }] };
};

// ─── Per ticket ─────────────────────────────────────────────────────────────
const doneAt = (ticket) => ticket.resolvedAt || ticket.closedAt || null;
const hoursToResolve = (ticket) => {
    const done = doneAt(ticket);
    if (!DONE.has(ticket.status) || !done || !ticket.createdAt) return null;
    return Math.max(0, (new Date(done) - new Date(ticket.createdAt)) / HOUR_MS);
};

/**
 * Where a ticket stands against its resolution SLA: met / breached when resolved or closed, onTrack /
 * overdue while open, none when cancelled or without a due time.
 */
const slaState = (ticket, now) => {
    if (ticket.status === 'Cancelled' || !ticket.slaResolutionDue) return 'none';
    const due = new Date(ticket.slaResolutionDue);
    if (DONE.has(ticket.status)) {
        const done = doneAt(ticket);
        return ticket.isSlaBreached?.resolution || (done && new Date(done) > due) ? 'breached' : 'met';
    }
    return now > due ? 'overdue' : 'onTrack';
};
/** The SLA filter: Within SLA = met or on track, Breached = breached or overdue. */
const passesSla = (sla, now) => (ticket) => {
    if (!sla) return true;
    const state = slaState(ticket, now);
    return sla === 'met' ? state === 'met' || state === 'onTrack' : state === 'breached' || state === 'overdue';
};

// ─── Figures ────────────────────────────────────────────────────────────────
const round1 = (value) => (value === null || value === undefined ? null : Math.round(value * 10) / 10);
const percent = (part, whole) => (whole ? round1((part / whole) * 100) : null);
const average = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const median = (values) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const idOf = (value) => (value ? String(value._id || value) : null);
const textOf = (value) => String(value || '').trim();

/** Counts of `tickets` by `keyOf`, most first: [{ key, value }]. */
const countBy = (tickets, keyOf) => {
    const counts = new Map();
    tickets.forEach((ticket) => {
        const key = keyOf(ticket);
        counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value);
};
/** The first `limit` rows, the rest added up as one "Others" row (not filterable). */
const topWithOthers = (rows, limit) => {
    if (rows.length <= limit) return rows;
    const others = rows.slice(limit).reduce((sum, row) => sum + row.value, 0);
    return [...rows.slice(0, limit), { id: null, name: 'Others', value: others, others: true }];
};

const kpisOf = (tickets, now) => {
    const open = tickets.filter((ticket) => !NOT_OPEN.has(ticket.status));
    const done = tickets.filter((ticket) => DONE.has(ticket.status));
    const cancelled = tickets.filter((ticket) => ticket.status === 'Cancelled').length;
    const hours = done.map(hoursToResolve).filter((value) => value !== null);
    const sla = countBy(done, (ticket) => slaState(ticket, now));
    const slaCount = (state) => sla.find((row) => row.key === state)?.value || 0;
    const ratings = tickets.map((ticket) => Number(ticket.feedback?.rating)).filter((rating) => rating >= 1 && rating <= 5);
    return {
        total: tickets.length,
        open: open.length,
        closed: done.length,
        cancelled,
        unassigned: open.filter((ticket) => !ticket.assignedEngineerId).length,
        overdue: open.filter((ticket) => slaState(ticket, now) === 'overdue').length,
        escalated: tickets.filter((ticket) => ticket.status === 'Escalated' || Number(ticket.escalationLevel) > 0).length,
        closureRate: percent(done.length, tickets.length - cancelled),
        slaMetPct: percent(slaCount('met'), slaCount('met') + slaCount('breached')),
        avgResolutionHours: round1(average(hours)),
        medianResolutionHours: round1(median(hours)),
        fcrPct: percent(done.filter((ticket) => ticket.isFirstCallResolved).length, done.length),
        avgRating: round1(average(ratings)),
        ratedCount: ratings.length
    };
};

// Short names: they sit side by side under the columns on a phone.
const AGE_BUCKETS = [
    { name: '< 1 d', max: 1 }, { name: '1–3 d', max: 3 }, { name: '3–7 d', max: 7 },
    { name: '7–15 d', max: 15 }, { name: '15–30 d', max: 30 }, { name: '30+ d', max: Infinity }
];
const RESOLUTION_BUCKETS = [
    { name: '< 4 h', max: 4 }, { name: '4–24 h', max: 24 }, { name: '1–3 d', max: 72 },
    { name: '3–7 d', max: 168 }, { name: '7+ d', max: Infinity }
];
const histogram = (values, buckets) => buckets.map((bucket, index) => ({
    name: bucket.name,
    value: values.filter((value) => value >= (index ? buckets[index - 1].max : 0) && value < bucket.max).length
}));

/**
 * Everything the screen shows, worked out from the tickets raised in the period (`tickets`), those
 * resolved or closed in it (`closedInRange`, for the trend), those of the period before (`previous`,
 * null when the period is open-ended), the names of what they refer to (`names`) and, per engineer,
 * the tickets their own login raised (`raised`: engineer id -> { name, count }; the Created column).
 */
const buildInsights = ({ tickets, closedInRange, previous, names, now, from, to, raised = new Map() }) => {
    const name = (map, id, fallback = NOT_SET) => (id ? map.get(String(id)) || fallback : fallback);
    const open = tickets.filter((ticket) => !NOT_OPEN.has(ticket.status));
    const done = tickets.filter((ticket) => DONE.has(ticket.status));

    // Trend: raised per day / week / month of the period, and resolved or closed in it.
    const firstDay = from || (tickets.length
        ? istDay(new Date(Math.min(...tickets.map((ticket) => new Date(ticket.createdAt).getTime()))))
        : istDay(now));
    const lastDay = to || istDay(now);
    const days = Math.round((lastDay - firstDay) / DAY_MS) + 1;
    const granularity = granularityFor(days);
    const trend = [];
    const trendIndex = new Map();
    for (let day = bucketStart(firstDay, granularity); day <= lastDay && trend.length < 400; day = nextBucket(day, granularity)) {
        trendIndex.set(dayKey(day), trend.length);
        trend.push({ key: dayKey(day), created: 0, closed: 0 });
    }
    const addToTrend = (date, field) => {
        const index = trendIndex.get(dayKey(bucketStart(istDay(date), granularity)));
        if (index !== undefined) trend[index][field] += 1;
    };
    tickets.forEach((ticket) => addToTrend(ticket.createdAt, 'created'));
    closedInRange.forEach((ticket) => { if (doneAt(ticket)) addToTrend(doneAt(ticket), 'closed'); });

    const kpis = { ...kpisOf(tickets, now), closedInPeriod: closedInRange.length };

    const priorityRows = countBy(tickets, (ticket) => idOf(ticket.priorityId)).map(({ key, value }) => {
        const priority = key ? names.priorities.get(key) : null;
        return { id: key || NONE, name: priority?.name || NOT_SET, color: priority?.color || null, value, order: priority?.resolutionSlaHours ?? Infinity };
    }).sort((a, b) => a.order - b.order).map(({ order: _order, ...row }) => row);

    const branchStats = new Map();
    tickets.forEach((ticket) => {
        const id = idOf(ticket.branchId) || NONE;
        const row = branchStats.get(id) || {
            id, name: id === NONE ? 'No branch' : name(names.branches, id, 'Deleted branch'),
            total: 0, open: 0, closed: 0, notStarted: 0, inProgress: 0, cancelled: 0
        };
        row.total += 1;
        // closed (Resolved + Closed) is a group of its own; open = not started + in progress.
        row[groupOf(ticket.status)] += 1;
        if (!NOT_OPEN.has(ticket.status)) row.open += 1;
        branchStats.set(id, row);
    });

    // MGR 1 comes from the ticket's product; a typed product carries none.
    const mgr1Rows = countBy(tickets, (ticket) => {
        if (!ticket.productId) return 'noProduct';
        return names.productMgr1.get(String(ticket.productId)) || 'noMgr1';
    }).map(({ key, value }) => {
        if (key === 'noProduct') return { id: null, name: 'No product (typed)', value };
        if (key === 'noMgr1') return { id: null, name: 'No MGR 1', value };
        return { id: key, name: name(names.mgr1, key, 'Deleted MGR 1'), value };
    });

    const engineerStats = new Map();
    const engineerRow = (id, engineerName) => ({ id, name: engineerName, created: 0, assigned: 0, open: 0, closed: 0, hours: [], met: 0, breached: 0, ratings: [] });
    tickets.filter((ticket) => ticket.assignedEngineerId).forEach((ticket) => {
        const id = idOf(ticket.assignedEngineerId);
        const row = engineerStats.get(id) || engineerRow(id, name(names.engineers, id, 'Deleted engineer'));
        row.assigned += 1;
        if (DONE.has(ticket.status)) row.closed += 1;
        else if (!NOT_OPEN.has(ticket.status)) row.open += 1;
        const hours = hoursToResolve(ticket);
        if (hours !== null) row.hours.push(hours);
        const state = slaState(ticket, now);
        if (state === 'met') row.met += 1;
        if (state === 'breached') row.breached += 1;
        const rating = Number(ticket.feedback?.rating);
        if (rating >= 1 && rating <= 5) row.ratings.push(rating);
        engineerStats.set(id, row);
    });
    // An engineer who raised tickets but has none assigned still gets a row.
    raised.forEach(({ name: engineerName, count }, id) => {
        const row = engineerStats.get(id) || engineerRow(id, engineerName);
        row.created = count;
        engineerStats.set(id, row);
    });
    const engineers = [...engineerStats.values()]
        .sort((a, b) => b.closed - a.closed || b.assigned - a.assigned || b.created - a.created || a.name.localeCompare(b.name))
        // Every engineer, so one who only raises tickets is not cut off (the screen shows 10, then Show all).
        .slice(0, 200)
        .map(({ hours, met, breached, ratings, ...row }) => ({
            ...row,
            avgResolutionHours: round1(average(hours)),
            slaMetPct: percent(met, met + breached),
            avgRating: round1(average(ratings))
        }));

    const customerStats = new Map();
    tickets.forEach((ticket) => {
        const id = idOf(ticket.customerId);
        if (!id) return;
        const row = customerStats.get(id) || { id, name: name(names.customers, id, 'Deleted customer'), value: 0, open: 0 };
        row.value += 1;
        if (!NOT_OPEN.has(ticket.status)) row.open += 1;
        customerStats.set(id, row);
    });

    // Open tickets that need a look: overdue first, then the oldest.
    const attention = open
        .map((ticket) => ({ ticket, overdue: slaState(ticket, now) === 'overdue' }))
        .sort((a, b) => Number(b.overdue) - Number(a.overdue) || new Date(a.ticket.createdAt) - new Date(b.ticket.createdAt))
        .slice(0, 12)
        .map(({ ticket, overdue }) => {
            const priority = ticket.priorityId ? names.priorities.get(idOf(ticket.priorityId)) : null;
            return {
                id: idOf(ticket),
                ticketNo: ticket.ticketNo,
                title: ticket.issueTitle,
                status: ticket.status,
                priority: priority?.name || NOT_SET,
                priorityColor: priority?.color || null,
                customer: name(names.customers, idOf(ticket.customerId), ''),
                engineer: ticket.assignedEngineerId ? name(names.engineers, idOf(ticket.assignedEngineerId), '') : '',
                branch: ticket.branchId ? name(names.branches, idOf(ticket.branchId), '') : '',
                ageDays: Math.floor((now - new Date(ticket.createdAt)) / DAY_MS),
                overdue,
                dueAt: ticket.slaResolutionDue || null
            };
        });

    const slaRows = countBy(tickets, (ticket) => slaState(ticket, now));
    const slaCount = (state) => slaRows.find((row) => row.key === state)?.value || 0;

    return {
        range: { from: dayKey(firstDay), to: dayKey(lastDay), days, granularity, openEnded: !from },
        kpis,
        previous: previous ? { ...kpisOf(previous.tickets, now), closedInPeriod: previous.closedInRange.length } : null,
        trend,
        status: STATUSES.map((status) => ({ id: status, name: status, value: tickets.filter((ticket) => ticket.status === status).length }))
            .filter((row) => row.value),
        statusGroups: STATUS_GROUPS.map((group) => {
            const statuses = group.statuses
                .map((status) => ({ name: status, value: tickets.filter((ticket) => ticket.status === status).length }));
            return { id: group.id, name: group.name, statuses: group.statuses, value: statuses.reduce((sum, row) => sum + row.value, 0), detail: statuses.filter((row) => row.value) };
        }),
        sla: [
            { id: 'met', name: 'Met', value: slaCount('met') },
            { id: 'breached', name: 'Breached', value: slaCount('breached') },
            { id: 'onTrack', name: 'On track (open)', value: slaCount('onTrack') },
            { id: 'overdue', name: 'Overdue (open)', value: slaCount('overdue') }
        ],
        noSla: slaCount('none'),
        priority: priorityRows,
        source: countBy(tickets, (ticket) => textOf(ticket.source) || NONE)
            .map(({ key, value }) => ({ id: key, name: key === NONE ? NOT_SET : key, value })),
        complaintType: topWithOthers(countBy(tickets, (ticket) => textOf(ticket.complaintType) || NONE)
            .map(({ key, value }) => ({ id: key, name: key === NONE ? NOT_SET : key, value })), 10),
        category: countBy(tickets, (ticket) => idOf(ticket.categoryId) || NONE)
            .map(({ key, value }) => ({ id: key, name: key === NONE ? NOT_SET : name(names.categories, key, 'Deleted category'), value })),
        branch: [...branchStats.values()].sort((a, b) => b.total - a.total),
        mgr1: topWithOthers(mgr1Rows, 10),
        ageing: histogram(open.map((ticket) => (now - new Date(ticket.createdAt)) / DAY_MS), AGE_BUCKETS),
        resolutionTime: histogram(done.map(hoursToResolve).filter((value) => value !== null), RESOLUTION_BUCKETS),
        rating: [5, 4, 3, 2, 1].map((stars) => ({
            name: `${stars}★`,
            value: tickets.filter((ticket) => Number(ticket.feedback?.rating) === stars).length
        })),
        engineers,
        customers: [...customerStats.values()].sort((a, b) => b.value - a.value).slice(0, 8),
        attention,
        generatedAt: now.toISOString()
    };
};

/** Names (and priority colours, product MGR 1) of everything the tickets refer to, by id. */
const loadNames = async (tickets) => {
    const idsOf = (pick) => [...new Set(tickets.map(pick).map(idOf).filter(Boolean))];
    const [priorities, branches, engineers, categories, customers, products] = await Promise.all([
        Priority.find({ _id: { $in: idsOf((ticket) => ticket.priorityId) } }).select('name color resolutionSlaHours').setOptions(CROSS_BRANCH).lean(),
        // The ids come from the user's own tickets (as in the CSM Dashboard's branch summary).
        Branch.find({ _id: { $in: idsOf((ticket) => ticket.branchId) } }).select('name').setOptions({ bypassTenant: true }).lean(),
        Engineer.find({ _id: { $in: idsOf((ticket) => ticket.assignedEngineerId) } }).select('name').setOptions(CROSS_BRANCH).lean(),
        TicketCategory.find({ _id: { $in: idsOf((ticket) => ticket.categoryId) } }).select('name').setOptions(CROSS_BRANCH).lean(),
        Customer.find({ _id: { $in: idsOf((ticket) => ticket.customerId) } }).select('customerName companyName').setOptions(CROSS_BRANCH).lean(),
        Product.find({ _id: { $in: idsOf((ticket) => ticket.productId) } }).select('mgr1').setOptions(CROSS_BRANCH).lean()
    ]);
    const mgr1Ids = [...new Set(products.map((product) => idOf(product.mgr1)).filter(Boolean))];
    const mgr1 = mgr1Ids.length
        ? await MGR.find({ _id: { $in: mgr1Ids } }).select('code description').setOptions(CROSS_BRANCH).lean()
        : [];
    const byId = (docs, label) => new Map(docs.map((doc) => [String(doc._id), label(doc)]));
    return {
        priorities: byId(priorities, (doc) => doc),
        branches: byId(branches, (doc) => doc.name),
        engineers: byId(engineers, (doc) => doc.name),
        categories: byId(categories, (doc) => doc.name),
        customers: byId(customers, (doc) => doc.customerName || doc.companyName),
        productMgr1: new Map(products.filter((product) => product.mgr1).map((product) => [String(product._id), idOf(product.mgr1)])),
        mgr1: byId(mgr1, (doc) => doc.description || doc.code)
    };
};

/**
 * Engineers' own logins, matched as My Tickets matches them (ticketController): the engineer record
 * of the login's employee profile, else the one with the login's email. Given `userIds` (who raised
 * tickets) or `engineerIds` (the engineers picked); answers login id -> { id, name } of its engineer.
 */
const engineerLogins = async (companyId, { userIds = [], engineerIds = [] }) => {
    const emailOf = (doc) => textOf(doc.email).toLowerCase();
    const withCase = (emails) => [...new Set(emails.flatMap((email) => [email, email.toLowerCase()]))];
    let users = [];
    let engineers = [];
    if (userIds.length) {
        users = await User.find({ _id: { $in: userIds }, companyId }).select('email employeeProfileId').lean();
        const emails = users.map((user) => textOf(user.email)).filter(Boolean);
        const profiles = users.map((user) => user.employeeProfileId).filter(Boolean);
        if (!emails.length && !profiles.length) return new Map();
        engineers = await Engineer.find({ companyId, $or: [{ email: { $in: withCase(emails) } }, { employeeId: { $in: profiles } }] })
            .select('name email employeeId').setOptions(CROSS_BRANCH).lean();
    } else if (engineerIds.length) {
        engineers = await Engineer.find({ companyId, _id: { $in: engineerIds } }).select('name email employeeId').setOptions(CROSS_BRANCH).lean();
        const emails = engineers.map((engineer) => textOf(engineer.email)).filter(Boolean);
        const profiles = engineers.map((engineer) => engineer.employeeId).filter(Boolean);
        if (!emails.length && !profiles.length) return new Map();
        users = await User.find({ companyId, $or: [{ email: { $in: withCase(emails) } }, { employeeProfileId: { $in: profiles } }] })
            .select('email employeeProfileId').lean();
    }
    const logins = new Map();
    users.forEach((user) => {
        const engineer = (user.employeeProfileId && engineers.find((doc) => idOf(doc.employeeId) === idOf(user.employeeProfileId)))
            || (emailOf(user) && engineers.find((doc) => emailOf(doc) === emailOf(user)));
        if (engineer) logins.set(idOf(user._id), { id: idOf(engineer._id), name: engineer.name });
    });
    return logins;
};

/** Per engineer, how many of `tickets` their own login raised: engineer id -> { name, count }. */
const countRaised = (tickets, logins) => {
    const raised = new Map();
    tickets.forEach((ticket) => {
        const engineer = logins.get(idOf(ticket.createdBy));
        if (!engineer) return;
        const row = raised.get(engineer.id) || { name: engineer.name, count: 0 };
        row.count += 1;
        raised.set(engineer.id, row);
    });
    return raised;
};

exports.getInsights = async (req, res) => {
    try {
        const filters = parseFilters(req.query);
        const now = new Date();
        const { createdAt: _createdAt, ...scope } = await dashboardTicketScope(req);
        const otherFilters = await filterConditions(filters);
        const base = withConditions(scope, ...otherFilters, engineerCondition(filters));

        const start = filters.from ? istStart(filters.from) : null;
        const end = filters.to ? istStart(addDays(filters.to, 1)) : null;
        // The period just before, as long as this one, for the cards' comparison.
        const previousStart = start && end ? new Date(start.getTime() - (end - start)) : null;

        const doneQuery = (from, to) => Ticket.find(withConditions(base, { status: { $in: [...DONE] } }, doneBetween(from, to)))
            .select(DONE_FIELDS).lean();
        const [tickets, closedInRange, previousTickets, previousClosed] = await Promise.all([
            Ticket.find(withConditions(base, createdBetween(start, end))).select(TICKET_FIELDS).lean(),
            doneQuery(start, end),
            previousStart ? Ticket.find(withConditions(base, createdBetween(previousStart, start))).select(TICKET_FIELDS).lean() : null,
            previousStart ? doneQuery(previousStart, start) : null
        ]);

        const keep = passesSla(filters.sla, now);
        const inView = tickets.filter(keep);

        // Created: the tickets in view that an engineer's own login raised. With engineers picked,
        // the tickets in view are the ones assigned to them, so what they raised is looked up apart.
        const picked = filters.engineers.ids;
        let raisedTickets = inView;
        let logins;
        if (picked.length) {
            logins = await engineerLogins(req.user.companyId, { engineerIds: picked });
            raisedTickets = logins.size
                ? (await Ticket.find(withConditions(scope, ...otherFilters, createdBetween(start, end), {
                    createdBy: { $in: [...logins.keys()].map((id) => new mongoose.Types.ObjectId(id)) }
                })).select(TICKET_FIELDS).lean()).filter(keep)
                : [];
        } else {
            const creators = [...new Set(inView.map((ticket) => idOf(ticket.createdBy)).filter(Boolean))];
            logins = creators.length ? await engineerLogins(req.user.companyId, { userIds: creators }) : new Map();
        }

        res.json(buildInsights({
            tickets: inView,
            closedInRange: closedInRange.filter(keep),
            previous: previousTickets ? { tickets: previousTickets.filter(keep), closedInRange: previousClosed.filter(keep) } : null,
            names: await loadNames(inView),
            now,
            from: filters.from,
            to: filters.to,
            raised: countRaised(raisedTickets, logins)
        }));
    } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.message });
        console.error('CSM Insights error:', error);
        return res.status(500).json({ message: 'Error loading CSM Insights' });
    }
};

/** What the filters offer: the user's branches and MGR 1 values, the masters, and the sources used. */
exports.getInsightFilters = async (req, res) => {
    try {
        const { createdAt: _createdAt, ...scope } = await dashboardTicketScope(req);
        const allowedMgr1 = await allowedMgr1Ids(await getMgrAccess(req));
        // Engineers: only those with tickets in view (the company has an engineer record per employee).
        const engineerIds = (await Ticket.distinct('assignedEngineerId', scope)).filter(Boolean);
        const [branches, priorities, categories, engineers, complaintTypes, sources, usedComplaintTypes, mgr1] = await Promise.all([
            listSelectableBranches(req.user, req.user.companyId),
            Priority.find({}).select('name color resolutionSlaHours').setOptions(CROSS_BRANCH).lean(),
            TicketCategory.find({}).select('name').sort({ name: 1 }).setOptions(CROSS_BRANCH).lean(),
            Engineer.find({ _id: { $in: engineerIds } }).select('name status').sort({ name: 1 }).setOptions(CROSS_BRANCH).lean(),
            ComplaintType.find({}).select('name').sort({ name: 1 }).setOptions(CROSS_BRANCH).lean(),
            Ticket.distinct('source', scope),
            Ticket.distinct('complaintType', scope),
            MGR.find({
                mgrType: 'MGR1',
                companyId: req.user.companyId,
                ...(allowedMgr1 ? { _id: { $in: allowedMgr1 } } : {})
            }).select('code description').sort({ code: 1 }).lean()
        ]);
        const names = (values) => [...new Set(values.map(textOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        res.json({
            statuses: STATUSES,
            branches: branches.map(({ _id, name }) => ({ id: _id, name })),
            priorities: priorities
                .sort((a, b) => (a.resolutionSlaHours ?? Infinity) - (b.resolutionSlaHours ?? Infinity))
                .map(({ _id, name, color }) => ({ id: _id, name, color })),
            categories: categories.map(({ _id, name }) => ({ id: _id, name })),
            engineers: engineers.map(({ _id, name, status }) => ({ id: _id, name, inactive: Boolean(status && status !== 'Active') })),
            complaintTypes: names([...complaintTypes.map((type) => type.name), ...usedComplaintTypes]),
            sources: names(sources),
            mgr1: mgr1.map(({ _id, code, description }) => ({ id: _id, name: description || code, code }))
        });
    } catch (error) {
        console.error('CSM Insights filters error:', error);
        res.status(500).json({ message: 'Error loading the filters' });
    }
};

// For tests.
exports._internal = { parseFilters, buildInsights, slaState, granularityFor, istDay, NONE };
