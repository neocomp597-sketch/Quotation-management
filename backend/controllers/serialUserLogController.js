const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const Asset = require('../models/Asset');
const AuditLog = require('../models/AuditLog');
const Branch = require('../models/Branch');
const EmployeeProfile = require('../models/EmployeeProfile');
const SerialTransfer = require('../models/SerialTransfer');
const SerialBranchTransfer = require('../models/SerialBranchTransfer');
const User = require('../models/User');
const { formatDate, formatDateTime } = require('../utils/dateFormat');
const { ANY_BRANCH, inScope } = require('../utils/customerBranchSerials');
const { visibleTransfersCondition } = require('../utils/serialBranchAccess');
const { mgrAccessCondition } = require('../utils/mgrAccess');
const { searchPattern } = require('../utils/assetSearch');
const { listTools } = require('./serialTransferController');

const { cleanText, httpError, sendError, getPagination, dateRange, listScope, recordScopeCondition, branchLabel } = listTools;

/*
 * Serial No Transfer > User Log (client, 2026-12-30): who did what to which serial number, newest
 * first. Nothing extra is saved for it; it reads the records each action already leaves:
 *   SerialTransfer        transfer, assign, return, past entry. The "Sold" / "Allocated" record is left
 *                         out: it is the invoice's customer, copied by the system at the first change.
 *   SerialBranchTransfer  branch transfer
 *   AuditLog              Asset No, Warranty End Date and Attributes edits
 * The date is when the action was saved, not the transfer date the user entered.
 */
const RECORD_ACTIONS = ['Transferred', 'Assigned', 'Returned', 'Past Entry'];
const AUDIT_ACTIONS = { 'Asset No': 'ASSET_NO_UPDATED', 'Warranty End Date': 'WARRANTY_END_UPDATED', Attributes: 'ATTRIBUTES_UPDATED' };
const AUDIT_TYPES = Object.fromEntries(Object.entries(AUDIT_ACTIONS).map(([type, action]) => [action, type]));
const BRANCH_ACTION = 'Branch Transfer';
const ACTIONS = [...RECORD_ACTIONS, BRANCH_ACTION, ...Object.keys(AUDIT_ACTIONS)];

const key = (id) => String(id?._id || id || '');
const all = (...conditions) => ({ $and: conditions.filter(Boolean) });
const byNewest = (a, b) => (b.at - a.at) || key(b._id).localeCompare(key(a._id));

/** Search on the serial number and the user: name, email or User ID. */
const searchConditions = async (companyId, text) => {
    if (!text) return null;
    const pattern = searchPattern(text);
    const employeeIds = await EmployeeProfile.find({ companyId, $or: [{ externalEmployeeCode: pattern }, { employeeId: pattern }] })
        .setOptions(ANY_BRANCH).distinct('_id');
    const userIds = await User.find({ companyId, $or: [{ name: pattern }, { email: pattern }, { employeeProfileId: { $in: employeeIds } }] })
        .setOptions(ANY_BRANCH).distinct('_id');
    return { pattern, userIds };
};

const recordText = (record) => {
    const to = record.companyName || record.customerName || 'a customer';
    const from = record.previousCustomerName;
    if (record.entryType === 'Returned') return `Returned by ${to}`;
    if (record.entryType === 'Past Entry') return `Past entry added: ${to}`;
    return `${record.entryType} to ${to}${from ? ` (from ${from})` : ''}`;
};

// The words of an edit, or '' when it changed nothing.
const auditText = (log) => {
    const change = (label, from, to) => (from === to ? '' : `${label} changed from ${from} to ${to}`);
    if (log.action === AUDIT_ACTIONS.Attributes) {
        const before = new Map((log.oldValue?.attributes || []).map((item) => [item.code, item.value]));
        return (log.newValue?.attributes || [])
            .map((item) => change(item.code, before.get(item.code) || 'blank', item.value || 'blank')).filter(Boolean).join(', ');
    }
    if (log.action === AUDIT_ACTIONS['Asset No']) return change('Asset No', log.oldValue?.assetNo || 'blank', log.newValue?.assetNo || 'blank');
    return change('Warranty End Date', formatDate(log.oldValue?.warrantyEnd, 'blank'), formatDate(log.newValue?.warrantyEnd, 'blank'));
};

/** Edits of the serials in scope. These are few, so they are read whole and filtered by serial here. */
const auditRows = async ({ names, range, search, scope, access, companyId }) => {
    if (!names.length) return [];
    const logs = await AuditLog.find({
        companyId, entityType: 'Asset', action: { $in: names.map((name) => AUDIT_ACTIONS[name]) }, ...(range ? { timestamp: range } : {})
    }).lean();
    if (!logs.length) return [];
    const assets = await Asset.find(inScope({ companyId, _id: { $in: [...new Set(logs.map((log) => key(log.entityId)))] }, ...access }, scope))
        .setOptions(scope.options).select('serialNumber branchId').lean();
    const assetById = new Map(assets.map((asset) => [key(asset), asset]));
    const users = new Set((search?.userIds || []).map(String));
    return logs.flatMap((log) => {
        const asset = assetById.get(key(log.entityId));
        const action = auditText(log);
        if (!asset || !action) return [];
        if (search && !search.pattern.test(asset.serialNumber) && !search.pattern.test(log.userName || '') && !users.has(key(log.userId))) return [];
        return [{
            _id: log._id, at: log.timestamp, assetId: asset._id, serialNumber: asset.serialNumber, branchId: asset.branchId,
            userId: log.userId, userName: log.userName, type: AUDIT_TYPES[log.action], action
        }];
    });
};

/**
 * The branch each row's serial was in when the action was saved. A branch transfer re-books the
 * serial's earlier records under its new branch, so it is read from the first move after the action.
 */
const addBranches = async (rows, companyId) => {
    const open = rows.filter((row) => row.branchName === undefined);
    if (!open.length) return;
    const assetIds = [...new Set(open.map((row) => key(row.assetId)))];
    const branchIds = [...new Set(open.map((row) => key(row.branchId)).filter(Boolean))];
    const [moves, branches] = await Promise.all([
        SerialBranchTransfer.find({ companyId, assetId: { $in: assetIds } }).select('assetId fromBranchName transferDate').sort({ transferDate: 1 }).lean(),
        Branch.find({ companyId, _id: { $in: branchIds } }).setOptions({ bypassTenant: true }).select('name code').lean()
    ]);
    const nameById = new Map(branches.map((branch) => [key(branch), branchLabel(branch)]));
    const movesOf = new Map();
    moves.forEach((move) => movesOf.set(key(move.assetId), [...(movesOf.get(key(move.assetId)) || []), move]));
    open.forEach((row) => {
        const next = (movesOf.get(key(row.assetId)) || []).find((move) => move.transferDate > row.at);
        row.branchName = next?.fromBranchName || nameById.get(key(row.branchId)) || '';
    });
};

/** Each row's login: name, email, and User ID (the employee's code, as shown across Serial No Transfer). */
const addUsers = async (rows, companyId) => {
    const ids = [...new Set(rows.map((row) => key(row.userId)).filter(Boolean))];
    const users = ids.length
        ? await User.find({ companyId, _id: { $in: ids } }).setOptions(ANY_BRANCH).select('name email employeeProfileId').lean()
        : [];
    const profileIds = users.map((user) => user.employeeProfileId).filter(Boolean);
    const employees = profileIds.length
        ? await EmployeeProfile.find({ companyId, _id: { $in: profileIds } }).setOptions(ANY_BRANCH).select('employeeId externalEmployeeCode').lean()
        : [];
    const codeById = new Map(employees.map((employee) => [key(employee), employee.externalEmployeeCode || employee.employeeId || '']));
    const userById = new Map(users.map((user) => [key(user), user]));
    return rows.map((row) => {
        const user = userById.get(key(row.userId));
        return {
            _id: row._id,
            date: row.at,
            updatedBy: row.userName || user?.name || '',
            branch: row.branchName,
            assetId: row.assetId,
            serialNumber: row.serialNumber,
            userId: codeById.get(key(user?.employeeProfileId)) || '',
            email: user?.email || '',
            type: row.type,
            action: row.action
        };
    });
};

/** The rows from `skip`, `limit` of them (every row without a limit), and how many match in all. */
const loadUserLog = async (req, { skip = 0, limit } = {}) => {
    const companyId = new mongoose.Types.ObjectId(String(req.user.companyId));
    const picked = cleanText(req.query.action);
    if (picked && !ACTIONS.includes(picked)) throw httpError(400, 'Unknown action filter.');
    const wants = (name) => !picked || picked === name;
    const range = dateRange(req.query);
    const [scope, access, search] = await Promise.all([
        listScope(req), mgrAccessCondition(req), searchConditions(companyId, cleanText(req.query.search))
    ]);
    const matches = search && {
        $or: [{ serialNumber: search.pattern }, { createdByName: search.pattern }, { createdBy: { $in: search.userIds } }]
    };

    const entryTypes = RECORD_ACTIONS.filter(wants);
    const recordFilter = all({ companyId, entryType: { $in: entryTypes }, ...(range ? { createdAt: range } : {}) }, access, matches, await recordScopeCondition(scope));
    const inBranches = scope.branchFilter && { $or: [{ fromBranchId: scope.branchFilter.branchId }, { toBranchId: scope.branchFilter.branchId }] };
    const moveFilter = all({ companyId, ...(range ? { transferDate: range } : {}) }, access, matches, inBranches, visibleTransfersCondition(req));

    // Any of the kinds may fill the page, so each gives its newest rows up to the page's end.
    const upTo = limit ? skip + limit : 0;
    const [records, recordTotal, moves, moveTotal, edits] = await Promise.all([
        entryTypes.length
            ? SerialTransfer.find(recordFilter).setOptions(scope.options)
                .select('assetId serialNumber branchId entryType customerName companyName previousCustomerName createdBy createdByName createdAt')
                .sort({ createdAt: -1, _id: -1 }).limit(upTo).lean()
            : [],
        entryTypes.length ? SerialTransfer.countDocuments(recordFilter).setOptions(scope.options) : 0,
        wants(BRANCH_ACTION)
            ? SerialBranchTransfer.find(moveFilter)
                .select('assetId serialNumber fromBranchName toBranchName transferNo createdBy createdByName transferDate')
                .sort({ transferDate: -1, _id: -1 }).limit(upTo).lean()
            : [],
        wants(BRANCH_ACTION) ? SerialBranchTransfer.countDocuments(moveFilter) : 0,
        auditRows({ names: Object.keys(AUDIT_ACTIONS).filter(wants), range, search, scope, access, companyId })
    ]);

    const rows = [
        ...records.map((record) => ({
            _id: record._id, at: record.createdAt, assetId: record.assetId, serialNumber: record.serialNumber, branchId: record.branchId,
            userId: record.createdBy, userName: record.createdByName, type: record.entryType, action: recordText(record)
        })),
        ...moves.map((move) => ({
            _id: move._id, at: move.transferDate, assetId: move.assetId, serialNumber: move.serialNumber, branchName: move.fromBranchName,
            userId: move.createdBy, userName: move.createdByName, type: BRANCH_ACTION,
            action: `Branch transfer from ${move.fromBranchName} to ${move.toBranchName} (${move.transferNo})`
        })),
        ...edits
    ].sort(byNewest).slice(skip, limit ? skip + limit : undefined);

    await addBranches(rows, companyId);
    return { rows: await addUsers(rows, companyId), total: recordTotal + moveTotal + edits.length };
};

/** GET /serial-transfers/user-log (?search&action&fromDate&toDate&branchIds&page&limit) */
exports.listUserLog = async (req, res) => {
    try {
        const { page, limit, skip } = getPagination(req.query);
        const { rows, total } = await loadUserLog(req, { skip, limit });
        return res.json({ data: rows, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
    } catch (error) {
        return sendError(res, error, 'Failed to load the user log');
    }
};

const COLUMNS = [
    { header: 'Date', key: 'date', width: 24 },
    { header: 'Updated By (Name)', key: 'updatedBy', width: 28 },
    { header: 'Branch', key: 'branch', width: 20 },
    { header: 'Sr. No.', key: 'serialNumber', width: 20 },
    { header: 'User ID', key: 'userId', width: 14 },
    { header: 'Email', key: 'email', width: 34 },
    { header: 'Action', key: 'action', width: 70 }
];

/** GET /serial-transfers/user-log/export: every row matching the filters, as .xlsx. */
exports.exportUserLog = async (req, res) => {
    try {
        const { rows } = await loadUserLog(req);
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('User Log');
        // Text, so Excel keeps leading zeros and long serial numbers.
        sheet.columns = COLUMNS.map((column) => ({ ...column, style: { numFmt: '@' } }));
        sheet.getRow(1).font = { bold: true };
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
        rows.forEach((row) => sheet.addRow({ ...row, date: formatDateTime(row.date, '') }));

        const fileName = `Serial_No_Transfer_User_Log_${formatDate(new Date()).replace(/\./g, '-')}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('X-Total-Count', String(rows.length));
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Count');
        await workbook.xlsx.write(res);
        return res.end();
    } catch (error) {
        return sendError(res, error, 'Failed to export the user log');
    }
};
