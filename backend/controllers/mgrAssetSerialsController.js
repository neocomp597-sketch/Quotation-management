const mongoose = require('mongoose');
const Asset = require('../models/Asset');
const Attribute = require('../models/Attribute');
const { inScope } = require('../utils/customerBranchSerials');
const { MGR_KEYS } = require('../utils/productMgr');
const { employeeHolderLabels } = require('../services/employeeCustomerService');
const { listTools } = require('./serialTransferController');
const { fieldsOf } = require('./serialAttributeController');

const { cleanText, httpError, sendError, getPagination, branchLabel, countedProducts } = listTools;
const ATTRIBUTE_COLUMNS = 3;

const mgrId = (value, label) => {
    const id = cleanText(value);
    if (id && !mongoose.Types.ObjectId.isValid(id)) throw httpError(400, `Invalid ${label}.`);
    return id;
};

/**
 * GET /asset-dashboard/mgr/serials: the serial numbers under one MGR value of the MGR Asset Dashboard
 * (client, 2026-12-30: Product Code, Serial No., User Email ID, Branch, Attribute 1 to 3), a page at a
 * time. ?level & ?group name the value; ?mgr1..?mgr5 are the dropdowns, ?search the products matched by
 * the search box, and status, branchIds and emails are those of the counts, so the rows are exactly the
 * serials counted. Products come in the order of the counts, the serials of each by number.
 */
exports.listMgrSerials = async (req, res) => {
    try {
        const level = cleanText(req.query.level).toLowerCase();
        const group = mgrId(req.query.group, 'MGR value');
        if (!MGR_KEYS.includes(level) || !group) throw httpError(400, 'Choose an MGR value.');
        const picked = MGR_KEYS.map((key) => [key, mgrId(req.query[key], `${key.toUpperCase()} filter`)]).filter(([, id]) => id);
        const text = cleanText(req.query.search).toLowerCase();
        const { page, limit, skip } = getPagination(req.query);

        const { items, query, scope } = await countedProducts(req);
        const products = items.filter((item) => item.mgr[level] === group
            && picked.every(([key, id]) => item.mgr[key] === id)
            && (!text || [item.productName, item.productCode].some((value) => value.toLowerCase().includes(text))));
        const total = products.reduce((sum, item) => sum + item.count, 0);

        // The part of each product's serials that falls on this page.
        const parts = [];
        let start = 0;
        for (const item of products) {
            const from = Math.max(skip - start, 0);
            const to = Math.min(skip + limit - start, item.count);
            if (from < to) parts.push({ item, from, size: to - from });
            start += item.count;
        }
        const lists = await Promise.all(parts.map(({ item, from, size }) => (
            Asset.find(inScope({ $and: [query, { $or: item.matches }] }, scope))
                .setOptions(scope.options)
                .select('serialNumber branchId customerId customerNameStr attributes')
                .populate({ path: 'branchId', select: 'name code', options: { bypassTenant: true } })
                .populate({ path: 'customerId', select: 'customerName companyName email employeeProfileId', options: { bypassTenant: true } })
                .sort({ serialNumber: 1, _id: 1 }).skip(from).limit(size)
                .lean()
        )));

        const mgrIds = [...new Set(parts.flatMap(({ item }) => Object.values(item.mgr).filter(Boolean)))];
        const [attributes, employees] = await Promise.all([
            mgrIds.length ? Attribute.find({ companyId: req.user.companyId, mgr3Id: { $in: mgrIds }, status: 'Active' }).lean() : [],
            employeeHolderLabels(lists.flat().map((asset) => asset.customerId?.employeeProfileId))
        ]);

        const rows = parts.flatMap(({ item }, index) => {
            const levels = MGR_KEYS.map((key) => item.mgr[key]).filter(Boolean);
            const own = attributes.filter((attribute) => levels.includes(String(attribute.mgr3Id)));
            return lists[index].map((asset) => {
                const customer = asset.customerId;
                // As Serial No Transfer: an employee's own email comes from Employee Master.
                const employee = employees.get(String(customer?.employeeProfileId || ''));
                return {
                    _id: asset._id,
                    productKey: item.key,
                    productCode: item.productCode,
                    productName: item.productName,
                    serialNumber: cleanText(asset.serialNumber),
                    userEmail: employee?.email || cleanText(customer?.email),
                    userName: employee?.name || cleanText(customer?.companyName) || cleanText(customer?.customerName) || cleanText(asset.customerNameStr),
                    branch: branchLabel(asset.branchId),
                    attributes: fieldsOf(own, levels, asset.attributes).slice(0, ATTRIBUTE_COLUMNS).map(({ code, value }) => ({ code, value }))
                };
            });
        });
        return res.json({ rows, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
    } catch (error) {
        return sendError(res, error, 'Failed to load the serial numbers');
    }
};
