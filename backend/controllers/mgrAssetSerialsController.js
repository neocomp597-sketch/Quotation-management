const ExcelJS = require('exceljs');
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
const EXPORT_BATCH = 200;
const MAX_EXPORT = 50000;

const mgrId = (value, label) => {
    const id = cleanText(value);
    if (id && !mongoose.Types.ObjectId.isValid(id)) throw httpError(400, `Invalid ${label}.`);
    return id;
};

const totalOf = (products) => products.reduce((sum, item) => sum + item.count, 0);
const hasText = (values, text) => values.some((value) => String(value || '').toLowerCase().includes(text));

/** The level and MGR dropdowns of a request, and the counted products they leave. */
const pickedProducts = async (req) => {
    const level = cleanText(req.query.level).toLowerCase();
    if (!MGR_KEYS.includes(level)) throw httpError(400, 'Choose an MGR value.');
    const picked = MGR_KEYS.map((key) => [key, mgrId(req.query[key], `${key.toUpperCase()} filter`)]).filter(([, id]) => id);
    const text = cleanText(req.query.search).toLowerCase();
    const { items, mgrs, query, scope } = await countedProducts(req);
    return { level, text, mgrs, query, scope, products: items.filter((item) => item.mgr[level] && picked.every(([key, id]) => item.mgr[key] === id)) };
};
const matchesProduct = (item, text) => !text || hasText([item.productName, item.productCode], text);

/** `limit` serials of the products from number `skip` on: products in the order given, the serials of each by number. */
const serialRows = async (req, { products, query, scope, skip, limit }) => {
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

    return parts.flatMap(({ item }, index) => {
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
        const group = mgrId(req.query.group, 'MGR value');
        if (!group) throw httpError(400, 'Choose an MGR value.');
        const { page, limit, skip } = getPagination(req.query);
        const { level, text, query, scope, products: all } = await pickedProducts(req);
        const products = all.filter((item) => item.mgr[level] === group && matchesProduct(item, text));
        const total = totalOf(products);
        const rows = await serialRows(req, { products, query, scope, skip, limit });
        return res.json({ rows, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
    } catch (error) {
        return sendError(res, error, 'Failed to load the serial numbers');
    }
};

const EXPORT_COLUMNS = [
    ['MGR Code', 18], ['MGR Description', 28], ['Product Code', 24], ['Product Name', 36], ['Serial No.', 24], ['User Name', 26],
    ['User Email ID', 34], ['Branch', 18], ['Attribute 1', 26], ['Attribute 2', 26], ['Attribute 3', 26]
];

/**
 * GET /asset-dashboard/mgr/serials/export (client, 2027-01-01): the same serials as an Excel file, every
 * page of them. With ?group that value only; without it every value the screen lists, in its order, where
 * ?search keeps a value whose own code or description matches whole, and else its matching products.
 */
exports.exportMgrSerials = async (req, res) => {
    try {
        const group = mgrId(req.query.group, 'MGR value');
        const { level, text, mgrs, query, scope, products } = await pickedProducts(req);
        const groups = new Map();
        products.forEach((item) => {
            const id = item.mgr[level];
            if (group && id !== group) return;
            const { code, description } = mgrs.get(id);
            const whole = !group && text && hasText([code, description, `${code} - ${description}`], text);
            if (!whole && !matchesProduct(item, text)) return;
            if (!groups.has(id)) groups.set(id, { code: code || description, description, products: [] });
            groups.get(id).products.push(item);
        });
        const listed = [...groups.values()].sort((a, b) => totalOf(b.products) - totalOf(a.products)
            || a.code.localeCompare(b.code, 'en', { sensitivity: 'base' }));
        const total = totalOf(listed.flatMap((value) => value.products));
        if (total > MAX_EXPORT) {
            throw httpError(413, `${total.toLocaleString('en-IN')} serial numbers match. One export can hold up to ${MAX_EXPORT.toLocaleString('en-IN')}: choose fewer branches or an MGR value.`);
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="MGR_Assets.xlsx"');
        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
        const sheet = workbook.addWorksheet('Serial Numbers', { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = EXPORT_COLUMNS.map(([header, width]) => ({ header, width }));
        sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: EXPORT_COLUMNS.length } };
        sheet.getRow(1).font = { bold: true };
        sheet.getRow(1).commit();
        for (const value of listed) {
            const size = totalOf(value.products);
            for (let skip = 0; skip < size; skip += EXPORT_BATCH) {
                const rows = await serialRows(req, { products: value.products, query, scope, skip, limit: EXPORT_BATCH });
                rows.forEach((row) => sheet.addRow([
                    value.code, value.description, row.productCode, row.productName, row.serialNumber, row.userName, row.userEmail, row.branch,
                    ...row.attributes.map((attribute) => (attribute.value ? `${attribute.code}: ${attribute.value}` : ''))
                ]).commit());
            }
        }
        sheet.commit();
        await workbook.commit();
    } catch (error) {
        // Part of the file is already sent: break the download off rather than leave a short file.
        if (res.headersSent) { console.error('exportMgrSerials error:', error); return res.destroy(error); }
        return sendError(res, error, 'Failed to export the serial numbers');
    }
};
