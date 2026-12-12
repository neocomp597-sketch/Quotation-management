const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const Voucher = require('../models/Voucher');
const Ticket = require('../models/Ticket');
const Enquiry = require('../models/Enquiry');
const { getCachedJson, makeCacheKey, setCachedJson } = require('../utils/apiCache');
const {
    calculateHealthScore, customerFilter, customerIdsOf, customerLimit, daysAgo, getCustomerStats, lastMonths,
    monthIndex, monthLabel, monthStart, percentOf, ratingFigures, retentionByMonth, round1, todayStart
} = require('../utils/customerFigures');

const ENQUIRY_WON = ['PO Received', 'Finalized'];
const ENQUIRY_CLOSED = [...ENQUIRY_WON, 'Lost', 'Resolved', 'Closed', 'Cancelled'];
const WIDGET_ROWS = 5;

const sendError = (res, name, err) => {
    console.error(`[Customer Analytics] ${name} error:`, err);
    res.status(500).json({ message: err.message });
};

/** The invoice dates of these customers as [{ customerId, month }]. */
const purchasesOf = async (customerIds) => (
    await Voucher.find({ voucherType: 'Invoice', customerId: { $in: customerIds } }).select('customerId date').lean()
).map((invoice) => ({ customerId: invoice.customerId, month: monthIndex(invoice.date) }));

const nameOf = (customer) => customer.companyName || customer.customerName;

// GET /api/customers/analytics/dashboard
exports.getCustomerAnalyticsDashboard = async (req, res) => {
    try {
        // The key holds the company, branch, user and filters
        const cacheKey = makeCacheKey('customer-analytics', req);
        const cached = await getCachedJson(cacheKey);
        if (cached.hit) return res.json(cached.value);

        const now = new Date();
        const filter = await customerFilter(req);
        const customers = await Customer.find(filter).select('companyName customerName outstanding status').lean();
        const ids = customers.map((customer) => customer._id);

        const followUpFilter = { customerId: { $in: ids }, status: { $nin: ENQUIRY_CLOSED }, followUpDate: { $ne: null } };
        const addedToday = { ...filter, createdAt: { $gte: todayStart(now) } };
        const [stats, purchases, rated, newToday, newTodayCount, followUps, followUpCount] = await Promise.all([
            getCustomerStats(ids, now),
            purchasesOf(ids),
            Ticket.find({ customerId: { $in: ids }, 'feedback.rating': { $gt: 0 } }).select('feedback.rating').lean(),
            Customer.find(addedToday).select('companyName customerName billingAddress.state segment createdAt')
                .sort({ createdAt: -1 }).limit(WIDGET_ROWS).lean(),
            Customer.countDocuments(addedToday),
            Enquiry.find(followUpFilter).select('enquiryNo customerId companyName followUpDate')
                .sort({ followUpDate: 1 }).limit(WIDGET_ROWS).lean(),
            Enquiry.countDocuments(followUpFilter)
        ]);

        // How long ago each customer who ever bought was last invoiced
        const lastBought = { within90Days: 0, days90To180: 0, days180To365: 0, over365Days: 0 };
        let totalRevenue = 0;
        let totalInvoices = 0;
        const needAttention = [];
        customers.forEach((customer) => {
            const own = stats.get(String(customer._id));
            totalRevenue += own.clv;
            totalInvoices += own.invoiceCount;
            if (own.lastPurchaseDate) {
                if (own.lastPurchaseDate >= daysAgo(90, now)) lastBought.within90Days += 1;
                else if (own.lastPurchaseDate >= daysAgo(180, now)) lastBought.days90To180 += 1;
                else if (own.lastPurchaseDate >= daysAgo(365, now)) lastBought.days180To365 += 1;
                else lastBought.over365Days += 1;
            }
            const health = calculateHealthScore(customer, own);
            if (['At Risk', 'Needs Attention'].includes(health.status)) {
                needAttention.push({ _id: customer._id, name: nameOf(customer), score: health.score, status: health.status });
            }
        });
        const [retention] = retentionByMonth(purchases, [monthIndex(now)]);

        const figures = {
            totalCustomers: customers.length,
            activeCustomers: lastBought.within90Days,
            dormantCustomers: lastBought.days180To365 + lastBought.over365Days,
            lostCustomers: customers.filter((customer) => customer.status === 'Lost').length,
            totalRevenue,
            totalInvoices,
            averageInvoiceValue: totalInvoices ? Math.round(totalRevenue / totalInvoices) : null,
            outstandingReceivables: customers.reduce((sum, customer) => sum + (customer.outstanding || 0), 0),
            customerRetentionRate: retention.rate,
            lastBought,
            ...ratingFigures(rated.map((ticket) => ticket.feedback.rating)),
            newToday: {
                count: newTodayCount,
                customers: newToday.map((customer) => ({
                    _id: customer._id,
                    name: nameOf(customer),
                    state: customer.billingAddress?.state || '',
                    segment: customer.segment || '',
                    createdAt: customer.createdAt
                }))
            },
            needAttention: {
                count: needAttention.length,
                customers: needAttention.sort((a, b) => a.score - b.score).slice(0, WIDGET_ROWS)
            },
            followUps: {
                count: followUpCount,
                enquiries: followUps.map((enquiry) => ({
                    _id: enquiry._id,
                    enquiryNo: enquiry.enquiryNo,
                    name: enquiry.companyName || nameOf(customers.find((customer) => String(customer._id) === String(enquiry.customerId)) || {}),
                    followUpDate: enquiry.followUpDate,
                    overdue: enquiry.followUpDate < todayStart(now)
                }))
            }
        };

        await setCachedJson(cached.redis, cacheKey, figures, 60);
        res.json(figures);
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsDashboard', err);
    }
};

// GET /api/customers/analytics/segmentation
exports.getCustomerAnalyticsSegmentation = async (req, res) => {
    try {
        const filter = await customerFilter(req);
        const countBy = async (field, unset) => (await Customer.aggregate([
            { $match: filter },
            { $group: { _id: { $ifNull: [`$${field}`, unset] }, count: { $sum: 1 } } },
            { $sort: { count: -1 } }
        ])).map((row) => ({ name: row._id || unset, count: row.count }));

        const [byIndustry, bySegment, byStatus] = await Promise.all([
            countBy('industry', 'Not set'),
            countBy('segment', 'Not set'),
            countBy('status', 'Not set')
        ]);
        res.json({ byIndustry, bySegment, byStatus });
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsSegmentation', err);
    }
};

// GET /api/customers/analytics/top-customers: the 10 customers with the highest invoiced amount
exports.getCustomerAnalyticsTopCustomers = async (req, res) => {
    try {
        const ids = await customerIdsOf(await customerFilter(req));
        const top = await Voucher.aggregate([
            { $match: { voucherType: 'Invoice', customerId: { $in: ids } } },
            { $group: { _id: '$customerId', revenue: { $sum: '$grandTotal' }, invoiceCount: { $sum: 1 } } },
            { $sort: { revenue: -1 } },
            { $limit: 10 }
        ]);
        const customers = await Customer.find({ _id: { $in: top.map((row) => row._id) } }).select('companyName customerName outstanding').lean();
        const byId = new Map(customers.map((customer) => [String(customer._id), customer]));
        res.json(top.filter((row) => byId.has(String(row._id))).map((row) => {
            const customer = byId.get(String(row._id));
            return { ...row, name: nameOf(customer), outstanding: customer.outstanding || 0 };
        }));
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsTopCustomers', err);
    }
};

// GET /api/customers/analytics/churn: retention and churn of the last 6 months
exports.getCustomerAnalyticsChurn = async (req, res) => {
    try {
        const ids = await customerIdsOf(await customerFilter(req));
        res.json(retentionByMonth(await purchasesOf(ids), lastMonths(6)));
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsChurn', err);
    }
};

// GET /api/customers/analytics/clv: how many customers were invoiced how much in total
exports.getCustomerAnalyticsCLV = async (req, res) => {
    try {
        const ids = await customerIdsOf(await customerFilter(req));
        const totals = await Voucher.aggregate([
            { $match: { voucherType: 'Invoice', customerId: { $in: ids } } },
            { $group: { _id: '$customerId', total: { $sum: '$grandTotal' } } }
        ]);
        const ranges = [
            { range: 'Below ₹50K', below: 50000 },
            { range: '₹50K - 2L', below: 200000 },
            { range: '₹2L - 10L', below: 1000000 },
            { range: '₹10L and up', below: Infinity }
        ].map((row) => ({ ...row, count: 0 }));
        totals.forEach(({ total }) => { ranges.find((row) => total < row.below).count += 1; });
        res.json(ranges.map(({ range, count }) => ({ range, count })));
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsCLV', err);
    }
};

// GET /api/customers/analytics/growth: customers added in each of the last 6 months, and how many
// enquiries of each of the last 4 quarters were won
exports.getCustomerAnalyticsGrowth = async (req, res) => {
    try {
        const now = new Date();
        const filter = await customerFilter(req);
        const months = lastMonths(6, now);
        // Quarters start in January, April, July and October, as in the financial year
        const thisQuarter = monthIndex(now) - (monthIndex(now) % 3);
        const quarters = [9, 6, 3, 0].map((back) => thisQuarter - back);

        const ids = await customerIdsOf(filter);
        const [added, enquiries] = await Promise.all([
            Customer.find({ ...filter, createdAt: { $gte: monthStart(months[0]) } }).select('createdAt').lean(),
            Enquiry.find({ customerId: { $in: ids }, enquiryDate: { $gte: monthStart(quarters[0]) } }).select('enquiryDate status').lean()
        ]);

        res.json({
            months: months.map((month) => ({
                month: monthLabel(month),
                newCustomers: added.filter((customer) => monthIndex(customer.createdAt) === month).length
            })),
            quarters: quarters.map((quarter) => {
                const own = enquiries.filter((enquiry) => {
                    const month = monthIndex(enquiry.enquiryDate);
                    return month >= quarter && month < quarter + 3;
                });
                const won = own.filter((enquiry) => ENQUIRY_WON.includes(enquiry.status)).length;
                return {
                    quarter: `${monthLabel(quarter).slice(0, 3)}-${monthLabel(quarter + 2)}`,
                    enquiries: own.length,
                    won,
                    rate: percentOf(won, own.length)
                };
            })
        });
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsGrowth', err);
    }
};

// GET /api/customers/analytics/satisfaction: ratings by month, and how tickets were resolved.
// Resolution time and first call resolution are worked out as on the Customer Service dashboard.
exports.getCustomerAnalyticsSatisfaction = async (req, res) => {
    try {
        const ids = await customerIdsOf(await customerFilter(req));
        const [rated, resolved] = await Promise.all([
            Ticket.find({ customerId: { $in: ids }, 'feedback.rating': { $gt: 0 } })
                .select('feedback.rating feedback.submittedAt closedAt updatedAt').lean(),
            Ticket.find({ customerId: { $in: ids }, status: { $in: ['Resolved', 'Closed'] } })
                .select('createdAt resolvedAt isFirstCallResolved').lean()
        ]);
        const ratedIn = (ticket) => monthIndex(ticket.feedback.submittedAt || ticket.closedAt || ticket.updatedAt);
        const timed = resolved.filter((ticket) => ticket.resolvedAt);
        const hours = timed.reduce((sum, ticket) => sum + (ticket.resolvedAt - ticket.createdAt) / 3600000, 0);

        res.json({
            months: lastMonths(6).map((month) => {
                const { csat, ratings } = ratingFigures(rated.filter((ticket) => ratedIn(ticket) === month).map((ticket) => ticket.feedback.rating));
                return { month: monthLabel(month), csat, ratings };
            }),
            resolvedTickets: resolved.length,
            averageResolutionHours: timed.length ? round1(hours / timed.length) : null,
            firstCallResolutionRate: percentOf(resolved.filter((ticket) => ticket.isFirstCallResolved).length, resolved.length)
        });
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsSatisfaction', err);
    }
};

// GET /api/customers/analytics/export
exports.getCustomerAnalyticsExport = async (req, res) => {
    try {
        const customers = await Customer.find(await customerFilter(req))
            .select('externalCode customerName companyName gstin pan billingAddress mobile email outstanding status segment territory')
            .populate('territory', 'name')
            .lean();
        const statsOf = await getCustomerStats(customers.map((customer) => customer._id));

        res.json(customers.map((customer) => {
            const stats = statsOf.get(String(customer._id));
            const health = calculateHealthScore(customer, stats);
            return {
                code: customer.externalCode || '',
                company: customer.companyName,
                gstin: customer.gstin || 'N/A',
                pan: customer.pan || 'N/A',
                mobile: customer.mobile || 'N/A',
                email: customer.email || 'N/A',
                city: customer.billingAddress?.city || 'N/A',
                state: customer.billingAddress?.state || 'N/A',
                territory: customer.territory?.name || 'Unassigned',
                outstanding: customer.outstanding || 0,
                clv: stats.clv,
                invoiceCount: stats.invoiceCount,
                avgCsat: stats.avgCsat ? stats.avgCsat.toFixed(1) : 'N/A',
                healthScore: health.score ?? 'N/A',
                healthStatus: health.status,
                status: customer.status || 'Prospect',
                segment: customer.segment || 'Retail'
            };
        }));
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsExport', err);
    }
};

// GET /api/customers/analytics/table
exports.getCustomerAnalyticsTable = async (req, res) => {
    try {
        const filter = await customerFilter(req);
        const search = String(req.query.search || '').trim();
        if (search) {
            const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            // Added to the filter, so a search stays within the customers the user may see
            filter.$and = [...(filter.$and || []), {
                $or: [{ externalCode: regex }, { customerName: regex }, { companyName: regex }, { gstin: regex }, { pan: regex }]
            }];
        }

        const page = Math.max(1, Number(req.query.page || 1));
        const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
        const [customers, total] = await Promise.all([
            Customer.find(filter)
                .populate('territory', 'name')
                .populate('owner', 'name')
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
            Customer.countDocuments(filter)
        ]);
        const statsOf = await getCustomerStats(customers.map((customer) => customer._id));

        res.json({
            data: customers.map((customer) => {
                const stats = statsOf.get(String(customer._id));
                return {
                    ...customer,
                    clv: stats.clv,
                    invoiceCount: stats.invoiceCount,
                    orderCount: stats.orderCount,
                    lastPurchaseDate: stats.lastPurchaseDate,
                    avgCsat: stats.avgCsat,
                    health: calculateHealthScore(customer, stats)
                };
            }),
            pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
        });
    } catch (err) {
        sendError(res, 'getCustomerAnalyticsTable', err);
    }
};

// GET /api/customers/:id/360
exports.getCustomer360Data = async (req, res) => {
    try {
        const { id } = req.params;
        const custId = new mongoose.Types.ObjectId(id);

        const filter = { ...(await customerLimit(req)), _id: custId };

        const customer = await Customer.findOne(filter)
            .populate('territory', 'name type')
            .populate('owner', 'name email')
            .populate('createdBy', 'name')
            .lean();

        if (!customer) {
            return res.status(404).json({ message: 'Customer not found or access denied' });
        }

        // Fetch all relational data
        const [
            contacts,
            quotations,
            contracts,
            orders,
            invoices,
            tickets,
            meetings,
            deals,
            assets
        ] = await Promise.all([
            mongoose.model('CustomerContact').find({ customerId: custId }).lean(),
            mongoose.model('Quotation').find({ customerId: custId }).populate('createdBy', 'name').sort({ createdAt: -1 }).lean(),
            mongoose.model('Contract').find({ customerId: custId }).populate('owner', 'name').sort({ startDate: -1 }).lean(),
            mongoose.model('SalesOrder').find({ customerId: custId }).populate('createdBy', 'name').sort({ orderDate: -1 }).lean(),
            mongoose.model('Voucher').find({ customerId: custId, voucherType: 'Invoice' }).sort({ date: -1 }).lean(),
            mongoose.model('Ticket').find({ customerId: custId }).populate('assignedEngineerId', 'name').sort({ createdAt: -1 }).lean(),
            mongoose.model('Meeting').find({ relatedRecordId: custId }).populate('organizerId', 'name').sort({ startDateTime: -1 }).lean(),
            mongoose.model('Deal').find({ customerId: custId })
                .select('title value probability forecastCategory status expectedCloseDate').sort({ createdAt: -1 }).lean(),
            mongoose.model('Asset').find({
                customerId: custId,
                $or: [
                    { status: 'SOLD' },
                    { invoiceId: { $exists: true, $ne: null } }
                ]
            }).populate('productId', 'productName productCode').sort({ createdAt: -1 }).lean()
        ]);

        const activities = await mongoose.model('DealActivity').find({ dealId: { $in: deals.map(d => d._id) } })
            .populate('performedBy', 'name').sort({ activityDate: -1 }).lean();

        // Build list of sold products directly from customer invoices
        const soldAssetSerials = new Set(assets.map(a => a.serialNumber).filter(Boolean));
        const invoiceProducts = [];

        (invoices || []).forEach(inv => {
            (inv.items || []).forEach(item => {
                if (item.serialNumbers && item.serialNumbers.length > 0) {
                    item.serialNumbers.forEach(sn => {
                        if (sn.serialNumber && !soldAssetSerials.has(sn.serialNumber)) {
                            soldAssetSerials.add(sn.serialNumber);
                            invoiceProducts.push({
                                _id: sn.assetId || `${inv._id}-${sn.serialNumber}`,
                                productId: { productName: item.productName },
                                customProductName: item.productName,
                                serialNumber: sn.serialNumber,
                                status: 'SOLD',
                                installationDate: inv.date,
                                warrantyEndDate: null
                            });
                        }
                    });
                } else {
                    const itemKey = `${inv._id}-${item.productId || item.productName}`;
                    invoiceProducts.push({
                        _id: itemKey,
                        productId: { productName: item.productName },
                        customProductName: item.productName,
                        serialNumber: item.qty > 1 ? `Qty: ${item.qty}` : '-',
                        status: 'SOLD',
                        installationDate: inv.date,
                        warrantyEndDate: null
                    });
                }
            });
        });

        // Combine sold asset records and invoice product items
        const allSoldProducts = [...assets, ...invoiceProducts];

        // Health Score calculation
        const stats = (await getCustomerStats([id])).get(String(custId));
        const healthScore = calculateHealthScore(customer, stats);

        // Build a complete Salesforce-style chronological timeline of events
        const timeline = [];

        // 1. Customer Created
        timeline.push({
            id: `create-${customer._id}`,
            type: 'system',
            title: 'Customer Registered',
            description: `Customer account was registered by ${customer.createdBy?.name || 'System'}.`,
            date: customer.createdAt,
            icon: 'MdPersonAdd'
        });

        // 2. Quotations
        quotations.forEach(q => {
            timeline.push({
                id: `quote-${q._id}`,
                type: 'quotation',
                title: `Quotation (${q.quotationNumber || q.quotationNo})`,
                description: `Quotation of value ₹${q.grandTotal.toLocaleString('en-IN')} in status: ${q.status}.`,
                date: q.createdAt,
                icon: 'MdRequestQuote',
                link: `/quotations/${q._id}`
            });
        });

        // 3. Orders
        orders.forEach(o => {
            timeline.push({
                id: `order-${o._id}`,
                type: 'order',
                title: `Sales Order Created (${o.orderNumber})`,
                description: `Created sales order of amount ₹${o.grandTotal.toLocaleString('en-IN')} with status: ${o.status}.`,
                date: o.orderDate,
                icon: 'MdShoppingCart',
                link: `/sales/orders`
            });
        });

        // 4. Invoices
        invoices.forEach(inv => {
            timeline.push({
                id: `invoice-${inv._id}`,
                type: 'invoice',
                title: `Invoice Billed (${inv.voucherNumber})`,
                description: `Invoice grand total ₹${inv.grandTotal.toLocaleString('en-IN')} was billed.`,
                date: inv.date,
                icon: 'MdReceipt',
                link: `/invoices/view/${inv._id}`
            });
        });

        // 5. Support Tickets
        tickets.forEach(t => {
            timeline.push({
                id: `ticket-${t._id}`,
                type: 'ticket',
                title: `Support Ticket (${t.ticketNo})`,
                description: `Ticket raised: "${t.issueTitle}" in status: ${t.status}. Feedback: ${t.feedback?.rating ? `${t.feedback.rating}★` : 'None'}.`,
                date: t.createdAt,
                icon: 'MdBuildCircle',
                link: `/csm/tickets/${t._id}`
            });
        });

        // 6. Contracts
        contracts.forEach(c => {
            timeline.push({
                id: `contract-${c._id}`,
                type: 'contract',
                title: `Contract Setup (${c.contractNumber})`,
                description: `Contract "${c.title}" of value ₹${c.value.toLocaleString('en-IN')} started. Status: ${c.status}.`,
                date: c.startDate,
                icon: 'MdAssignment',
                link: `/sales/contracts/list`
            });
        });

        // 7. Meetings
        meetings.forEach(m => {
            timeline.push({
                id: `meeting-${m._id}`,
                type: 'meeting',
                title: `Meeting: ${m.title}`,
                description: `Organized by ${m.organizerId?.name || 'Sales Rep'}. Status: ${m.status}. Agenda: ${m.agenda || 'None'}.`,
                date: m.startDateTime,
                icon: 'MdCalendarMonth',
                link: `/meetings`
            });
        });

        // 8. Deal Activities (Calls, Emails, WhatsApp)
        activities.forEach(act => {
            let icon = 'MdTimeline';
            if (act.type === 'Call') icon = 'MdPhone';
            else if (act.type === 'Email') icon = 'MdEmail';
            else if (act.type === 'WhatsApp') icon = 'MdChat';
            
            timeline.push({
                id: `activity-${act._id}`,
                type: 'activity',
                title: `${act.type} Logged`,
                description: `${act.description} (by ${act.performedBy?.name || 'Rep'}).`,
                date: act.activityDate,
                icon
            });
        });

        // Sort timeline descending by date
        timeline.sort((a, b) => new Date(b.date) - new Date(a.date));

        // Implement timeline pagination/lazy loading
        const timelinePage = Math.max(1, Number(req.query.timelinePage || 1));
        const timelineLimit = Math.min(200, Math.max(1, Number(req.query.timelineLimit || 50)));
        const timelineSkip = (timelinePage - 1) * timelineLimit;
        const paginatedTimeline = timeline.slice(timelineSkip, timelineSkip + timelineLimit);

        res.json({
            customer,
            contacts,
            quotations,
            contracts,
            orders,
            invoices,
            tickets,
            meetings,
            deals,
            activities,
            revenueByMonth: lastMonths(12).map(month => ({
                month: monthLabel(month),
                revenue: invoices.filter(i => monthIndex(i.date) === month).reduce((sum, i) => sum + (i.grandTotal || 0), 0)
            })),
            assets: allSoldProducts,
            timeline: paginatedTimeline,
            timelinePagination: {
                page: timelinePage,
                limit: timelineLimit,
                total: timeline.length,
                pages: Math.ceil(timeline.length / timelineLimit) || 1
            },
            healthScore,
            stats
        });
    } catch (err) {
        console.error('[Customer 360] getCustomer360Data error:', err);
        res.status(500).json({ message: err.message });
    }
};
