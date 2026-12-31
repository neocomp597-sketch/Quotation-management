const mongoose = require('mongoose');
const User = require('../models/User');
const EmployeeProfile = require('../models/EmployeeProfile');
const LeaveRequest = require('../models/LeaveRequest');
const EmployeeDocument = require('../models/EmployeeDocument');

const { LEAVE_TYPES } = LeaveRequest;
const { DOCUMENT_CATEGORIES } = EmployeeDocument;

/**
 * My Profile (header > My Profile; client, 2026-12-06): the signed-in user's own employee details and
 * photo, leave requests (applied here, approved by their Reporting To manager) and documents.
 * Every request works on the user's own employee record (User.employeeProfileId) only, whatever the
 * active branch, so it needs no screen permission.
 */

// Leave days a year for each type, as in the client's design. Sundays are not counted.
const LEAVE_QUOTA = { 'Casual Leave': 12, 'Sick Leave': 8, 'Privilege Leave': 15, 'Comp-off': 2 };
const MAX_DOCUMENT_BYTES = 1.5 * 1024 * 1024;
const DOCUMENT_TYPES = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const MAX_PHOTO_CHARS = 600 * 1024; // the screen sends a 240 x 240 JPEG, about 20-40 KB
const ANY_BRANCH = { bypassBranch: true };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const send = (res, error, fallback) => {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error(fallback, error);
    return res.status(500).json({ message: fallback });
};
const clean = (value, max) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/** The signed-in user's employee record (any branch), or a 404 saying the login has none. */
const myEmployee = async (req, { required = true } = {}) => {
    const user = await User.findById(req.user.id).select('employeeProfileId').lean();
    const employee = user?.employeeProfileId
        ? await EmployeeProfile.findOne({ _id: user.employeeProfileId, companyId: req.user.companyId }).setOptions(ANY_BRANCH).lean()
        : null;
    if (!employee && required) {
        throw httpError(404, 'Your login is not linked to an Employee Master record. Ask your administrator to link it.');
    }
    return employee;
};

const parseDay = (value) => {
    if (!DAY.test(String(value || ''))) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
};

/** Days from `from` to `to`, both included, without Sundays; half a day for a half-day leave. */
const countLeaveDays = (from, to, half) => {
    const start = parseDay(from);
    const end = parseDay(to);
    if (!start || !end || end < start) return 0;
    let days = 0;
    for (const day = new Date(start); day <= end; day.setUTCDate(day.getUTCDate() + 1)) {
        if (day.getUTCDay() !== 0) days += 1;
    }
    if (half) return days > 0 ? 0.5 : 0;
    return days;
};

/** Each type's quota, approved and pending days and what is left, for `year`. */
const leaveBalance = async (companyId, employeeProfileId, year) => {
    const used = await LeaveRequest.aggregate([
        { $match: { companyId: new mongoose.Types.ObjectId(String(companyId)), employeeProfileId: new mongoose.Types.ObjectId(String(employeeProfileId)), year, status: { $in: ['Approved', 'Pending'] } } },
        { $group: { _id: { type: '$type', status: '$status' }, days: { $sum: '$days' } } },
    ]);
    const daysOf = (type, status) => used.find((row) => row._id.type === type && row._id.status === status)?.days || 0;
    return LEAVE_TYPES.map((type) => {
        const approved = daysOf(type, 'Approved');
        const pending = daysOf(type, 'Pending');
        return { type, quota: LEAVE_QUOTA[type], approved, pending, available: LEAVE_QUOTA[type] - approved - pending };
    });
};

const nameOf = (employee) => [employee?.name, employee?.employeeId ? `(${employee.employeeId})` : ''].filter(Boolean).join(' ');

// ─── Profile ─────────────────────────────────────────────────────────────────

exports.getProfile = async (req, res) => {
    try {
        const employee = await myEmployee(req, { required: false });
        let details = null;
        if (employee) {
            const populated = await EmployeeProfile.findById(employee._id).setOptions(ANY_BRANCH)
                .select('name employeeId externalEmployeeCode email mobile department designation joiningDate status photo branchId reportingTo secondaryReportingTo')
                .populate({ path: 'branchId', select: 'name code', options: ANY_BRANCH })
                .populate({ path: 'reportingTo', select: 'name employeeId', options: ANY_BRANCH })
                .populate({ path: 'secondaryReportingTo', select: 'name employeeId', options: ANY_BRANCH })
                .lean();
            details = {
                name: populated.name,
                employeeId: populated.employeeId || '',
                externalEmployeeCode: populated.externalEmployeeCode || '',
                email: populated.email || '',
                mobile: populated.mobile || '',
                department: populated.department || '',
                designation: populated.designation || '',
                joiningDate: populated.joiningDate || null,
                status: populated.status,
                photo: populated.photo || '',
                branch: populated.branchId ? { name: populated.branchId.name, code: populated.branchId.code } : null,
                reportingTo: populated.reportingTo ? nameOf(populated.reportingTo) : '',
                secondaryReportingTo: populated.secondaryReportingTo ? nameOf(populated.secondaryReportingTo) : '',
            };
        }
        const login = employee ? null : await User.findById(req.user.id).select('+photo').lean();
        res.json({
            user: { name: req.user.name, email: req.user.email, role: req.user.role },
            photo: (employee ? details.photo : login?.photo) || '',
            employee: details,
        });
    } catch (error) {
        send(res, error, 'Could not load your profile');
    }
};

/**
 * PUT /photo { photo }: a JPEG/PNG/WebP data URL, or '' to remove it. Kept on the employee record, or on
 * the login when it has none (the admin logins).
 */
exports.setPhoto = async (req, res) => {
    try {
        const employee = await myEmployee(req, { required: false });
        const photo = String(req.body?.photo ?? '');
        if (photo && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) {
            throw httpError(400, 'Please choose a JPG, PNG or WebP image.');
        }
        if (photo.length > MAX_PHOTO_CHARS) throw httpError(400, 'This photo is too large. Please choose a smaller image.');
        if (employee) await EmployeeProfile.updateOne({ _id: employee._id, companyId: req.user.companyId }, { $set: { photo } }).setOptions(ANY_BRANCH);
        else await User.updateOne({ _id: req.user.id }, { $set: { photo } });
        res.json({ photo, message: photo ? 'Profile photo updated.' : 'Profile photo removed.' });
    } catch (error) {
        send(res, error, 'Could not save your photo');
    }
};

// ─── Leaves ──────────────────────────────────────────────────────────────────

/** GET /leaves?year=: the year's balance and the user's own requests. */
exports.getLeaves = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        const year = Number(req.query.year) || new Date().getFullYear();
        const [balance, requests] = await Promise.all([
            leaveBalance(req.user.companyId, employee._id, year),
            LeaveRequest.find({ companyId: req.user.companyId, employeeProfileId: employee._id }).sort({ createdAt: -1 }).limit(200).lean(),
        ]);
        res.json({ year, types: LEAVE_TYPES, balance, requests });
    } catch (error) {
        send(res, error, 'Could not load your leaves');
    }
};

const nextRequestNo = async (companyId, year) => {
    const count = await LeaveRequest.countDocuments({ companyId, year });
    return `LV-${year}-${String(count + 1).padStart(4, '0')}`;
};

/** POST /leaves { type, from, to, half, reason, contact } */
exports.applyLeave = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        const companyId = req.user.companyId;
        const type = String(req.body?.type || '');
        const half = req.body?.half === true || req.body?.half === 'true';
        const from = String(req.body?.from || '');
        const to = half ? from : String(req.body?.to || '');
        const reason = clean(req.body?.reason, 200);
        const contact = clean(req.body?.contact, 20);

        if (!LEAVE_TYPES.includes(type)) throw httpError(400, 'Please choose the leave type.');
        if (!parseDay(from) || !parseDay(to)) throw httpError(400, 'Please choose the dates.');
        if (to < from) throw httpError(400, 'To date cannot be before From date.');
        if (from.slice(0, 4) !== to.slice(0, 4)) throw httpError(400, 'A leave cannot run into the next year. Please apply for each year separately.');
        if (!reason) throw httpError(400, 'Please write the reason for leave.');
        if (contact && !/^[+\d][\d\s-]{5,19}$/.test(contact)) throw httpError(400, 'Please enter a valid contact number, or leave it empty.');

        const days = countLeaveDays(from, to, half);
        if (days === 0) throw httpError(400, 'The selected dates are only Sundays. Please choose working days.');

        const year = Number(from.slice(0, 4));
        const balance = (await leaveBalance(companyId, employee._id, year)).find((row) => row.type === type);
        if (days > balance.available) {
            throw httpError(400, `Not enough ${type} balance. Available: ${balance.available} day(s), requested: ${days}.`);
        }
        const clash = await LeaveRequest.findOne({
            companyId, employeeProfileId: employee._id, status: { $in: ['Pending', 'Approved'] }, from: { $lte: to }, to: { $gte: from },
        }).select('requestNo').lean();
        if (clash) throw httpError(400, `You already have a leave request (${clash.requestNo}) on these dates.`);

        let created = null;
        for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
            try {
                created = await LeaveRequest.create({
                    companyId, employeeProfileId: employee._id, userId: req.user.id, requestNo: await nextRequestNo(companyId, year),
                    type, from, to, year, half, days, reason, contact,
                });
            } catch (error) {
                if (error?.code !== 11000) throw error; // another request took the number: try the next one
            }
        }
        if (!created) throw httpError(409, 'Please submit the request again.');
        res.status(201).json({ request: created, message: 'Leave request submitted. Waiting for your manager\'s approval.' });
    } catch (error) {
        send(res, error, 'Could not submit the leave request');
    }
};

/** POST /leaves/:id/cancel: the user's own request, while it is pending. */
exports.cancelLeave = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw httpError(404, 'Leave request not found.');
        const request = await LeaveRequest.findOneAndUpdate(
            { _id: req.params.id, companyId: req.user.companyId, employeeProfileId: employee._id, status: 'Pending' },
            { $set: { status: 'Cancelled', decidedBy: req.user.id, decidedByName: req.user.name || '', decidedAt: new Date() } },
            { new: true }
        );
        if (!request) throw httpError(400, 'Only your own pending requests can be cancelled.');
        res.json({ request, message: 'Leave request cancelled.' });
    } catch (error) {
        send(res, error, 'Could not cancel the leave request');
    }
};

/** The employees who report to `employeeId` (main or sub Reporting To). */
const reporteeIds = async (companyId, employeeId) => EmployeeProfile.find({
    companyId, $or: [{ reportingTo: employeeId }, { secondaryReportingTo: employeeId }],
}).setOptions(ANY_BRANCH).distinct('_id');

/** GET /team-leaves: requests of the people who report to the user, pending first. */
exports.getTeamLeaves = async (req, res) => {
    try {
        const employee = await myEmployee(req, { required: false });
        if (!employee) return res.json({ isManager: false, requests: [] });
        const ids = await reporteeIds(req.user.companyId, employee._id);
        if (!ids.length) return res.json({ isManager: false, requests: [] });
        const requests = await LeaveRequest.find({ companyId: req.user.companyId, employeeProfileId: { $in: ids } })
            .populate({ path: 'employeeProfileId', select: 'name employeeId', options: ANY_BRANCH })
            .sort({ createdAt: -1 }).limit(300).lean();
        requests.sort((a, b) => Number(b.status === 'Pending') - Number(a.status === 'Pending'));
        res.json({
            isManager: true,
            requests: requests.map(({ employeeProfileId: person, ...request }) => ({ ...request, employee: { _id: person?._id, name: person?.name || '', employeeId: person?.employeeId || '' } })),
        });
    } catch (error) {
        send(res, error, 'Could not load your team\'s leave requests');
    }
};

/** POST /team-leaves/:id/decision { decision: 'Approved' | 'Rejected', note } (Reporting To manager only). */
exports.decideTeamLeave = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        const decision = String(req.body?.decision || '');
        if (!['Approved', 'Rejected'].includes(decision)) throw httpError(400, 'Choose Approve or Reject.');
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw httpError(404, 'Leave request not found.');
        const ids = await reporteeIds(req.user.companyId, employee._id);
        const request = await LeaveRequest.findOneAndUpdate(
            { _id: req.params.id, companyId: req.user.companyId, employeeProfileId: { $in: ids }, status: 'Pending' },
            { $set: { status: decision, decidedBy: req.user.id, decidedByName: req.user.name || '', decidedAt: new Date(), decisionNote: clean(req.body?.note, 200) } },
            { new: true }
        );
        if (!request) throw httpError(400, 'Only pending requests of people who report to you can be approved or rejected.');
        res.json({ request, message: `Leave request ${request.requestNo} ${decision.toLowerCase()}.` });
    } catch (error) {
        send(res, error, 'Could not save the decision');
    }
};

// ─── Documents ───────────────────────────────────────────────────────────────

exports.listDocuments = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        const documents = await EmployeeDocument.find({ companyId: req.user.companyId, employeeProfileId: employee._id })
            .sort({ createdAt: -1 }).lean();
        res.json({ categories: DOCUMENT_CATEGORIES, maxBytes: MAX_DOCUMENT_BYTES, documents });
    } catch (error) {
        send(res, error, 'Could not load your documents');
    }
};

/** POST /documents { category, label, fileName, data: data URL or base64 } */
exports.uploadDocument = async (req, res) => {
    try {
        const employee = await myEmployee(req);
        const category = String(req.body?.category || '');
        if (!DOCUMENT_CATEGORIES.includes(category)) throw httpError(400, 'Please choose the category.');
        const fileName = clean(req.body?.fileName, 200).replace(/[\\/]/g, '_');
        if (!fileName) throw httpError(400, 'Please choose a file first.');
        const match = /^data:([\w./+-]+);base64,(.*)$/s.exec(String(req.body?.data || ''));
        if (!match) throw httpError(400, 'Please choose a file first.');
        const mimeType = match[1].toLowerCase();
        if (!DOCUMENT_TYPES[mimeType]) throw httpError(400, 'Only PDF, JPG, PNG or Word files can be saved.');
        const data = Buffer.from(match[2], 'base64');
        if (!data.length) throw httpError(400, 'This file is empty.');
        if (data.length > MAX_DOCUMENT_BYTES) throw httpError(400, 'File is too large. Maximum is 1.5 MB.');
        const saved = await EmployeeDocument.create({
            companyId: req.user.companyId, employeeProfileId: employee._id, userId: req.user.id,
            category, label: clean(req.body?.label, 60), fileName, mimeType, size: data.length, data,
        });
        const { data: _data, ...document } = saved.toObject();
        res.status(201).json({ document, message: 'Document saved.' });
    } catch (error) {
        send(res, error, 'Could not save the document');
    }
};

const ownDocument = async (req, withData = false) => {
    const employee = await myEmployee(req);
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw httpError(404, 'Document not found.');
    const query = EmployeeDocument.findOne({ _id: req.params.id, companyId: req.user.companyId, employeeProfileId: employee._id });
    const document = await (withData ? query.select('+data') : query).lean();
    if (!document) throw httpError(404, 'Document not found.');
    return document;
};

exports.downloadDocument = async (req, res) => {
    try {
        const document = await ownDocument(req, true);
        res.setHeader('Content-Type', document.mimeType);
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(document.fileName)}"; filename*=UTF-8''${encodeURIComponent(document.fileName)}`);
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(Buffer.from(document.data.buffer || document.data));
    } catch (error) {
        send(res, error, 'Could not download the document');
    }
};

exports.deleteDocument = async (req, res) => {
    try {
        const document = await ownDocument(req);
        await EmployeeDocument.deleteOne({ _id: document._id, companyId: req.user.companyId });
        res.json({ message: 'Document deleted.' });
    } catch (error) {
        send(res, error, 'Could not delete the document');
    }
};

exports._test = { countLeaveDays, LEAVE_QUOTA };
