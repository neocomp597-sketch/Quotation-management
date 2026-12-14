// Revenue Analytics and AI Pricing Insights: figures of the company's own invoices and quotations.
// A figure with nothing behind it is null and the screen says so; it is never estimated.
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const Quotation = require('../models/Quotation');
const StateMaster = require('../models/StateMaster');
const Voucher = require('../models/Voucher');
const { getScopedBranches } = require('../middlewares/tenantContext');
const { DEFAULT_INDIAN_STATES } = require('./stateMasterController');
const { territoryLimit } = require('../utils/territoryScope');
const { lastMonths, monthIndex, monthLabel, monthStart, percentOf, round1 } = require('../utils/customerFigures');

const MONTHS_SHOWN = 12;
// Fewer closed quotations than this say nothing about the chance of winning the next one
const MIN_CLOSED = 5;
const PAST_QUOTATIONS_SHOWN = 8;

const sum = (rows, value) => rows.reduce((total, row) => total + (value(row) || 0), 0);

const sendError = (res, name, err) => {
    console.error(`[Pricing Analytics] ${name} error:`, err);
    res.status(500).json({ message: err.message });
};

// ── Revenue Analytics ───────────────────────────────────────────────────────

/**
 * The margin of these quotations, from the products whose cost price is known. A discount given on
 * the whole quotation is spread over its items. `costOf` is product id -> cost price.
 */
const quotedMargin = (quotations, costOf) => {
    let net = 0;
    let profit = 0;
    let items = 0;
    let itemsWithCost = 0;
    quotations.forEach((quotation) => {
        const beforeExtraDiscount = sum(quotation.items, (item) => item.lineTotal);
        const factor = beforeExtraDiscount > 0 ? quotation.grandTotal / beforeExtraDiscount : 1;
        quotation.items.forEach((item) => {
            items += 1;
            const cost = costOf.get(String(item.productId));
            if (!cost) return;
            itemsWithCost += 1;
            const itemNet = (item.taxableAmount || 0) * factor;
            net += itemNet;
            profit += itemNet - cost * item.quantity;
        });
    });
    return { percent: net > 0 ? round1((profit / net) * 100) : null, items, itemsWithCost };
};

// GET /api/sales/revenue-analytics: the last 12 months, this month included
const getRevenueAnalytics = async (req, res) => {
    try {
        const months = lastMonths(MONTHS_SHOWN);
        const from = monthStart(months[0]);
        const limit = await territoryLimit(req, 'sales_revenue_analytics');

        // An invoice carries no branch or territory of its own: it belongs to its customer's
        const invoiceFilter = { voucherType: 'Invoice', date: { $gte: from } };
        if (limit || getScopedBranches()) {
            const customers = await Customer.find(limit ? { $or: limit } : {}).select('_id').lean();
            invoiceFilter.customerId = { $in: customers.map((customer) => customer._id) };
        }
        const [invoices, quotations] = await Promise.all([
            Voucher.find(invoiceFilter).select('date grandTotal').lean(),
            Quotation.find({ ...(limit ? { $or: limit } : {}), status: { $ne: 'draft' }, quotationDate: { $gte: from } })
                .select('quotationDate status subtotal totalDiscount grandTotal items.productId items.quantity items.taxableAmount items.discountAmount items.lineTotal')
                .lean()
        ]);

        const productIds = [...new Set(quotations.flatMap((quotation) => quotation.items.map((item) => String(item.productId || ''))))].filter(Boolean);
        const products = await Product.find({ _id: { $in: productIds }, 'pricing.baseCost': { $gt: 0 } }).select('pricing.baseCost').lean();
        const costOf = new Map(products.map((product) => [String(product._id), product.pricing.baseCost]));

        const ordered = quotations.filter((quotation) => quotation.status === 'ordered');
        const pending = quotations.filter((quotation) => quotation.status === 'pending_approval');
        const inMonth = (rows, field, month) => rows.filter((row) => monthIndex(row[field]) === month);
        const byMonth = months.map((month) => ({
            month: monthLabel(month),
            revenue: Math.round(sum(inMonth(invoices, 'date', month), (invoice) => invoice.grandTotal)),
            offered: Math.round(sum(inMonth(quotations, 'quotationDate', month), (quotation) => quotation.totalDiscount)),
            given: Math.round(sum(inMonth(ordered, 'quotationDate', month), (quotation) => quotation.totalDiscount))
        }));
        const given = sum(ordered, (quotation) => quotation.totalDiscount);

        res.json({
            months: byMonth,
            revenue: {
                total: Math.round(sum(invoices, (invoice) => invoice.grandTotal)),
                invoices: invoices.length,
                thisMonth: byMonth[byMonth.length - 1].revenue,
                lastMonth: byMonth[byMonth.length - 2].revenue
            },
            discount: {
                given: Math.round(given),
                orders: ordered.length,
                percent: percentOf(given, sum(ordered, listValue))
            },
            margin: quotedMargin(quotations, costOf),
            approval: { pending: pending.length, quotations: quotations.length, percent: percentOf(pending.length, quotations.length) }
        });
    } catch (err) {
        sendError(res, 'getRevenueAnalytics', err);
    }
};

/** A quotation's value before any discount and GST. */
const listValue = (quotation) => (quotation.subtotal || 0) + sum(quotation.items, (item) => item.discountAmount);

// ── AI Pricing Insights ─────────────────────────────────────────────────────

/** Customers hold "GJ", "gujarat" and "Gujarat": one name for all of them. */
const stateNamer = (states) => {
    const names = new Map();
    states.forEach(({ state, shortCode }) => {
        if (!state) return;
        names.set(state.trim().toLowerCase(), state.trim());
        if (shortCode) names.set(shortCode.trim().toLowerCase(), state.trim());
    });
    return (value) => {
        const text = String(value || '').trim();
        return names.get(text.toLowerCase()) || text;
    };
};

const resultOf = (rows) => {
    const won = rows.filter((row) => row.won).length;
    return { closed: rows.length, won, rate: percentOf(won, rows.length) };
};
const averageDiscount = (rows) => {
    const known = rows.filter((row) => row.discount !== null);
    return known.length ? round1(sum(known, (row) => row.discount) / known.length) : null;
};

/**
 * What the closed quotations say about a new one. `quotations` are won ("ordered") or not won
 * ("rejected", by a person or because they expired); `stateOf` is customer id -> state name.
 */
const pricingInsights = (quotations, stateOf, { productId, customerId, state }) => {
    const rows = quotations.map((quotation) => ({
        quotation,
        won: quotation.status === 'ordered',
        customerId: String(quotation.customerId || ''),
        state: stateOf.get(String(quotation.customerId || '')) || '',
        discount: percentOf(quotation.totalDiscount || 0, listValue(quotation))
    }));
    const withProduct = productId
        ? rows.flatMap((row) => row.quotation.items
            .filter((item) => String(item.productId) === String(productId))
            .map((item) => ({ ...row, item, discount: item.discountPercent || 0 })))
        : [];
    // A product can be on two lines of one quotation; it is still one quotation won or not
    const productQuotations = [...new Map(withProduct.map((row) => [String(row.quotation._id), row])).values()];
    const ofCustomer = customerId ? rows.filter((row) => row.customerId === String(customerId)) : [];
    const inState = state ? rows.filter((row) => row.state === state) : [];

    // The closest group of past quotations that is large enough to say something
    const groups = [['customer', ofCustomer], ['product', productQuotations], ['state', inState], ['all', rows]];
    const basis = groups.find(([, group]) => group.length >= MIN_CLOSED);

    const states = [...new Set(rows.map((row) => row.state).filter(Boolean))].map((name) => {
        const own = rows.filter((row) => row.state === name);
        return { state: name, averageDiscount: averageDiscount(own), ...resultOf(own) };
    }).sort((a, b) => b.closed - a.closed);

    return {
        closedQuotations: rows.length,
        minimumClosed: MIN_CLOSED,
        winRate: basis ? { basis: basis[0], ...resultOf(basis[1]) } : null,
        averageDiscount: {
            customer: averageDiscount(ofCustomer),
            product: averageDiscount(withProduct),
            state: averageDiscount(inState),
            all: averageDiscount(rows)
        },
        states,
        history: withProduct
            .sort((a, b) => new Date(b.quotation.quotationDate) - new Date(a.quotation.quotationDate))
            .slice(0, PAST_QUOTATIONS_SHOWN)
            .map(({ quotation, item, won, discount }) => ({
                quotationNo: quotation.quotationNo,
                customer: quotation.customerName || '',
                quantity: item.quantity,
                rate: item.rate,
                value: item.taxableAmount,
                discount,
                won,
                date: quotation.quotationDate
            }))
    };
};

// GET /api/sales/pricing-insights?productId=&customerId=&state=
const getPricingInsights = async (req, res) => {
    try {
        const limit = await territoryLimit(req, 'sales_ai_pricing');
        const [quotations, masterStates] = await Promise.all([
            Quotation.find({ ...(limit ? { $or: limit } : {}), status: { $in: ['ordered', 'rejected'] } })
                .select('quotationNo customerId customerName quotationDate status subtotal totalDiscount items.productId items.quantity items.rate items.discountPercent items.discountAmount items.taxableAmount')
                .lean(),
            StateMaster.find().select('state shortCode').lean()
        ]);
        const stateName = stateNamer([...DEFAULT_INDIAN_STATES, ...masterStates]);
        const customers = await Customer.find({ _id: { $in: quotations.map((quotation) => quotation.customerId).filter(Boolean) } })
            .select('billingAddress.state').lean();
        const stateOf = new Map(customers.map((customer) => [String(customer._id), stateName(customer.billingAddress?.state)]));
        const state = stateName(req.query.state);

        res.json({
            state,
            ...pricingInsights(quotations, stateOf, {
                productId: String(req.query.productId || ''),
                customerId: String(req.query.customerId || ''),
                state
            })
        });
    } catch (err) {
        sendError(res, 'getPricingInsights', err);
    }
};

module.exports = { getPricingInsights, getRevenueAnalytics, pricingInsights, quotedMargin, stateNamer };
