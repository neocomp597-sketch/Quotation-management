// Customer Analytics, Customer 360, Revenue Analytics and AI Pricing Insights show figures of the
// company's own records, or none at all: they used to fill gaps with examples (retention 92.4%,
// invented customers and past deals). Run: npm test (node --test)
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const figures = require('../utils/customerFigures');
const analytics = require('../controllers/customerAnalyticsController');
const pricing = require('../controllers/pricingAnalyticsController');

const oid = () => new mongoose.Types.ObjectId();
const admin = { id: String(oid()), companyId: oid(), role: 'admin' };
let records = {};
const db = install((query) => {
    if (query.op === 'countDocuments') return 0;
    return records[`${query.model.modelName}.${query.op}`] || [];
});
after(() => db.restore());
beforeEach(() => { db.reset(); records = {}; });

const call = async (handler, { user = admin, query = {} } = {}) => {
    const res = makeRes();
    await handler({ user, query, headers: {} }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return res.body;
};
const month = (text) => figures.monthIndex(`${text}-15`);

test('a company without records gets empty figures, never examples', async () => {
    const dashboard = await call(analytics.getCustomerAnalyticsDashboard, { user: { ...admin, id: 'empty', companyId: oid() } });
    ['averageInvoiceValue', 'customerRetentionRate', 'csat', 'nps'].forEach((field) => assert.equal(dashboard[field], null, field));
    ['totalCustomers', 'activeCustomers', 'dormantCustomers', 'lostCustomers', 'totalRevenue', 'outstandingReceivables']
        .forEach((field) => assert.equal(dashboard[field], 0, field));
    assert.deepEqual([dashboard.newToday.customers, dashboard.needAttention.customers, dashboard.followUps.enquiries], [[], [], []]);

    assert.deepEqual(await call(analytics.getCustomerAnalyticsTopCustomers), []);
    assert.ok((await call(analytics.getCustomerAnalyticsChurn)).every((row) => row.rate === null && row.churn === null));
    assert.ok((await call(analytics.getCustomerAnalyticsCLV)).every((row) => row.count === 0));
    const growth = await call(analytics.getCustomerAnalyticsGrowth);
    assert.ok(growth.months.every((row) => row.newCustomers === 0) && growth.quarters.every((row) => row.rate === null));
    const satisfaction = await call(analytics.getCustomerAnalyticsSatisfaction);
    assert.equal(satisfaction.averageResolutionHours, null);
    assert.equal(satisfaction.firstCallResolutionRate, null);
    assert.ok(satisfaction.months.every((row) => row.csat === null));

    const revenue = await call(pricing.getRevenueAnalytics);
    assert.equal(revenue.revenue.total, 0);
    assert.deepEqual([revenue.discount.percent, revenue.margin.percent, revenue.approval.percent], [null, null, null]);
    const insights = await call(pricing.getPricingInsights);
    assert.equal(insights.winRate, null);
    assert.deepEqual([insights.states, insights.history], [[], []]);
});

test('a search in the directory stays within the customers the user may see, and leaves out employees', async () => {
    const territory = oid();
    records['Territory.find'] = [{ _id: territory }];
    await call(analytics.getCustomerAnalyticsTable, {
        user: { ...admin, role: 'sales', permissions: ['master_customers'] }, query: { search: 'shah (' }
    });
    const filter = db.queries('Customer', 'find')[0].getFilter();
    assert.equal(filter.employeeProfileId, null);
    assert.equal(filter.$and.length, 2);
    assert.deepEqual(filter.$and[0].$or[0], { territory: { $in: [territory] } });
    assert.ok(filter.$and[0].$or.some((condition) => condition.createdBy instanceof mongoose.Types.ObjectId));
    assert.deepEqual(
        filter.$and[1].$or.map((condition) => Object.keys(condition)[0]),
        ['externalCode', 'customerName', 'companyName', 'gstin', 'pan']
    );
});

test('filters are taken as plain values', async () => {
    const filter = await figures.customerFilter({ user: admin, query: { status: { $ne: 'x' }, territory: 'not-an-id', segment: 'Retail' } });
    assert.deepEqual(filter, { employeeProfileId: null, status: '[object Object]', segment: 'Retail' });
});

test('retention: who bought in the year before and again in the last 12 months', () => {
    const purchases = [
        { customerId: 'a', month: month('2025-03') }, { customerId: 'a', month: month('2026-05') },
        { customerId: 'b', month: month('2025-06') },
        { customerId: 'c', month: month('2026-06') }
    ];
    const [june, december] = figures.retentionByMonth(purchases, [month('2026-06'), month('2027-12')]);
    assert.deepEqual(june, { month: 'Jun 26', rate: 50, churn: 50 });
    // 2027: a and c bought in 2026 and neither came back
    assert.deepEqual(december, { month: 'Dec 27', rate: 0, churn: 100 });
    assert.equal(figures.retentionByMonth([{ customerId: 'a', month: month('2026-05') }], [month('2026-06')])[0].rate, null);
});

test('ratings: CSAT is the average of the stars, NPS is promoters less detractors', () => {
    assert.deepEqual(figures.ratingFigures([5, 5, 4, 2]), { csat: 80, nps: 25, ratings: 4 });
    assert.deepEqual(figures.ratingFigures([]), { csat: null, nps: null, ratings: 0 });
});

test('months are Indian months', () => {
    assert.equal(figures.monthLabel(figures.monthIndex('2026-11-30T19:00:00Z')), 'Dec 26');
    assert.equal(figures.monthStart(figures.monthIndex('2026-12-05')).toISOString(), '2026-11-30T18:30:00.000Z');
    assert.deepEqual(figures.lastMonths(3, new Date('2027-01-10')).map(figures.monthLabel), ['Nov 26', 'Dec 26', 'Jan 27']);
});

test('the health score uses only the parts that have records', () => {
    const none = { clv: 0, orderCount: 0, openTickets: 0, totalTickets: 0, avgCsat: 0, activeContracts: 0, expiredContracts: 0, recentActivities: 0 };
    assert.deepEqual(
        (({ score, status }) => ({ score, status }))(figures.calculateHealthScore({}, none)), { score: null, status: 'No data' }
    );
    assert.equal(figures.calculateHealthScore({}, { ...none, totalTickets: 4, openTickets: 3 }).status, 'At Risk');
    assert.equal(figures.calculateHealthScore({}, { ...none, avgCsat: 5, totalTickets: 1 }).score, 100);
    const buyer = figures.calculateHealthScore({ outstanding: 60 }, { ...none, clv: 100, orderCount: 1 });
    assert.equal(buyer.parts.find((part) => part.key === 'pay').score, 30);
    assert.equal(buyer.parts.find((part) => part.key === 'satisfaction').score, null);
});

test('margin: from the items whose product has a cost price, after the discount on the whole quotation', () => {
    const known = oid();
    const quotation = {
        grandTotal: 1062, // 10% off the 1,180 of both lines
        items: [
            { productId: known, quantity: 1, taxableAmount: 500, lineTotal: 590 },
            { productId: oid(), quantity: 1, taxableAmount: 500, lineTotal: 590 }
        ]
    };
    assert.deepEqual(pricing.quotedMargin([quotation], new Map([[String(known), 360]])), { percent: 20, items: 2, itemsWithCost: 1 });
    assert.equal(pricing.quotedMargin([quotation], new Map()).percent, null);
});

test('pricing insights: the win rate of the closest group with enough closed quotations', () => {
    const [product, customer, other] = [oid(), oid(), oid()];
    const quote = (customerId, status, discountPercent) => ({
        _id: oid(), quotationNo: 'Q', customerId, customerName: 'Asha Traders', status, quotationDate: new Date('2026-10-01'),
        subtotal: 1000 - discountPercent * 10, totalDiscount: discountPercent * 10,
        items: [{ productId: product, quantity: 1, rate: 1000, discountPercent, discountAmount: discountPercent * 10, taxableAmount: 1000 - discountPercent * 10 }]
    });
    const quotations = [
        quote(customer, 'ordered', 10), quote(customer, 'rejected', 0),
        quote(other, 'ordered', 20), quote(other, 'rejected', 10), quote(other, 'rejected', 10)
    ];
    const stateOf = new Map([[String(customer), 'Gujarat'], [String(other), 'Maharashtra']]);
    const result = pricing.pricingInsights(quotations, stateOf, { productId: String(product), customerId: String(customer), state: 'Gujarat' });
    assert.deepEqual(result.winRate, { basis: 'product', closed: 5, won: 2, rate: 40 });
    assert.deepEqual(result.averageDiscount, { customer: 5, product: 10, state: 5, all: 10 });
    assert.deepEqual(result.states.map((row) => [row.state, row.closed, row.won, row.averageDiscount]), [['Maharashtra', 3, 1, 13.3], ['Gujarat', 2, 1, 5]]);
    assert.equal(result.history.length, 5);
    assert.equal(pricing.pricingInsights(quotations.slice(0, 4), stateOf, { productId: String(product) }).winRate, null);
});

test('one name for a state, whatever the customer record holds', () => {
    const nameOf = pricing.stateNamer([{ state: 'Gujarat', shortCode: 'GJ' }]);
    assert.deepEqual(['GJ', ' gujarat ', 'Gujarat', 'Elsewhere', null].map(nameOf), ['Gujarat', 'Gujarat', 'Gujarat', 'Elsewhere', '']);
});
