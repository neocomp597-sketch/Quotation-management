// The figures of Customer Analytics and Customer 360, worked out from the company's own records.
// A figure with nothing behind it is null and the screens say so; it is never estimated.
const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const Voucher = require('../models/Voucher');
const SalesOrder = require('../models/SalesOrder');
const Ticket = require('../models/Ticket');
const Meeting = require('../models/Meeting');
const Deal = require('../models/Deal');
const DealActivity = require('../models/DealActivity');
const Contract = require('../models/Contract');
const { territoryLimit } = require('./territoryScope');

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60000;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const round1 = (value) => Math.round(value * 10) / 10;
const percentOf = (part, whole) => (whole > 0 ? round1((part / whole) * 100) : null);
const daysAgo = (days, now = new Date()) => new Date(now.getTime() - days * DAY_MS);

// ── Months, in India time ───────────────────────────────────────────────────

/** The month of a date as one number (year * 12 + month), so months can be subtracted. */
const monthIndex = (date) => {
    const ist = new Date(new Date(date).getTime() + IST_OFFSET_MS);
    return ist.getUTCFullYear() * 12 + ist.getUTCMonth();
};
const monthLabel = (index) => `${MONTH_NAMES[index % 12]} ${String(Math.floor(index / 12) % 100).padStart(2, '0')}`;
const monthStart = (index) => new Date(Date.UTC(Math.floor(index / 12), index % 12, 1) - IST_OFFSET_MS);
const todayStart = (now = new Date()) => {
    const ist = new Date(now.getTime() + IST_OFFSET_MS);
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
};
/** The last `count` months, oldest first, this month included. */
const lastMonths = (count, now = new Date()) => {
    const current = monthIndex(now);
    return Array.from({ length: count }, (_, i) => current - count + 1 + i);
};

// ── Which customers ─────────────────────────────────────────────────────────

/** What the user's territories limit them to, as a query condition. */
const customerLimit = async (req) => {
    const limit = await territoryLimit(req, 'master_customers', { includeUnassigned: true, ownFields: ['createdBy', 'owner'] });
    return limit ? { $or: limit } : {};
};

/**
 * The customers Customer Analytics counts: those the user may see that match the screen's filters.
 * Employees' own customer records are left out, as in the Customer Master.
 */
const customerFilter = async (req) => {
    const filter = { employeeProfileId: null };
    const query = req.query || {};
    ['status', 'segment', 'industry'].forEach((field) => {
        if (query[field]) filter[field] = String(query[field]);
    });
    ['territory', 'owner'].forEach((field) => {
        const id = String(query[field] || '');
        // Cast here: the same filter is used in aggregations, which do not cast
        if (/^[a-f0-9]{24}$/i.test(id)) filter[field] = new mongoose.Types.ObjectId(id);
    });
    const limit = await customerLimit(req);
    if (limit.$or) {
        filter.$and = [{
            $or: limit.$or.map((condition) => Object.fromEntries(Object.entries(condition).map(([field, value]) => (
                [field, typeof value === 'string' && mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(value) : value]
            ))))
        }];
    }
    return filter;
};

const customerIdsOf = async (filter) => (await Customer.find(filter).select('_id').lean()).map((customer) => customer._id);

// ── Numbers of each customer ────────────────────────────────────────────────

const EMPTY_STATS = {
    clv: 0,
    invoiceCount: 0,
    avgInvoiceValue: 0,
    lastPurchaseDate: null,
    orderCount: 0,
    openTickets: 0,
    totalTickets: 0,
    avgCsat: 0,
    activeContracts: 0,
    expiredContracts: 0,
    recentActivities: 0
};

const countIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });

/** The numbers of each of these customers: customer id -> stats. */
const getCustomerStats = async (customerIds, now = new Date()) => {
    const ids = customerIds.map((id) => new mongoose.Types.ObjectId(String(id)));
    const recently = daysAgo(30, now);
    const ofCustomers = { $match: { customerId: { $in: ids } } };

    const [invoices, orders, tickets, contracts, meetings, deals] = await Promise.all([
        Voucher.aggregate([
            { $match: { customerId: { $in: ids }, voucherType: 'Invoice' } },
            { $group: { _id: '$customerId', count: { $sum: 1 }, total: { $sum: '$grandTotal' }, last: { $max: '$date' } } }
        ]),
        SalesOrder.aggregate([ofCustomers, { $group: { _id: '$customerId', count: { $sum: 1 } } }]),
        Ticket.aggregate([ofCustomers, {
            $group: {
                _id: '$customerId',
                count: { $sum: 1 },
                open: countIf({ $in: ['$status', ['Open', 'Assigned', 'In Progress', 'Escalated']] }),
                rating: { $avg: '$feedback.rating' }
            }
        }]),
        Contract.aggregate([ofCustomers, {
            $group: {
                _id: '$customerId',
                active: countIf({ $eq: ['$status', 'Active'] }),
                expired: countIf({ $eq: ['$status', 'Expired'] })
            }
        }]),
        Meeting.aggregate([
            { $match: { relatedRecordId: { $in: ids }, startDateTime: { $gte: recently } } },
            { $group: { _id: '$relatedRecordId', count: { $sum: 1 } } }
        ]),
        Deal.find({ customerId: { $in: ids } }).select('customerId').lean()
    ]);

    // An activity is logged on a deal, not on the customer
    const customerOfDeal = new Map(deals.map((deal) => [String(deal._id), deal.customerId]));
    const activities = deals.length
        ? await DealActivity.aggregate([
            { $match: { dealId: { $in: deals.map((deal) => deal._id) }, activityDate: { $gte: recently } } },
            { $group: { _id: '$dealId', count: { $sum: 1 } } }
        ])
        : [];

    const stats = new Map(ids.map((id) => [String(id), { ...EMPTY_STATS }]));
    const add = (rows, apply) => rows.forEach((row) => {
        const own = stats.get(String(row._id));
        if (own) apply(own, row);
    });
    add(invoices, (own, row) => {
        own.clv = row.total;
        own.invoiceCount = row.count;
        own.avgInvoiceValue = row.total / row.count;
        own.lastPurchaseDate = row.last;
        own.orderCount += row.count;
    });
    add(orders, (own, row) => { own.orderCount += row.count; });
    add(tickets, (own, row) => {
        own.totalTickets = row.count;
        own.openTickets = row.open;
        own.avgCsat = row.rating || 0;
    });
    add(contracts, (own, row) => {
        own.activeContracts = row.active;
        own.expiredContracts = row.expired;
    });
    add(meetings, (own, row) => { own.recentActivities += row.count; });
    add(activities.map((row) => ({ _id: customerOfDeal.get(String(row._id)), count: row.count })), (own, row) => {
        own.recentActivities += row.count;
    });
    return stats;
};

// ── Health score ────────────────────────────────────────────────────────────

const HEALTH_PARTS = [
    { key: 'freq', label: 'Purchase Frequency', weight: 0.25 },
    { key: 'pay', label: 'Payment Timeliness', weight: 0.20 },
    { key: 'balance', label: 'Outstanding Balance', weight: 0.15 },
    { key: 'support', label: 'Support Tickets', weight: 0.15 },
    { key: 'satisfaction', label: 'Customer Rating', weight: 0.10 },
    { key: 'contract', label: 'Contracts', weight: 0.10 },
    { key: 'activity', label: 'Recent Activity', weight: 0.05 }
];

/** Each part's 0-100 score, or null when the customer has no record to score it from. */
const healthParts = (customer, stats) => {
    const outstanding = customer.outstanding || 0;
    const { clv, orderCount, openTickets, totalTickets, avgCsat, activeContracts, expiredContracts, recentActivities } = stats;

    const payScore = () => {
        const ratio = outstanding / clv;
        if (ratio > 0.5) return 30;
        if (ratio > 0.2) return 60;
        return ratio > 0.05 ? 85 : 100;
    };
    const balanceScore = () => {
        if (outstanding > 100000) return 40;
        if (outstanding > 50000) return 65;
        return outstanding > 10000 ? 85 : 100;
    };
    const supportScore = () => {
        if (openTickets >= 3) return 30;
        if (openTickets === 2) return 60;
        return openTickets === 1 ? 80 : 100;
    };
    const contractScore = () => {
        if (!expiredContracts) return 100;
        return activeContracts ? 60 : 30;
    };
    const activityScore = () => {
        if (recentActivities >= 3) return 100;
        return recentActivities >= 1 ? 75 : 30;
    };
    const freqScore = () => {
        if (orderCount >= 5) return 100;
        return orderCount >= 3 ? 80 : 60;
    };

    return {
        freq: orderCount > 0 ? freqScore() : null,
        pay: clv > 0 ? payScore() : null,
        balance: clv > 0 || outstanding > 0 ? balanceScore() : null,
        support: totalTickets > 0 ? supportScore() : null,
        satisfaction: avgCsat > 0 ? (avgCsat / 5) * 100 : null,
        contract: activeContracts + expiredContracts > 0 ? contractScore() : null,
        // No meeting or call in 30 days says something about a customer who buys, not about a prospect
        activity: recentActivities > 0 || orderCount > 0 ? activityScore() : null
    };
};

/**
 * The customer's health from 0 to 100: the weighted average of the parts that have records behind
 * them. With none of them there is no score, only "No data".
 */
const calculateHealthScore = (customer, stats) => {
    const scores = healthParts(customer, stats);
    const parts = HEALTH_PARTS.map(({ key, label, weight }) => ({
        key,
        label,
        weight: Number(process.env[`HEALTH_WEIGHT_${key.toUpperCase()}`] || weight),
        score: scores[key] === null ? null : Math.round(scores[key])
    }));
    const known = parts.filter((part) => part.score !== null && part.weight > 0);
    if (!known.length) return { score: null, status: 'No data', color: 'gray', parts };

    const totalWeight = known.reduce((sum, part) => sum + part.weight, 0);
    const score = Math.round(known.reduce((sum, part) => sum + part.score * part.weight, 0) / totalWeight);
    if (score >= 90) return { score, status: 'Healthy', color: 'green', parts };
    if (score >= 70) return { score, status: 'Good', color: 'blue', parts };
    if (score >= 50) return { score, status: 'Needs Attention', color: 'yellow', parts };
    return { score, status: 'At Risk', color: 'red', parts };
};

// ── Retention and ratings ───────────────────────────────────────────────────

/**
 * For each month: of the customers invoiced in the 12 months before the last 12, the share invoiced
 * again in the last 12. `purchases` is [{ customerId, month }]. Null when nobody bought in the
 * earlier 12 months, so there is nobody who could have come back.
 */
const retentionByMonth = (purchases, months) => {
    const monthsOfCustomer = new Map();
    purchases.forEach(({ customerId, month }) => {
        const key = String(customerId);
        if (!monthsOfCustomer.has(key)) monthsOfCustomer.set(key, []);
        monthsOfCustomer.get(key).push(month);
    });
    return months.map((month) => {
        let before = 0;
        let stayed = 0;
        monthsOfCustomer.forEach((bought) => {
            if (!bought.some((m) => m > month - 24 && m <= month - 12)) return;
            before += 1;
            if (bought.some((m) => m > month - 12 && m <= month)) stayed += 1;
        });
        const rate = percentOf(stayed, before);
        return { month: monthLabel(month), rate, churn: rate === null ? null : round1(100 - rate) };
    });
};

/** CSAT (average stars as a percentage) and NPS (5 stars promote, 3 or fewer detract) of 1-5 ratings. */
const ratingFigures = (ratings) => {
    if (!ratings.length) return { csat: null, nps: null, ratings: 0 };
    const average = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length;
    const promoters = ratings.filter((rating) => rating === 5).length;
    const detractors = ratings.filter((rating) => rating <= 3).length;
    return {
        csat: Math.round((average / 5) * 100),
        nps: Math.round(((promoters - detractors) / ratings.length) * 100),
        ratings: ratings.length
    };
};

module.exports = {
    calculateHealthScore,
    customerFilter,
    customerIdsOf,
    customerLimit,
    daysAgo,
    getCustomerStats,
    lastMonths,
    monthIndex,
    monthLabel,
    monthStart,
    percentOf,
    ratingFigures,
    retentionByMonth,
    round1,
    todayStart
};
