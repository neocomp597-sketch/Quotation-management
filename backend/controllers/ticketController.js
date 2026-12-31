const mongoose = require('mongoose');
const Ticket = require('../models/Ticket');
const Counter = require('../models/Counter');
const Priority = require('../models/Priority');
const Customer = require('../models/Customer');
const User = require('../models/User');
const CustomerContact = require('../models/CustomerContact');
const ComplaintType = require('../models/ComplaintType');
const { COMPLAINT_CATEGORIES, categoryOfDetail } = require('../config/complaintCategories');
const { customerNotDeletedEmployee } = require('../utils/deletedEmployees');
const DiscomArea = require('../models/DiscomArea');
const { needsAllTicketFields, missingTicketFields, isItDepartment } = require('../config/requiredTicketFields');
const { broadcastCrmUpdate } = require('../config/socket');
const { mgrAccessCondition, mgr1FilterCondition } = require('../utils/mgrAccess');
const { reportingTeamOf } = require('../utils/reportingTeam');
const { tenantStorage } = require('../middlewares/tenantContext');
const { invalidateCustomerCaches } = require('../utils/cacheInvalidation');
const { sendTicketAssignedEmail } = require('../utils/ticketAssignedEmail');
const Branch = require('../models/Branch');

// A ticket is shown only in its own branch (see models/Ticket.js), but the customer, contact and
// serial it points to may belong to another branch and must still resolve.
const CROSS_BRANCH = { bypassBranch: true };

const generateTicketNumber = async (companyId) => {
    const year = new Date().getFullYear();
    const prefix = 'CSM';
    const counter = await Counter.findOneAndUpdate(
        { type: 'ticket', companyId: companyId || null, prefix, year },
        { $inc: { seq: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    const seqStr = counter.seq.toString().padStart(4, '0');
    return `${prefix}-${year}-${seqStr}`;
};

/**
 * Type of Complaint and Details of Complaint of a ticket being saved (both optional): the type must
 * be an active entry of CSM Config > Complaint Types and the detail one of that type's. What the
 * ticket already has stays valid even if the list has changed since. Sets the ticket's fields in
 * `ticketBody`; returns a message when the choice is not valid.
 */
const applyComplaintFields = async (ticketBody, companyId, existing = null) => {
    const typeGiven = ticketBody.complaintTypeId !== undefined;
    const detailGiven = ticketBody.complaintDetail !== undefined;
    delete ticketBody.complaintType;
    const categoryGiven = ticketBody.complaintCategory !== undefined;
    if (categoryGiven) {
        const category = String(ticketBody.complaintCategory || '').trim();
        if (category && !COMPLAINT_CATEGORIES.includes(category)) return 'Select a Category from the list.';
        ticketBody.complaintCategory = category;
    }
    if (!typeGiven && !detailGiven) return null;

    const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    const typeId = String((typeGiven ? ticketBody.complaintTypeId : existing?.complaintTypeId) || '').trim();
    const detail = String((detailGiven ? ticketBody.complaintDetail : existing?.complaintDetail) || '').trim().replace(/\s+/g, ' ');
    if (!typeId) {
        if (detailGiven && detail) return 'Select the Type of Complaint first.';
        Object.assign(ticketBody, { complaintTypeId: null, complaintType: '', complaintDetail: '' });
        return null;
    }

    const keepsType = Boolean(existing?.complaintTypeId) && String(existing.complaintTypeId) === typeId;
    const keepsDetail = keepsType && same(detail, existing.complaintDetail);
    const type = mongoose.Types.ObjectId.isValid(typeId)
        ? await ComplaintType.findOne({ _id: typeId, companyId }).select('name details status').lean()
        : null;
    if (!type || (type.status !== 'Active' && !keepsType)) {
        if (!keepsType || !keepsDetail) return 'Select a Type of Complaint from the list.';
        delete ticketBody.complaintTypeId;
        delete ticketBody.complaintDetail;
        return null;
    }
    const listed = (type.details || []).find((value) => same(value, detail));
    if (detail && !listed && !keepsDetail) return `Select Details of Complaint from the list for ${type.name}.`;
    Object.assign(ticketBody, { complaintTypeId: type._id, complaintType: type.name, complaintDetail: listed || detail });
    // A request without the category (another client) gets the one of its detail.
    if (detailGiven && !categoryGiven) ticketBody.complaintCategory = categoryOfDetail(listed || detail, type.name);
    return null;
};

// The ticket's Discom, Circle, Division and Sub Division fields, top level first.
const TICKET_DISCOM_LEVELS = [
    { level: 'discom', idField: 'discomId', nameField: 'discomName', label: 'Discom' },
    { level: 'circle', idField: 'circleId', nameField: 'circleName', label: 'Circle' },
    { level: 'division', idField: 'divisionId', nameField: 'divisionName', label: 'Division' },
    { level: 'subDivision', idField: 'subDivisionId', nameField: 'subDivisionName', label: 'Sub Division' },
];

/**
 * Discom, Circle, Division and Sub Division of a ticket being saved (all optional, client
 * 2026-12-09): entries of CSM Config, each under the one chosen before it. An entry made inactive
 * since stays valid on a ticket that already has it. Sets the ids and the name copies in
 * `ticketBody`; returns a message when the choice is not valid.
 */
const applyDiscomFields = async (ticketBody, companyId, existing = null) => {
    TICKET_DISCOM_LEVELS.forEach(({ nameField }) => { delete ticketBody[nameField]; });
    if (!TICKET_DISCOM_LEVELS.some(({ idField }) => ticketBody[idField] !== undefined)) return null;

    const chosen = TICKET_DISCOM_LEVELS.map((step) => ({
        ...step,
        id: String((ticketBody[step.idField] !== undefined ? ticketBody[step.idField] : existing?.[step.idField]) || '').trim(),
    }));
    const ids = chosen.map(({ id }) => id).filter(Boolean);
    if (ids.some((id) => !mongoose.Types.ObjectId.isValid(id))) return 'Select the Discom, Circle, Division and Sub Division from the lists.';
    const areas = ids.length
        ? await DiscomArea.find({ _id: { $in: ids }, companyId }).select('level name parentId status').lean()
        : [];
    const byId = new Map(areas.map((area) => [String(area._id), area]));

    let parent = null;
    let emptyAbove = null; // the first level left empty: nothing can be chosen below it
    for (const step of chosen) {
        if (!step.id) {
            Object.assign(ticketBody, { [step.idField]: null, [step.nameField]: '' });
            emptyAbove = emptyAbove || step;
            continue;
        }
        if (emptyAbove) return `Select the ${emptyAbove.label} first.`;
        const area = byId.get(step.id);
        const kept = Boolean(existing?.[step.idField]) && String(existing[step.idField]) === step.id;
        if (!area || area.level !== step.level || String(area.parentId || '') !== String(parent?._id || '')) {
            return `Select a ${step.label} from the list${parent ? ` for ${parent.name}` : ''}.`;
        }
        if (area.status !== 'Active' && !kept) return `${step.label} ${area.name} is inactive. Select another one.`;
        Object.assign(ticketBody, { [step.idField]: area._id, [step.nameField]: area.name });
        parent = area;
    }
    return null;
};

// SLA hours of the standard priority tiers (the same as CSM Config's standard set). A priority of
// any other name gets Medium's.
const STANDARD_PRIORITIES = {
    low: { responseSlaHours: 24, resolutionSlaHours: 72, color: '#64748b' },
    medium: { responseSlaHours: 8, resolutionSlaHours: 48, color: '#3b82f6' },
    high: { responseSlaHours: 4, resolutionSlaHours: 24, color: '#f59e0b' },
    critical: { responseSlaHours: 1, resolutionSlaHours: 4, color: '#ef4444' }
};

/** The company's priority of this name (any case), added with the standard SLA hours if missing. */
const findOrCreatePriority = async (companyId, rawName) => {
    const name = String(rawName).trim();
    const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const existing = await Priority.findOne({ name: pattern, companyId });
    if (existing) return existing;
    const standard = STANDARD_PRIORITIES[name.toLowerCase()] || STANDARD_PRIORITIES.medium;
    return Priority.create({ name, companyId, ...standard });
};

exports.createTicket = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const ticketNo = await generateTicketNumber(companyId);

        // Fetch SLA times from priority. The manual register sends the priority by name when the
        // company has no priority of that name yet (a new company has none): it is added with the
        // ticket, with the standard SLA hours of that tier.
        let priority = null;
        if (req.body.priorityId && mongoose.Types.ObjectId.isValid(req.body.priorityId)) {
            priority = await Priority.findOne({ _id: req.body.priorityId, companyId });
        } else if (String(req.body.priorityName || '').trim()) {
            priority = await findOrCreatePriority(companyId, req.body.priorityName);
        }
        if (!priority) {
            return res.status(400).json({ message: 'Invalid priority selected' });
        }

        const now = new Date();
        const responseDue = new Date(now.getTime() + priority.responseSlaHours * 60 * 60 * 1000);
        const resolutionDue = new Date(now.getTime() + priority.resolutionSlaHours * 60 * 60 * 1000);
        const ticketBody = { ...req.body, priorityId: priority._id };
        delete ticketBody.priorityName;
        if (ticketBody.status === 'Closed') return res.status(403).json(CLOSE_VIA_SERVICE_VISIT);

        // The serial of the linked asset, for the sold-product check below.
        let targetSerialNo = (ticketBody.serialNumber || ticketBody.productSerialNo || '').trim();
        let targetAssetId = ticketBody.assetId || null;

        if (targetAssetId) {
            try {
                const Asset = require('../models/Asset');
                // The serial may be another branch's, sold to this branch's customer (Raise Ticket's lookup).
                const assetObj = await Asset.findById(targetAssetId).setOptions(CROSS_BRANCH).lean();
                if (assetObj && assetObj.serialNumber) {
                    if (!targetSerialNo) {
                        targetSerialNo = assetObj.serialNumber.trim();
                    }
                }
            } catch (err) {
                console.error('Error fetching the asset of the ticket:', err);
            }
        }

        // ── Requirement: Complaints / Tickets can ONLY be generated for SOLD products ──
        try {
            const Asset = require('../models/Asset');
            let linkedAsset = null;
            if (targetAssetId) {
                linkedAsset = await Asset.findById(targetAssetId).setOptions(CROSS_BRANCH);
            } else if (targetSerialNo) {
                const cleanSN = targetSerialNo.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                linkedAsset = await Asset.findOne({
                    companyId,
                    serialNumber: { $regex: new RegExp("^" + cleanSN + "$", "i") }
                }).setOptions(CROSS_BRANCH);
            }

            if (linkedAsset) {
                const hasCustomerInfo = Boolean(linkedAsset.customerId || linkedAsset.customerNameStr || linkedAsset.customerCode || linkedAsset.invoiceNumber);
                const isSoldStatus = linkedAsset.status === 'SOLD' || hasCustomerInfo;

                if (!isSoldStatus && linkedAsset.status === 'IN_STOCK' && !hasCustomerInfo) {
                    return res.status(400).json({
                        message: `Complaints or tickets can only be generated for SOLD products. The selected item (Serial No: "${linkedAsset.serialNumber}") is in status '${linkedAsset.status || 'IN_STOCK'}'.`
                    });
                }

                // If status was IN_STOCK but asset has customer/invoice details or ticket is being created, transition status to SOLD
                if (linkedAsset.status === 'IN_STOCK' && (hasCustomerInfo || ticketBody.customerId)) {
                    linkedAsset.status = 'SOLD';
                    if (!linkedAsset.customerId && ticketBody.customerId) {
                        linkedAsset.customerId = ticketBody.customerId;
                    }
                    await linkedAsset.save();
                }
            }
        } catch (err) {
            console.error('Error validating sold status for ticket creation:', err);
        }

        // Several tickets may be open on one serial at the same time (client, 2026-12-06): each is
        // scheduled, visited and closed on its own, whatever the other tickets of the serial are doing.

        // Clean empty string or invalid ObjectId values for optional ObjectId fields to avoid Cast to ObjectId errors
        const optionalObjectIdFields = ['contactId', 'contactDesignationId', 'productId', 'assetId', 'invoiceId', 'categoryId', 'typeId', 'problemId', 'assignedTeamId', 'assignedEngineerId', 'assignedSalespersonId'];
        for (const field of optionalObjectIdFields) {
            if (!ticketBody[field] || !mongoose.Types.ObjectId.isValid(ticketBody[field])) {
                ticketBody[field] = null;
            }
        }

        const complaintError = await applyComplaintFields(ticketBody, companyId);
        if (complaintError) return res.status(400).json({ message: complaintError });
        const discomError = await applyDiscomFields(ticketBody, companyId);
        if (discomError) return res.status(400).json({ message: discomError });

        // The pincode is mandatory, except on a ticket raised from Serial No Transfer (client, 2026-12-26).
        const cleanPincode = String(ticketBody.pincode || '').trim();
        const pincodeOptional = ticketBody.pincodeOptional === true;
        delete ticketBody.pincodeOptional;
        if (!cleanPincode && !pincodeOptional) {
            return res.status(400).json({ message: 'Pincode is a mandatory field' });
        }

        // Branch: the one picked on the form (checked against the user's branch access), else
        // the active branch. Every new ticket belongs to one branch.
        const requestedBranch = parseTicketBranch(ticketBody.branchId);
        let ticketBranchId = req.user?.activeBranchId || req.user?.branchId || null;
        if (requestedBranch.given) {
            if (requestedBranch.invalid) {
                return res.status(400).json({ message: 'Invalid branch selected' });
            }
            if (!(await canUseTicketBranch(req.user, requestedBranch.branchId))) {
                return res.status(403).json({ message: 'You do not have access to the selected branch.' });
            }
            ticketBranchId = requestedBranch.branchId;
        }

        if (ticketBody.isManual === true && ticketBranchId) {
            const branch = await Branch.findOne({ _id: ticketBranchId, companyId }).select('name').setOptions(CROSS_BRANCH).lean();
            const missing = needsAllTicketFields(branch) ? missingTicketFields(ticketBody) : [];
            if (missing.length && !(await raisedByIt(req.user))) {
                return res.status(400).json({ message: `Fill in all the mandatory fields for ${branch.name}: ${missing.join(', ')}.` });
            }
        }

        if (ticketBody.contactId) {
            // A contact of the ticket's branch (a ticket may be raised in another of the user's
            // branches, for a serial saved there).
            const contact = await CustomerContact.findOne({
                _id: ticketBody.contactId,
                customerId: ticketBody.customerId,
                companyId,
                ...(ticketBranchId ? { $or: [{ branchId: ticketBranchId }, { branchId: null }] } : {})
            }).setOptions(ticketBranchId ? CROSS_BRANCH : {}).populate('designationId', 'name').lean();

            if (!contact) {
                return res.status(400).json({ message: 'Invalid contact person selected' });
            }

            ticketBody.contactName = contact.contactName || '';
            ticketBody.contactDesignationId = contact.designationId?._id || null;
            ticketBody.contactDesignation = contact.designationId?.name || '';
            ticketBody.contactPhone = contact.mobileNo || '';
            ticketBody.contactEmail = contact.email || '';
        }
        PROTECTED_TICKET_FIELDS.forEach(field => delete ticketBody[field]);

        // The manual complaint register files complaints under a fixed category and type,
        // sent by name. The first complaint creates them, as part of logging it, so this
        // needs only the permission to log complaints (not CSM Config).
        const namedMasters = [
            ['categoryId', 'categoryName', require('../models/TicketCategory')],
            ['typeId', 'typeName', require('../models/TicketType')]
        ];
        for (const [idField, nameField, Model] of namedMasters) {
            const name = String(ticketBody[nameField] || '').trim();
            delete ticketBody[nameField];
            if (ticketBody[idField] || !name) continue;
            const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            const existing = await Model.findOne({ name: pattern, companyId }).select('_id').lean();
            ticketBody[idField] = existing ? existing._id : (await Model.create({ name, companyId }))._id;
        }

        const timelineEntry = {
            activityType: 'Created',
            description: `Ticket created via ${ticketBody.source || 'Web Portal'}`,
            performedBy: req.user?.id
        };

        const ticketData = {
            ...ticketBody,
            ticketNo,
            companyId,
            createdBy: req.user?.id,
            branchId: ticketBranchId,
            pincode: cleanPincode,
            assignedSalespersonId: null, // Stop salesperson auto-assignment
            // A new complaint is never assigned automatically (not by PIN code, territory or
            // location): it stays unassigned until someone picks the engineers on the ticket.
            assignedEngineerId: null,
            assignedEngineerIds: [],
            status: ticketBody.status && ticketBody.status !== 'Assigned' ? ticketBody.status : 'Open',
            slaResponseDue: responseDue,
            slaResolutionDue: resolutionDue,
            timeline: [timelineEntry]
        };

        const populatedTicket = await Ticket.create(ticketData);
        broadcastCrmUpdate('TICKET', 'CREATE', populatedTicket);
        res.status(201).json(populatedTicket);
    } catch (error) {
        console.error('Create ticket error:', error);
        res.status(500).json({ message: error.message || 'Error creating ticket' });
    }
};

const Engineer = require('../models/Engineer');

const isAdminOrManagerUser = (user) => {
    if (!user || !user.role) return false;
    const role = user.role.toLowerCase();
    return role === 'admin' || role === 'manager' || role === 'super_admin' || role === 'superadmin';
};

const { canUseBranch, listSelectableBranches } = require('../utils/branchScope');

const isTicketCreator = (user, ticket) => {
    const creatorId = ticket?.createdBy?._id?.toString() || ticket?.createdBy?.toString();
    return Boolean(creatorId && user?.id && creatorId === String(user.id));
};

/**
 * Whether the user may work with tickets of `branchId`. An older ticket with no branch yet may be
 * given one by anyone who can edit it.
 */
const canUseTicketBranch = async (user, branchId) => (
    branchId ? canUseBranch(user, String(branchId), user?.companyId?.toString()) : true
);

/** Reads the requested branch from a ticket payload: empty = not given, otherwise a branch id. */
const parseTicketBranch = (raw) => {
    if (raw === undefined || raw === null || raw === '') return { given: false };
    const id = String(raw._id || raw);
    if (!mongoose.Types.ObjectId.isValid(id)) return { given: true, invalid: true };
    return { given: true, branchId: id };
};

// Ownership, identity and history fields are maintained by the server only.
const PROTECTED_TICKET_FIELDS = ['_id', 'companyId', 'createdBy', 'ticketNo', 'createdAt', 'timeline', 'reassignmentHistory', 'comments'];

// A ticket is closed only by checking out its Service Visit with Close Ticket
// (serviceVisitController.checkOut), so every closure has a check-in, a visit report and a product
// photo. Raising, editing or changing the status of a ticket to Closed is refused with this answer.
const CLOSE_VIA_SERVICE_VISIT = {
    code: 'CLOSE_VIA_SERVICE_VISIT',
    message: 'A ticket can be closed only from its Service Visit: open Service Visits, check in to the visit and check out with Close Ticket.'
};

/**
 * A complaint is assigned to one engineer at a time. Reads the engineer from a payload's
 * assignedEngineerId / assignedEngineerIds: { engineerId } (null = unassigned), or
 * { error } when more than one engineer, or an invalid id, is sent.
 */
const readSingleEngineer = (body) => {
    const sent = [].concat(body.assignedEngineerIds ?? [], body.assignedEngineerId ?? []).filter(Boolean);
    const ids = [...new Set(sent.map(id => String(id._id || id)))];
    if (ids.length > 1) return { error: 'A complaint can be assigned to only one engineer.' };
    if (ids.length === 1 && !mongoose.Types.ObjectId.isValid(ids[0])) return { error: 'Invalid engineer selected' };
    return { engineerId: ids[0] || null };
};

const getEngineerForUser = async (user) => {
    if (!user || !user.email) return null;
    return await Engineer.findOne({
        email: user.email,
        companyId: user.companyId
    }).lean();
};

/**
 * Whether one of these engineers of a ticket is the user: by the login's email, or by the employee the
 * login is linked to. Many logins have another email than Employee Master, whose email the engineer
 * record carries (client, 2026-12-29: assigned tickets did not show for the assignee).
 */
const isOneOfEngineers = async (user, engineers) => {
    const ids = engineers.filter(Boolean).map((engineer) => String(engineer._id || engineer));
    if (!ids.length) return false;
    const byEmail = await getEngineerForUser(user);
    if (byEmail && ids.includes(String(byEmail._id))) return true;
    const login = await User.findOne({ _id: user?.id, companyId: user?.companyId }).select('employeeProfileId').lean();
    if (!login?.employeeProfileId) return false;
    return Boolean(await Engineer.exists({ _id: { $in: ids }, companyId: user.companyId, employeeId: login.employeeProfileId }));
};
const isAssignedEngineer = (user, ticket) => (
    isOneOfEngineers(user, [ticket.assignedEngineerId, ...(ticket.assignedEngineerIds || [])])
);

/**
 * Whether the user may open a ticket's details: admins and managers may open any ticket in
 * their company; everyone else only tickets assigned to their engineer record.
 */
const canViewTicketDetails = async (user, ticket) => {
    if (isAdminOrManagerUser(user)) return true;
    if (isTicketCreator(user, ticket)) return true;
    if (await isAssignedEngineer(user, ticket)) return true;
    // A senior sees the tickets of the people reporting to them (client, 2026-12-08), as listed
    // under My Team Tickets.
    return Boolean(ticket?._id) && isHierarchyTicket(user, ticket._id);
};
exports.canViewTicketDetails = canViewTicketDetails;
exports.applyDiscomFields = applyDiscomFields;

/**
 * Whether the user may edit a ticket: admins and managers, the user who raised it, and the
 * engineers it is assigned to (the existing support workflow). Everyone else is refused.
 */
const canEditTicket = async (user, ticket) => {
    if (isAdminOrManagerUser(user)) return true;
    if (isTicketCreator(user, ticket)) return true;
    return isAssignedEngineer(user, ticket);
};

/** Whether the user is of the IT department, by role or by the department in Employee Master. */
const raisedByIt = async (user) => {
    if (isItDepartment({ role: user?.role })) return true;
    const login = await User.findOne({ _id: user?.id, companyId: user?.companyId }).select('employeeProfileId').lean();
    if (!login?.employeeProfileId) return false;
    const employee = await EmployeeProfile.findOne({ _id: login.employeeProfileId, companyId: user.companyId }).select('department').setOptions(CROSS_BRANCH).lean();
    return isItDepartment({ department: employee?.department });
};

/** Branches the user may raise a ticket under, and whether the fields mandatory in a branch are optional for them. */
exports.getTicketBranchOptions = async (req, res) => {
    try {
        const [branches, fieldsOptional] = await Promise.all([
            listSelectableBranches(req.user, req.user?.companyId?.toString()),
            raisedByIt(req.user)
        ]);
        res.json({ branches, fieldsOptional });
    } catch (error) {
        console.error('Ticket branch options error:', error);
        res.status(500).json({ message: error.message || 'Error loading branches' });
    }
};

const EmployeeProfile = require('../models/EmployeeProfile');

// One request asks for the user's hierarchy several times (the register's MGR condition and its
// tabs, the dashboard's visibility filter and MGR condition); it reads every user and employee of
// the company, so it is read once per request user (req.user is one object per request).
const hierarchyByUser = new WeakMap();
const getHierarchyUserAndStaffIds = (user) => {
    if (!user || typeof user !== 'object') return loadHierarchyUserAndStaffIds(user);
    let pending = hierarchyByUser.get(user);
    if (!pending) {
        pending = loadHierarchyUserAndStaffIds(user);
        hierarchyByUser.set(user, pending);
        pending.catch(() => hierarchyByUser.delete(user));
    }
    return pending;
};

const loadHierarchyUserAndStaffIds = async (user) => {
    if (!user) {
        return {
            selfUserIds: [], selfEngineerIds: [], selfSalespersonIds: [],
            teamUserIds: [], teamEngineerIds: [], teamSalespersonIds: []
        };
    }

    const companyId = user.companyId;
    const currentUserIdStr = (user.id || user._id || '').toString();
    const currentUserEmail = (user.email || '').toLowerCase().trim();

    // The reporting tree spans branches (a supervisor often works in another branch than their
    // team), so employees are read from every branch; the tickets stay limited to the branch
    // selected in the header by the register's own query.
    const [allUsers, allEmployees] = await Promise.all([
        User.find({ companyId }).select('_id email reportsTo employeeProfileId').lean(),
        EmployeeProfile.find({ companyId }).setOptions({ bypassBranch: true }).select('_id email reportingTo secondaryReportingTo').lean()
    ]);
    const { userIds: teamUserIds, employeeIds: teamEmployeeIds, emails: teamEmails } = reportingTeamOf({
        userId: currentUserIdStr, email: currentUserEmail, users: allUsers, employees: allEmployees
    });

    const selfUserIds = [currentUserIdStr];
    const selfEmails = currentUserEmail ? [currentUserEmail] : [];
    // The login's own employee: its engineer record can have another email than the login.
    const selfEmployeeId = allUsers.find((u) => String(u._id) === currentUserIdStr)?.employeeProfileId;

    const Engineer = require('../models/Engineer');
    const Salesperson = require('../models/Salesperson');

    const [selfEngineers, selfSalespeople, teamEngineers, teamSalespeople] = await Promise.all([
        engineerIdsOfPerson(companyId, { email: currentUserEmail, employeeProfileId: selfEmployeeId }),
        selfEmails.length ? Salesperson.find({ companyId, email: { $in: selfEmails } }).select('_id').lean() : [],
        teamEmails.length || teamEmployeeIds.length
            ? Engineer.find({ companyId, $or: [{ email: { $in: teamEmails } }, { employeeId: { $in: teamEmployeeIds } }] }).select('_id').lean()
            : [],
        teamEmails.length ? Salesperson.find({ companyId, email: { $in: teamEmails } }).select('_id').lean() : []
    ]);

    return {
        selfUserIds,
        selfEngineerIds: selfEngineers,
        selfSalespersonIds: selfSalespeople.map(s => s._id),
        teamUserIds,
        teamEngineerIds: teamEngineers.map(e => e._id),
        teamSalespersonIds: teamSalespeople.map(s => s._id)
    };
};

/** The engineer records of a login: by its email, or by its employee (their emails can differ). */
const engineerIdsOfPerson = async (companyId, { email, employeeProfileId } = {}) => {
    const mail = String(email || '').toLowerCase().trim();
    const engineerOf = [
        ...(mail ? [{ email: mail }] : []),
        ...(employeeProfileId ? [{ employeeId: employeeProfileId }] : [])
    ];
    if (!engineerOf.length) return [];
    const Engineer = require('../models/Engineer');
    const engineers = await Engineer.find({ companyId, $or: engineerOf }).select('_id').lean();
    return engineers.map(e => e._id);
};
const ownEngineerIds = async (user) => {
    const person = await User.findOne({ _id: user?.id || user?._id, companyId: user?.companyId }).select('email employeeProfileId').lean();
    return engineerIdsOfPerson(user?.companyId, { email: person?.email || user?.email, employeeProfileId: person?.employeeProfileId });
};

/** A user's own tickets: raised by them, or assigned to their engineer or salesperson record. */
const personTicketConditions = async (companyId, userId) => {
    const person = await User.findOne({ _id: userId, companyId }).select('email employeeProfileId').lean();
    const email = String(person?.email || '').toLowerCase().trim();
    const Salesperson = require('../models/Salesperson');
    const [ids, salespeople] = await Promise.all([
        engineerIdsOfPerson(companyId, person || {}),
        email ? Salesperson.find({ companyId, email }).select('_id').lean() : []
    ]);
    const conditions = [{ createdBy: new mongoose.Types.ObjectId(userId) }];
    if (ids.length) {
        conditions.push({ assignedEngineerId: { $in: ids } }, { assignedEngineerIds: { $in: ids } });
    }
    if (salespeople.length) conditions.push({ assignedSalespersonId: { $in: salespeople.map(sp => sp._id) } });
    return conditions;
};

/**
 * GET /csm/tickets/team-members: the people who report to the user (directly or further down, main or
 * sub Reporting To), for My Team Tickets' Team Member filter. Users with a login only, by name.
 */
exports.getTeamMembers = async (req, res) => {
    try {
        const hierarchyInfo = await getHierarchyUserAndStaffIds(req.user);
        const { teamUserIds } = hierarchyInfo;
        if (!teamUserIds.length) return res.json({ members: [], branches: [] });
        const companyId = req.user.companyId;
        const [members, branchIds] = await Promise.all([
            User.find({ _id: { $in: teamUserIds }, companyId })
                .setOptions({ bypassBranch: true })
                .select('name email isActive')
                .sort({ name: 1 })
                .lean(),
            // The branches the team's tickets are in, for My Team Tickets' Branch filter.
            Ticket.distinct('branchId', { companyId, ...teamTicketCondition(hierarchyInfo) }).setOptions(CROSS_BRANCH),
        ]);
        const branches = await Branch.find({ _id: { $in: branchIds.filter(Boolean) }, companyId })
            .setOptions({ bypassTenant: true, bypassBranch: true })
            .select('name code')
            .sort({ name: 1 })
            .lean();
        res.json({
            members: members.map(m => ({ _id: m._id, name: m.name || m.email, email: m.email || '' })),
            branches: branches.map(b => ({ _id: b._id, name: b.name, code: b.code })),
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load your team', error: error.message });
    }
};

/** Tickets raised by or assigned to the user or anyone reporting to them. */
const hierarchyTicketCondition = (hierarchyInfo) => {
    const allUserObjIds = [...hierarchyInfo.selfUserIds, ...hierarchyInfo.teamUserIds].map(id => new mongoose.Types.ObjectId(id));
    const allEngIds = [...hierarchyInfo.selfEngineerIds, ...hierarchyInfo.teamEngineerIds];
    const allSalesIds = [...hierarchyInfo.selfSalespersonIds, ...hierarchyInfo.teamSalespersonIds];
    const visibilityOr = [{ createdBy: { $in: allUserObjIds } }];
    if (allEngIds.length > 0) {
        visibilityOr.push({ assignedEngineerId: { $in: allEngIds } });
        visibilityOr.push({ assignedEngineerIds: { $in: allEngIds } });
    }
    if (allSalesIds.length > 0) visibilityOr.push({ assignedSalespersonId: { $in: allSalesIds } });
    return { $or: visibilityOr };
};

/** Tickets raised by or assigned to anyone reporting to the user (My Team Tickets). */
const teamTicketCondition = (hierarchyInfo) => {
    const teamUserObjIds = hierarchyInfo.teamUserIds.map(id => new mongoose.Types.ObjectId(id));
    const teamOr = [];
    if (teamUserObjIds.length > 0) teamOr.push({ createdBy: { $in: teamUserObjIds } });
    if (hierarchyInfo.teamEngineerIds.length > 0) {
        teamOr.push({ assignedEngineerId: { $in: hierarchyInfo.teamEngineerIds } });
        teamOr.push({ assignedEngineerIds: { $in: hierarchyInfo.teamEngineerIds } });
    }
    if (hierarchyInfo.teamSalespersonIds.length > 0) {
        teamOr.push({ assignedSalespersonId: { $in: hierarchyInfo.teamSalespersonIds } });
    }
    // No one reports to the user: no team tickets.
    return teamOr.length > 0 ? { $or: teamOr } : { _id: null };
};

/** Tickets raised by or assigned to the user (My Tickets). */
const ownTicketCondition = (hierarchyInfo) => hierarchyTicketCondition({
    ...hierarchyInfo, teamUserIds: [], teamEngineerIds: [], teamSalespersonIds: []
});

/**
 * Tabs that list every branch, not only the one selected in the header: My Team Tickets, and My Tickets
 * unless one branch is picked in its Branch filter (?branchView=<id>). A ticket raised in another
 * branch and assigned to the user did not show for them (client, 2026-12-29).
 */
const listsEveryBranch = (query = {}) => {
    const tab = String(query.tab || '').toLowerCase().trim();
    const view = String(query.branchView || '').toLowerCase().trim();
    return tab === 'team' || (tab === 'my' && (!view || view === 'all'));
};

/** Whether a ticket, in any branch, was raised by or is assigned to the user or their team. */
const isHierarchyTicket = async (user, ticketId) => {
    const hierarchyInfo = await getHierarchyUserAndStaffIds(user);
    const found = await Ticket.exists({ _id: ticketId, companyId: user?.companyId, ...hierarchyTicketCondition(hierarchyInfo) })
        .setOptions(CROSS_BRANCH);
    return Boolean(found);
};

/**
 * The tickets the user sees in the register: null for admins and managers (every ticket),
 * otherwise a filter for those raised by or assigned to them or their team.
 */
exports.getVisibleTicketsFilter = async (user) => (
    isAdminOrManagerUser(user) ? null : hierarchyTicketCondition(await getHierarchyUserAndStaffIds(user))
);

/**
 * The visits the user is the engineer of: all that the Service Visits screen lists, for admins and
 * managers too (client, 2026-12-29: a senior saw the whole team's visits there).
 */
exports.getOwnVisitsCondition = async (user) => ({ engineerId: { $in: await ownEngineerIds(user) } });

/**
 * The service visits the user may open (a ticket's visits, the dashboards, Visit Planner, a visit's check-in, check-out
 * and reschedule): null for admins and managers (every visit of the branch), otherwise the visits of
 * the tickets they see in the register (raised by or assigned to them or anyone reporting to them),
 * and the visits whose engineer is they or one of their team (client, 2026-12-16: an employee saw
 * every visit of the branch).
 */
exports.getVisibleVisitsCondition = async (user) => {
    if (isAdminOrManagerUser(user)) return null;
    const [hierarchyInfo, ownIds] = await Promise.all([getHierarchyUserAndStaffIds(user), ownEngineerIds(user)]);
    const ticketIds = await Ticket.find({ companyId: user?.companyId, ...hierarchyTicketCondition(hierarchyInfo) })
        .setOptions(CROSS_BRANCH)
        .distinct('_id');
    const engineerIds = [...new Map(
        [...hierarchyInfo.selfEngineerIds, ...ownIds, ...hierarchyInfo.teamEngineerIds].map((id) => [String(id), id])
    ).values()];
    return {
        $or: [
            { ticketId: { $in: ticketIds } },
            ...(engineerIds.length ? [{ engineerId: { $in: engineerIds } }] : [])
        ]
    };
};

/**
 * MGR access (Authorization > MGR Access) on the Customer Service dashboards, register, ticket
 * details and visits: a user limited to some MGR values sees the tickets of those products, plus,
 * whatever the product, the tickets raised by or assigned to them or anyone reporting to them (their
 * own work never disappears, and a reporting manager sees all tickets of their team: client,
 * 2026-12-14). null when the user is not limited.
 */
exports.getTicketMgrCondition = async (req) => {
    const access = await mgrAccessCondition(req);
    if (!access) return null;
    return { $or: [access, ...hierarchyTicketCondition(await getHierarchyUserAndStaffIds(req.user)).$or] };
};

// What the Tickets Register shows of each ticket.
const populateTicketList = (query) => query
    .populate({ path: 'customerId', select: 'customerName companyName email mobile', options: CROSS_BRANCH })
    .populate('contactDesignationId', 'name')
    .populate('categoryId', 'name')
    .populate('typeId', 'name')
    .populate('priorityId', 'name color')
    .populate('assignedTeamId', 'name')
    .populate('assignedEngineerId', 'name email mobile')
    .populate('assignedEngineerIds', 'name email mobile status')
    .populate('productId', 'productName productCode')
    .populate({ path: 'assetId', select: 'serialNumber', options: CROSS_BRANCH })
    .populate('invoiceId', 'voucherNumber invoiceNumber')
    .populate('assignedSalespersonId', 'name email mobile')
    // The register's Created By column; the creator may work in another branch.
    .populate({ path: 'createdBy', select: 'name', options: CROSS_BRANCH })
    .populate('branchId', 'name code branchPrefix');

// Status sorts in the order a ticket moves through, not alphabetically.
const TICKET_STATUS_ORDER = ['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Escalated', 'Resolved', 'Closed', 'Cancelled'];
const NOT_PENDING_STATUSES = ['Resolved', 'Closed', 'Cancelled'];

// The register's sortable columns other than Created On (which sorts in the database): the ticket
// fields each needs and the value it sorts by, as the column shows it. An empty value goes last.
const TICKET_LIST_SORTS = {
    ticketNo: { select: 'ticketNo', value: (t) => t.ticketNo },
    status: { select: 'status', value: (t) => TICKET_STATUS_ORDER.indexOf(t.status) },
    // Most urgent (shortest resolution SLA) first when ascending.
    priority: {
        select: 'priorityId',
        populate: { path: 'priorityId', select: 'name resolutionSlaHours' },
        value: (t) => (t.priorityId ? (t.priorityId.resolutionSlaHours ?? Number.MAX_SAFE_INTEGER) : null),
    },
    customer: {
        select: 'customerId',
        populate: { path: 'customerId', select: 'customerName', options: CROSS_BRANCH },
        value: (t) => t.customerId?.customerName,
    },
    subject: { select: 'issueTitle', value: (t) => t.issueTitle },
    productName: {
        select: 'productId manualProductName',
        populate: { path: 'productId', select: 'productName' },
        value: (t) => t.productId?.productName || t.manualProductName,
    },
    serialNo: {
        select: 'assetId serialNumber',
        populate: { path: 'assetId', select: 'serialNumber', options: CROSS_BRANCH },
        value: (t) => t.assetId?.serialNumber || t.serialNumber,
    },
    // Unassigned tickets go last.
    assignedTo: {
        select: 'assignedEngineerId assignedEngineerIds',
        populate: [{ path: 'assignedEngineerId', select: 'name' }, { path: 'assignedEngineerIds', select: 'name' }],
        value: (t) => t.assignedEngineerId?.name || t.assignedEngineerIds?.find((e) => e?.name)?.name,
    },
    createdBy: {
        select: 'createdBy',
        populate: { path: 'createdBy', select: 'name', options: CROSS_BRANCH },
        value: (t) => t.createdBy?.name,
    },
    // Days pending: fewest first when ascending; resolved, closed and cancelled tickets are not pending.
    pending: {
        select: 'status',
        value: (t) => (NOT_PENDING_STATUSES.includes(t.status) || !t.createdAt ? null : -new Date(t.createdAt).getTime()),
    },
};

// The ids of the rows in column order; equal values keep newest first.
const sortTicketRows = (rows, valueOf, order) => rows
    .map((t) => {
        const value = valueOf(t);
        return { id: t._id, value, empty: value === null || value === undefined || value === '', createdAt: new Date(t.createdAt || 0).getTime() };
    })
    .sort((a, b) => {
        if (a.empty !== b.empty) return a.empty ? 1 : -1;
        let compared = 0;
        if (!a.empty) {
            compared = typeof a.value === 'number' && typeof b.value === 'number'
                ? a.value - b.value
                : String(a.value).localeCompare(String(b.value), 'en', { numeric: true, sensitivity: 'base' });
        }
        return compared * order || b.createdAt - a.createdAt;
    })
    .map((row) => row.id);

// My Team Tickets lists the juniors' tickets of every branch, not only the branch selected in the
// header (client, 2026-12-08: a senior often works in another branch than their team); the team
// condition keeps it to their tickets. The other tabs stay on the header's branch (or ?branchView).
exports.getTickets = (req, res) => {
    if (listsEveryBranch(req.query)) {
        return tenantStorage.run({ ...tenantStorage.getStore(), bypassBranch: true }, () => listTickets(req, res));
    }
    return listTickets(req, res);
};

const NOT_IN_PROCESS = ['Closed', 'Cancelled', 'Resolved'];
const STATUS_GROUPS = {
    open_tickets: { status: { $nin: NOT_IN_PROCESS } },
    'Open Tickets': { status: { $nin: NOT_IN_PROCESS } },
    closed_tickets: { status: { $in: ['Resolved', 'Closed'] } },
};

/**
 * The Status filter of the register (?status=), several at once separated by commas (client,
 * 2026-12-16): "Open Tickets (In Process)" and "Closed Tickets" groups and single statuses, a ticket
 * matching any of them. null for all statuses.
 */
const statusCondition = (raw) => {
    const picked = [...new Set(String(raw || '').split(',').map((value) => value.trim()).filter(Boolean))];
    if (!picked.length || picked.includes('all')) return null;
    const statuses = picked.filter((value) => !STATUS_GROUPS[value]);
    const conditions = [
        ...picked.filter((value) => STATUS_GROUPS[value]).map((value) => STATUS_GROUPS[value]),
        ...(statuses.length ? [{ status: statuses.length === 1 ? statuses[0] : { $in: statuses } }] : []),
    ];
    return conditions.length === 1 ? conditions[0] : { $or: conditions };
};
exports.statusCondition = statusCondition;

/**
 * The Date filter of the register (?createdFrom= and ?createdTo=, YYYY-MM-DD; client, 2026-12-29):
 * tickets raised from the start of the first day to the end of the last, in India. null when neither
 * is given, { error } for a date that does not exist.
 */
const createdDateCondition = ({ createdFrom, createdTo } = {}) => {
    const startOf = (value) => {
        const text = String(value || '').trim();
        if (!text) return null;
        const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00.000Z`) : new Date(NaN);
        if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) return undefined;
        return new Date(`${text}T00:00:00.000+05:30`);
    };
    const from = startOf(createdFrom);
    const to = startOf(createdTo);
    if (from === undefined || to === undefined) return { error: 'Select a valid date.' };
    if (from && to && from > to) return { error: 'From date cannot be later than To date.' };
    if (!from && !to) return null;
    return {
        condition: { createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: new Date(to.getTime() + 86400000) } : {}) } }
    };
};
exports.createdDateCondition = createdDateCondition;

const listTickets = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const filter = { companyId };
        const createdDates = createdDateCondition(req.query);
        if (createdDates?.error) return res.status(400).json({ message: createdDates.error });

        if (req.query.customerId) filter.customerId = req.query.customerId;
        const pickedStatus = statusCondition(req.query.status);
        if (pickedStatus?.status) filter.status = pickedStatus.status;
        if (req.query.priorityId) filter.priorityId = req.query.priorityId;
        if (req.query.unassigned === 'true') {
            filter.assignedEngineerId = null;
            // Same tickets as the dashboard's Unassigned card: still open, nobody assigned.
            if (!pickedStatus && !filter.status) {
                filter.status = { $nin: ['Resolved', 'Closed', 'Cancelled'] };
            }
        }
        if (req.query.createdOn === 'today') {
            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            filter.createdAt = { $gte: startOfToday };
        } else if (req.query.createdOn === 'yesterday') {
            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            const startOfYesterday = new Date(startOfToday);
            startOfYesterday.setDate(startOfYesterday.getDate() - 1);
            filter.createdAt = { $gte: startOfYesterday, $lt: startOfToday };
        }
        if (req.query.slaBreached === 'true') {
            filter.slaResolutionDue = { $lt: new Date() };
            if (!pickedStatus && !filter.status) {
                filter.status = { $nin: ['Closed', 'Cancelled'] };
            }
        }
        if (req.query.resolvedOn === 'today' || req.query.resolvedOn === 'yesterday') {
            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            if (req.query.resolvedOn === 'today') {
                filter.resolvedAt = { $gte: startOfToday };
            } else {
                const startOfYesterday = new Date(startOfToday);
                startOfYesterday.setDate(startOfYesterday.getDate() - 1);
                filter.resolvedAt = { $gte: startOfYesterday, $lt: startOfToday };
            }
            if (!pickedStatus && !filter.status) {
                filter.status = { $in: ['Resolved', 'Closed'] };
            }
        }

        // The register lists the tickets of the branch selected in the header (models/Ticket.js), or
        // of the Analytics card that opened it (routes: withBranchView), further limited by the
        // my/team/all hierarchy rules below.
        // Independent reads, in parallel rather than one round trip after another.
        const [mgrCondition, mgr1Condition, hierarchyInfo] = await Promise.all([
            exports.getTicketMgrCondition(req),
            mgr1FilterCondition(req.query.mgr1),
            getHierarchyUserAndStaffIds(req.user)
        ]);
        const andConditions = [];
        // Several status groups picked: a ticket of any of them.
        if (pickedStatus?.$or) andConditions.push(pickedStatus);
        if (mgrCondition) andConditions.push(mgrCondition);
        if (mgr1Condition) andConditions.push(mgr1Condition);
        if (createdDates) andConditions.push(createdDates.condition);

        // Cascading Reporting Hierarchy & Ticket Visibility Filter
        const tab = (req.query.tab || '').toLowerCase().trim();

        if (tab === 'my') {
            andConditions.push(ownTicketCondition(hierarchyInfo));
        } else if (tab === 'team') {
            // ?teamMember=<user id>: one person of the team (My Team Tickets' Team Member filter,
            // client 2026-12-07): the tickets they raised or are assigned to. Only someone in the
            // user's own team can be picked.
            const teamMember = String(req.query.teamMember || '').trim();
            if (teamMember) {
                if (!hierarchyInfo.teamUserIds.includes(teamMember)) {
                    return res.status(403).json({ message: 'This person is not in your team.' });
                }
                andConditions.push({ $or: await personTicketConditions(companyId, teamMember) });
            }
            andConditions.push(teamTicketCondition(hierarchyInfo));
            // The team's tickets come from every branch (getTickets); ?teamBranch=<id> keeps one.
            const teamBranch = String(req.query.teamBranch || '').trim();
            if (teamBranch) {
                if (!mongoose.Types.ObjectId.isValid(teamBranch)) {
                    return res.status(400).json({ message: 'Invalid branch.' });
                }
                filter.branchId = new mongoose.Types.ObjectId(teamBranch);
            }
        } else if (tab === 'all') {
            if (!isAdminOrManagerUser(req.user)) {
                andConditions.push(hierarchyTicketCondition(hierarchyInfo));
            } else if (req.query.assignedEngineerId) {
                filter.$or = [
                    { assignedEngineerId: req.query.assignedEngineerId },
                    { assignedEngineerIds: req.query.assignedEngineerId }
                ];
            }
        } else {
            // Default handling when no tab specified
            if (!isAdminOrManagerUser(req.user)) {
                andConditions.push(hierarchyTicketCondition(hierarchyInfo));
            } else if (req.query.assignedEngineerId) {
                filter.$or = [
                    { assignedEngineerId: req.query.assignedEngineerId },
                    { assignedEngineerIds: req.query.assignedEngineerId }
                ];
            }
        }

        if (req.query.isManual === 'true') {
            andConditions.push({
                $or: [
                    { isManual: true },
                    { manualInvoiceNo: { $exists: true, $ne: '' } },
                    { description: /--- Uploaded Images ---/ }
                ]
            });
        } else if (req.query.isManual === 'false') {
            andConditions.push({
                isManual: { $ne: true },
                manualInvoiceNo: { $in: [null, ''] },
                $or: [
                    { description: { $exists: false } },
                    { description: null },
                    { description: '' },
                    { description: { $not: /--- Uploaded Images ---/ } }
                ]
            });
        }

        const search = String(req.query.search || '').trim();
        if (search) {
            const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

            // Columns shown in the register live on related collections, so resolve
            // the matching ids first and search the ticket by reference as well.
            const Asset = require('../models/Asset');
            const Voucher = require('../models/Voucher');
            const Engineer = require('../models/Engineer');
            const Product = require('../models/Product');
            const Salesperson = require('../models/Salesperson');

            const [customerIds, assetIds, invoiceIds, engineerIds, productIds, salespersonIds, contactIds, creatorIds] = await Promise.all([
                Customer.find({ companyId, $or: [{ customerName: regex }, { companyName: regex }, { mobile: regex }, { email: regex }] }).setOptions({ bypassBranch: true }).distinct('_id'),
                Asset.find({ companyId, serialNumber: regex }).setOptions({ bypassBranch: true }).distinct('_id'),
                Voucher.find({ companyId, $or: [{ voucherNumber: regex }, { invoiceNumber: regex }] }).distinct('_id'),
                Engineer.find({ companyId, $or: [{ name: regex }, { email: regex }] }).distinct('_id'),
                Product.find({ companyId, $or: [{ productName: regex }, { productCode: regex }] }).distinct('_id'),
                Salesperson.find({ companyId, name: regex }).distinct('_id'),
                CustomerContact.find({ companyId, $or: [{ contactName: regex }, { mobileNo: regex }, { email: regex }] }).setOptions({ bypassBranch: true }).distinct('_id'),
                User.find({ companyId, name: regex }).setOptions({ bypassBranch: true }).distinct('_id')
            ]);

            andConditions.push({
                $or: [
                    // Sr. No. / Ticket No.
                    { ticketNo: regex },
                    // Subject
                    { issueTitle: regex },
                    { problemName: regex },
                    { complaintType: regex },
                    { complaintDetail: regex },
                    { complaintCategory: regex },
                    // Customer & contact
                    { contactName: regex },
                    { contactPhone: regex },
                    { contactAlternatePhone: regex },
                    { contactEmail: regex },
                    { pincode: regex },
                    { customerId: { $in: customerIds } },
                    { contactId: { $in: contactIds } },
                    // Invoice no.
                    { manualInvoiceNo: regex },
                    { invoiceId: { $in: invoiceIds } },
                    // Product no. / serial no.
                    { serialNumber: regex },
                    { manualProductName: regex },
                    { assetId: { $in: assetIds } },
                    { productId: { $in: productIds } },
                    // Engineer
                    { assignedEngineerId: { $in: engineerIds } },
                    { assignedEngineerIds: { $in: engineerIds } },
                    { assignedSalespersonId: { $in: salespersonIds } },
                    // Created By
                    { createdBy: { $in: creatorIds } }
                ]
            });
        }

        if (andConditions.length > 0) {
            filter.$and = andConditions;
        }

        const page = Math.max(1, Number(req.query.page || 1));
        const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
        const skip = (page - 1) * limit;

        // ?sortBy=<column>&sortOrder=asc|desc: the register's column headings (client, 2026-12-08).
        // Newest first unless asked otherwise.
        const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
        const columnSort = TICKET_LIST_SORTS[req.query.sortBy];
        let tickets;
        let total;
        if (!columnSort) {
            [tickets, total] = await Promise.all([
                populateTicketList(Ticket.find(filter))
                    .sort({ createdAt: req.query.sortBy === 'createdAt' ? sortOrder : -1, _id: -1 })
                    .skip(skip)
                    .limit(limit)
                    .lean(),
                Ticket.countDocuments(filter)
            ]);
        } else {
            // The other columns show a related name (customer, product, priority, creator) or have an
            // order of their own (status, days pending): every matching ticket's value is read and
            // sorted here, then only the page asked for is loaded in full.
            let valuesQuery = Ticket.find(filter).select(`_id createdAt ${columnSort.select}`);
            if (columnSort.populate) valuesQuery = valuesQuery.populate(columnSort.populate);
            const rows = await valuesQuery.lean();
            const pageIds = sortTicketRows(rows, columnSort.value, sortOrder).slice(skip, skip + limit);
            const pageTickets = pageIds.length
                ? await populateTicketList(Ticket.find({ companyId, _id: { $in: pageIds } })).lean()
                : [];
            const byId = new Map(pageTickets.map((t) => [String(t._id), t]));
            tickets = pageIds.map((id) => byId.get(String(id))).filter(Boolean);
            total = rows.length;
        }

        res.json({
            data: tickets,
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit) || 1
            }
        });
    } catch (error) {
        console.error('Get tickets error:', error);
        res.status(500).json({ message: error.message || 'Error fetching tickets' });
    }
};

exports.getTicketById = async (req, res) => {
    try {
        if (req.params.id === 'customers') {
            return exports.getTicketCustomers(req, res);
        }
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid ticket ID format' });
        }
        const mgrCondition = await exports.getTicketMgrCondition(req);
        const ticketFilter = { _id: req.params.id, companyId: req.user?.companyId, ...mgrCondition };
        const findTicketDetails = () => Ticket.findOne(ticketFilter)
            .populate({ path: 'customerId', options: CROSS_BRANCH })
            .populate({ path: 'contactId', options: CROSS_BRANCH })
            .populate('contactDesignationId')
            .populate('productId')
            .populate({ path: 'assetId', options: CROSS_BRANCH })
            .populate('invoiceId')
            .populate('categoryId')
            .populate('typeId')
            .populate('priorityId')
            .populate('assignedTeamId')
            .populate('assignedEngineerId', 'name email mobile status')
            .populate('assignedEngineerIds', 'name email mobile status')
            .populate('assignedSalespersonId')
            .populate('timeline.performedBy', 'name email role')
            .populate({ path: 'branchId', select: 'name code branchPrefix', options: { bypassTenant: true } })
            .lean();
        let ticket = await findTicketDetails();
        // A ticket of a branch the user cannot work in, raised by or assigned to them or their team
        // (My Team Tickets lists every branch, client 2026-12-08): shown to look at only.
        let viewOnly = false;

        if (!ticket) {
            // A ticket of another branch the user works in: say where it is, and the ticket page switches
            // to that branch and opens it (client, 2026-12-26).
            const elsewhere = await Ticket.findOne(ticketFilter)
                .select('branchId')
                .populate({ path: 'branchId', select: 'name', options: { bypassTenant: true } })
                .setOptions(CROSS_BRANCH)
                .lean();
            const usable = elsewhere?.branchId && await canUseTicketBranch(req.user, elsewhere.branchId._id);
            if (elsewhere && !usable && await isHierarchyTicket(req.user, elsewhere._id)) {
                // exec() inside run(): a query left to run when awaited would run outside this context.
                ticket = await tenantStorage.run({ ...tenantStorage.getStore(), bypassBranch: true }, () => findTicketDetails().exec());
                viewOnly = Boolean(ticket);
            }
            if (!ticket) {
                if (usable) {
                    return res.status(404).json({
                        code: 'TICKET_IN_OTHER_BRANCH',
                        branch: { _id: elsewhere.branchId._id, name: elsewhere.branchId.name },
                        message: `This ticket belongs to ${elsewhere.branchId.name}. Switch to that branch at the top of the screen to open it.`
                    });
                }
                return res.status(404).json({ message: 'Ticket not found' });
            }
        }

        if (!viewOnly && !(await canViewTicketDetails(req.user, ticket))) {
            return res.status(403).json({ message: 'Access denied: You can only view complaints assigned to you.' });
        }

        // Lets the UI show Edit / branch controls; the server re-checks on every update.
        const canEdit = !viewOnly && await canEditTicket(req.user, ticket);
        const currentBranchId = ticket.branchId?._id?.toString() || null;
        ticket.permissions = {
            canEdit,
            canChangeBranch: canEdit && (await canUseTicketBranch(req.user, currentBranchId)),
            viewOnly,
        };
        // Creator name for display; looked up after the ownership checks, which use the raw id.
        if (ticket.createdBy) {
            const creator = await User.findById(ticket.createdBy).select('name email').setOptions({ bypassBranch: true }).lean();
            ticket.createdBy = creator || { _id: ticket.createdBy };
        }

        res.json(ticket);
    } catch (error) {
        console.error('Get ticket details error:', error);
        res.status(500).json({ message: error.message || 'Error fetching ticket' });
    }
};

exports.updateTicket = async (req, res) => {
    try {
        const ticketBody = { ...req.body };
        const companyId = req.user?.companyId;

        const existingTicket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!existingTicket) return res.status(404).json({ message: 'Ticket not found' });

        if (!(await canEditTicket(req.user, existingTicket))) {
            return res.status(403).json({ message: 'Access denied: You can only edit tickets you raised or that are assigned to you.' });
        }

        // The creator, company, ticket number and history cannot be changed through this API.
        PROTECTED_TICKET_FIELDS.forEach(field => delete ticketBody[field]);
        // Nor can it close the ticket: that is the Service Visit's, which also sets the closing time.
        delete ticketBody.closedAt;
        if (ticketBody.status === 'Closed' && existingTicket.status !== 'Closed') {
            return res.status(403).json(CLOSE_VIA_SERVICE_VISIT);
        }

        // Branch change: the user needs access to both the current and the new branch.
        const timelineEntries = [];
        const requestedBranch = parseTicketBranch(ticketBody.branchId);
        delete ticketBody.branchId;
        const previousBranchId = existingTicket.branchId ? existingTicket.branchId.toString() : null;
        if (requestedBranch.given && requestedBranch.invalid) {
            return res.status(400).json({ message: 'Invalid branch selected' });
        }
        if (requestedBranch.given && requestedBranch.branchId !== previousBranchId) {
            const [mayLeave, mayEnter] = await Promise.all([
                canUseTicketBranch(req.user, previousBranchId),
                canUseTicketBranch(req.user, requestedBranch.branchId),
            ]);
            if (!mayLeave || !mayEnter) {
                return res.status(403).json({
                    code: 'TICKET_BRANCH_CHANGE_DENIED',
                    message: !mayLeave
                        ? 'You do not have permission to move this ticket out of its current branch.'
                        : 'You do not have access to the selected branch.'
                });
            }
            const Branch = require('../models/Branch');
            const branchDocs = await Branch.find({ _id: { $in: [previousBranchId, requestedBranch.branchId].filter(Boolean) } })
                .select('name').setOptions({ bypassTenant: true }).lean();
            const branchName = (id) => (id ? (branchDocs.find(b => b._id.toString() === id)?.name || id) : 'No Branch');
            ticketBody.branchId = requestedBranch.branchId;
            timelineEntries.push({
                activityType: 'BranchChanged',
                description: `Branch changed from ${branchName(previousBranchId)} to ${branchName(requestedBranch.branchId)} by ${req.user?.name || 'user'}`,
                performedBy: mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null,
                createdAt: new Date()
            });
        }

        // Priority change (e.g. from the tickets list): the priority must be the company's, the SLA
        // deadlines follow the new priority from when the ticket was raised, and the timeline records it.
        if (ticketBody.priorityId !== undefined) {
            const previousPriorityId = existingTicket.priorityId ? existingTicket.priorityId.toString() : null;
            if (!ticketBody.priorityId || String(ticketBody.priorityId) === previousPriorityId) {
                delete ticketBody.priorityId;
            } else {
                if (!mongoose.Types.ObjectId.isValid(ticketBody.priorityId)) {
                    return res.status(400).json({ message: 'Invalid priority selected' });
                }
                const [priority, previous] = await Promise.all([
                    Priority.findOne({ _id: ticketBody.priorityId, companyId }).lean(),
                    previousPriorityId ? Priority.findById(previousPriorityId).select('name').lean() : null,
                ]);
                if (!priority) return res.status(400).json({ message: 'Invalid priority selected' });
                ticketBody.priorityId = priority._id;
                const raisedAt = existingTicket.createdAt ? new Date(existingTicket.createdAt).getTime() : Date.now();
                if (priority.responseSlaHours != null) ticketBody.slaResponseDue = new Date(raisedAt + priority.responseSlaHours * 3600 * 1000);
                if (priority.resolutionSlaHours != null) ticketBody.slaResolutionDue = new Date(raisedAt + priority.resolutionSlaHours * 3600 * 1000);
                timelineEntries.push({
                    activityType: 'PriorityChanged',
                    description: `Priority changed from ${previous?.name || 'none'} to ${priority.name} by ${req.user?.name || 'user'}`,
                    performedBy: mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null,
                    createdAt: new Date()
                });
            }
        }

        // An unchanged PIN code is left out of the update.
        if (ticketBody.pincode !== undefined && String(ticketBody.pincode || '').trim() === String(existingTicket.pincode || '').trim()) {
            delete ticketBody.pincode;
        }

        const optionalObjectIdFields = ['contactId', 'contactDesignationId', 'productId', 'assetId', 'invoiceId', 'categoryId', 'typeId', 'problemId', 'assignedTeamId', 'assignedEngineerId', 'assignedSalespersonId'];
        for (const field of optionalObjectIdFields) {
            if (ticketBody[field] !== undefined && (!ticketBody[field] || !mongoose.Types.ObjectId.isValid(ticketBody[field]))) {
                ticketBody[field] = null;
            }
        }

        const complaintError = await applyComplaintFields(ticketBody, companyId, existingTicket);
        if (complaintError) return res.status(400).json({ message: complaintError });
        const discomError = await applyDiscomFields(ticketBody, companyId, existingTicket);
        if (discomError) return res.status(400).json({ message: discomError });

        // Contact person is optional: a selected contact refreshes the stored details,
        // clearing it removes them.
        if (ticketBody.contactId !== undefined) {
            if (ticketBody.contactId) {
                const contact = await CustomerContact.findOne({
                    _id: ticketBody.contactId,
                    customerId: ticketBody.customerId || existingTicket.customerId,
                    companyId
                }).setOptions(CROSS_BRANCH).populate('designationId', 'name').lean();
                if (!contact) {
                    return res.status(400).json({ message: 'Invalid contact person selected' });
                }
                ticketBody.contactName = contact.contactName || '';
                ticketBody.contactDesignationId = contact.designationId?._id || null;
                ticketBody.contactDesignation = contact.designationId?.name || '';
                ticketBody.contactPhone = contact.mobileNo || '';
                ticketBody.contactEmail = contact.email || '';
            } else {
                Object.assign(ticketBody, { contactName: '', contactDesignationId: null, contactDesignation: '', contactPhone: '', contactEmail: '' });
            }
        }

        if (ticketBody.assignedEngineerIds !== undefined || ticketBody.assignedEngineerId !== undefined) {
            const { engineerId, error } = readSingleEngineer(ticketBody);
            if (error) return res.status(400).json({ message: error });
            ticketBody.assignedEngineerId = engineerId;
            ticketBody.assignedEngineerIds = engineerId ? [engineerId] : [];
        }

        // Validate the pincode if provided. Changing it never changes who is assigned.
        if (ticketBody.pincode !== undefined) {
            if (!ticketBody.pincode || !String(ticketBody.pincode).trim()) {
                return res.status(400).json({ message: 'Pincode is a mandatory field' });
            }
            ticketBody.pincode = String(ticketBody.pincode).trim();
        }

        const update = timelineEntries.length
            ? { $set: ticketBody, $push: { timeline: { $each: timelineEntries } } }
            : { $set: ticketBody };
        const ticket = await Ticket.findOneAndUpdate(
            { _id: req.params.id, companyId },
            update,
            { new: true, runValidators: true }
        );
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        // Records that hang off the ticket live in the ticket's branch; keep them
        // together when the ticket is moved to another branch.
        const previousBranch = existingTicket.branchId ? existingTicket.branchId.toString() : null;
        const nextBranch = ticket.branchId ? ticket.branchId.toString() : null;
        if (ticketBody.branchId !== undefined && previousBranch !== nextBranch) {
            const ServiceVisit = require('../models/ServiceVisit');
            const CSMRcaReport = require('../models/CSMRcaReport');
            await Promise.all([
                ServiceVisit.updateMany({ ticketId: ticket._id, companyId }, { $set: { branchId: ticket.branchId || null } }).setOptions({ bypassBranch: true }),
                CSMRcaReport.updateMany({ ticketNo: ticket.ticketNo, companyId }, { $set: { branchId: ticket.branchId || null } }),
            ]);
        }

        sendTicketAssignedEmail({ ticket, previousEngineerId: existingTicket.assignedEngineerId, assignedBy: req.user?.name });
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

exports.assignTicket = async (req, res) => {
    try {
        const { assignedTeamId } = req.body;
        const companyId = req.user?.companyId;

        const { engineerId, error } = readSingleEngineer(req.body);
        if (error) return res.status(400).json({ message: error });

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        const Engineer = require('../models/Engineer');
        if (engineerId && !(await Engineer.exists({ _id: engineerId, companyId }))) {
            return res.status(400).json({ message: 'Selected engineer not found' });
        }

        const validEngIds = engineerId ? [engineerId] : [];
        const oldPrimaryEngineerId = ticket.assignedEngineerId;

        ticket.assignedTeamId = assignedTeamId || null;
        ticket.assignedEngineerIds = validEngIds;
        ticket.assignedEngineerId = validEngIds.length > 0 ? validEngIds[0] : null;
        
        if (ticket.status === 'Open' && (assignedTeamId || validEngIds.length > 0)) {
            ticket.status = 'Assigned';
        }

        let desc = 'Ticket assignment updated';
        let assignedEngNames = [];
        if (validEngIds.length > 0) {
            const engs = await Engineer.find({ _id: { $in: validEngIds } }).select('name').lean();
            assignedEngNames = engs.map(e => e.name);
            desc = `Ticket assigned to engineer(s): ${assignedEngNames.join(', ')}`;
        } else if (assignedTeamId) {
            desc = `Ticket assigned to team`;
        }

        // Record history if primary engineer changed
        const newPrimaryEngineerId = ticket.assignedEngineerId;
        if (newPrimaryEngineerId && String(oldPrimaryEngineerId || '') !== String(newPrimaryEngineerId)) {
            let oldEngineerName = 'Unassigned';
            if (oldPrimaryEngineerId) {
                const oldEng = await Engineer.findById(oldPrimaryEngineerId).select('name').lean();
                if (oldEng) oldEngineerName = oldEng.name;
            }
            const primaryEng = await Engineer.findById(newPrimaryEngineerId).select('name').lean();
            const validUserId = mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null;
            ticket.reassignmentHistory.push({
                fromEngineerId: oldPrimaryEngineerId || null,
                fromEngineerName: oldEngineerName,
                toEngineerId: newPrimaryEngineerId,
                toEngineerName: primaryEng?.name || 'Assigned Engineer',
                reason: 'Workload',
                notes: `Assigned engineer list updated (${assignedEngNames.join(', ')})`,
                reassignedBy: validUserId,
                reassignedByName: req.user?.name || 'System User',
                reassignedAt: new Date()
            });
        }

        const validUserId = mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null;
        ticket.timeline.push({
            activityType: 'Assigned',
            description: desc,
            performedBy: validUserId
        });

        await ticket.save();
        sendTicketAssignedEmail({ ticket, previousEngineerId: oldPrimaryEngineerId, assignedBy: req.user?.name });

        const updatedTicket = await Ticket.findById(ticket._id)
            .populate({ path: 'customerId', options: CROSS_BRANCH })
            .populate({ path: 'contactId', options: CROSS_BRANCH })
            .populate('contactDesignationId')
            .populate('productId')
            .populate({ path: 'assetId', options: CROSS_BRANCH })
            .populate('invoiceId')
            .populate('categoryId')
            .populate('typeId')
            .populate('priorityId')
            .populate('assignedTeamId')
            .populate('assignedEngineerId', 'name email mobile status')
            .populate('assignedEngineerIds', 'name email mobile status')
            .populate('assignedSalespersonId')
            .populate('timeline.performedBy', 'name email role')
            .lean();

        broadcastCrmUpdate('TICKET', 'UPDATE', updatedTicket);
        res.json(updatedTicket);
    } catch (error) {
        console.error('Assign ticket error:', error);
        res.status(500).json({ message: error.message || 'Error assigning ticket' });
    }
};

exports.reassignTicket = async (req, res) => {
    try {
        const { toEngineerId, notes } = req.body;
        let reason = req.body.reason;
        const companyId = req.user?.companyId;

        if (!toEngineerId) {
            return res.status(400).json({ message: 'Target engineer is required' });
        }

        const validReasons = ['Leave', 'Sick', 'Emergency', 'Workload', 'Other'];
        if (!reason || !validReasons.includes(reason)) {
            reason = 'Workload';
        }

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        const Engineer = require('../models/Engineer');
        const Notification = require('../models/Notification');

        let fromEngineerName = 'Unassigned';
        if (ticket.assignedEngineerId) {
            const oldEng = await Engineer.findById(ticket.assignedEngineerId).select('name').lean();
            if (oldEng) fromEngineerName = oldEng.name;
        }

        let targetEng = await Engineer.findOne({ _id: toEngineerId, companyId }).select('name userId email employeeId').lean();
        if (!targetEng) {
            targetEng = await Engineer.findOne({
                companyId,
                $or: [{ userId: toEngineerId }, { employeeId: toEngineerId }]
            }).select('name userId email employeeId').lean();
        }
        if (!targetEng && mongoose.Types.ObjectId.isValid(toEngineerId)) {
            targetEng = await Engineer.findById(toEngineerId).select('name userId email employeeId').lean();
        }

        if (!targetEng) {
            return res.status(404).json({ message: 'Selected target engineer not found' });
        }

        const fromEngineerId = ticket.assignedEngineerId;
        ticket.assignedEngineerId = targetEng._id;
        // One engineer at a time: the new engineer replaces everyone on the ticket.
        ticket.assignedEngineerIds = [targetEng._id];
        ticket.status = 'Assigned';

        const validUserId = mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null;
        const reassignmentRecord = {
            fromEngineerId,
            fromEngineerName,
            toEngineerId: targetEng._id,
            toEngineerName: targetEng.name,
            reason,
            notes: notes || '',
            reassignedBy: validUserId,
            reassignedByName: req.user?.name || 'User',
            reassignedAt: new Date()
        };

        ticket.reassignmentHistory.push(reassignmentRecord);

        const timelineDesc = `Ticket reassigned from ${fromEngineerName} to ${targetEng.name}. Reason: ${reason}${notes ? ` (${notes})` : ''}`;
        ticket.timeline.push({
            activityType: 'Reassigned',
            description: timelineDesc,
            performedBy: validUserId
        });

        await ticket.save();
        sendTicketAssignedEmail({ ticket, previousEngineerId: fromEngineerId, assignedBy: req.user?.name });

        // Send notification to new engineer if assigned user exists
        if (targetEng.userId) {
            try {
                await Notification.create({
                    user: targetEng.userId,
                    companyId,
                    type: 'SYSTEM',
                    title: `Ticket Reassigned: ${ticket.ticketNo}`,
                    message: `Complaint '${ticket.issueTitle}' has been reassigned to you. Reason: ${reason}`
                });
            } catch (nErr) {
                console.warn('Failed to send notification for ticket reassignment:', nErr);
            }
        }

        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json({ success: true, message: 'Ticket reassigned successfully', ticket });
    } catch (error) {
        console.error('Reassign ticket error:', error);
        res.status(500).json({ message: error.message || 'Error reassigning ticket' });
    }
};

exports.updateStatus = async (req, res) => {
    try {
        const { status, isFirstCallResolved } = req.body;
        const companyId = req.user?.companyId;

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        if (!isAdminOrManagerUser(req.user)) {
            if (!(await isOneOfEngineers(req.user, [ticket.assignedEngineerId]))) {
                return res.status(403).json({ message: 'Access denied: You can only update status for complaints assigned to you.' });
            }
        }

        // Closed is set only by the Service Visit check-out (Close Ticket).
        if (status === 'Closed') {
            if (ticket.status === 'Closed') return res.json(ticket);
            return res.status(403).json(CLOSE_VIA_SERVICE_VISIT);
        }

        const oldStatus = ticket.status;
        ticket.status = status;

        const now = new Date();

        // Check response SLA on first response transition from Open/Assigned
        if (['In Progress', 'Pending Customer', 'Resolved'].includes(status) && !ticket.firstResponseAt) {
            ticket.firstResponseAt = now;
            if (ticket.slaResponseDue && now > ticket.slaResponseDue) {
                ticket.isSlaBreached.response = true;
            }
        }

        // Manage resolution timestamps
        if (status === 'Resolved') {
            ticket.resolvedAt = now;
            if (ticket.slaResolutionDue && now > ticket.slaResolutionDue) {
                ticket.isSlaBreached.resolution = true;
            }
            if (typeof isFirstCallResolved !== 'undefined') {
                ticket.isFirstCallResolved = isFirstCallResolved === true || isFirstCallResolved === 'true';
            }
        }

        ticket.timeline.push({
            activityType: 'StatusChange',
            description: `Status changed from ${oldStatus} to ${status}`,
            performedBy: req.user?.id
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        console.error('Update status error:', error);
        res.status(500).json({ message: error.message || 'Error updating status' });
    }
};

exports.addComment = async (req, res) => {
    try {
        const { text, attachments } = req.body;
        const companyId = req.user?.companyId;

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        // The same people who may edit the ticket: admins and managers, whoever raised it (the
        // photos of a new ticket are added as a comment right after it is raised), and its engineers.
        if (!(await canEditTicket(req.user, ticket))) {
            return res.status(403).json({ message: 'Access denied: You can only add comments to complaints you raised or that are assigned to you.' });
        }

        const authorName = req.user?.name || 'Support Executive';
        const comment = {
            text,
            authorId: req.user?.id,
            authorName,
            attachments: attachments || [],
            createdAt: new Date()
        };

        ticket.comments.push(comment);

        ticket.timeline.push({
            activityType: 'CommentAdded',
            description: `Comment posted by ${authorName}`,
            performedBy: req.user?.id
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.status(201).json(comment);
    } catch (error) {
        console.error('Add comment error:', error);
        res.status(500).json({ message: error.message || 'Error adding comment' });
    }
};

exports.escalateTicket = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        if (!(await canEditTicket(req.user, ticket))) {
            return res.status(403).json({ message: 'Access denied: You can only escalate complaints you raised or that are assigned to you.' });
        }

        ticket.escalationLevel += 1;
        ticket.status = 'Escalated';

        ticket.timeline.push({
            activityType: 'Escalated',
            description: `Ticket escalated to level ${ticket.escalationLevel}`,
            performedBy: req.user?.id
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        console.error('Escalate ticket error:', error);
        res.status(500).json({ message: error.message || 'Error escalating ticket' });
    }
};

exports.submitFeedback = async (req, res) => {
    try {
        const { rating, comment } = req.body;
        const companyId = req.user?.companyId;

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        ticket.feedback = {
            rating,
            comment: comment || '',
            submittedAt: new Date()
        };

        ticket.timeline.push({
            activityType: 'Feedback',
            description: `Customer submitted feedback: Rating ${rating}/5`,
            performedBy: req.user?.id
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        console.error('Submit feedback error:', error);
        res.status(500).json({ message: error.message || 'Error submitting feedback' });
    }
};

exports.updateTicketLocation = async (req, res) => {
    try {
        const { latitude, longitude, address } = req.body;
        const companyId = req.user?.companyId;

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        ticket.location = {
            latitude: Number(latitude),
            longitude: Number(longitude),
            address: address || '',
            updatedAt: new Date()
        };

        const validUserId = mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null;
        ticket.timeline.push({
            activityType: 'LocationUpdate',
            description: `GPS Location updated: ${address || `${latitude}, ${longitude}`}`,
            performedBy: validUserId
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        console.error('Update ticket location error:', error);
        res.status(500).json({ message: error.message || 'Error updating location' });
    }
};

/**
 * PATCH /tickets/:id/close, the former Close Ticket button of Ticket Details. Refused: a ticket is
 * closed only by checking out its Service Visit with Close Ticket. The route stays so an old open
 * page or a direct call gets this answer instead of a 404.
 */
exports.closeTicket = async (req, res) => res.status(403).json(CLOSE_VIA_SERVICE_VISIT);

exports.updateRca = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const { problemDescription, rootCause, correctiveAction, preventiveAction, responsiblePerson, targetDate, rcaStatus, rcaImages } = req.body;

        const ticket = await Ticket.findOne({ _id: req.params.id, companyId });
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        ticket.rcaReport = {
            problemDescription: problemDescription !== undefined ? problemDescription : (ticket.rcaReport?.problemDescription || ''),
            rootCause: rootCause !== undefined ? rootCause : (ticket.rcaReport?.rootCause || ''),
            correctiveAction: correctiveAction !== undefined ? correctiveAction : (ticket.rcaReport?.correctiveAction || ''),
            preventiveAction: preventiveAction !== undefined ? preventiveAction : (ticket.rcaReport?.preventiveAction || ''),
            responsiblePerson: responsiblePerson !== undefined ? responsiblePerson : (ticket.rcaReport?.responsiblePerson || ''),
            targetDate: targetDate ? new Date(targetDate) : (ticket.rcaReport?.targetDate || null),
            rcaStatus: rcaStatus || ticket.rcaReport?.rcaStatus || 'Draft',
            rcaImages: Array.isArray(rcaImages) ? rcaImages : (ticket.rcaReport?.rcaImages || []),
            updatedAt: new Date()
        };

        const validUserId = mongoose.Types.ObjectId.isValid(req.user?.id) ? req.user.id : null;
        ticket.timeline.push({
            activityType: 'RCAUpdated',
            description: `Root Cause Analysis (RCA) updated (Status: ${ticket.rcaReport.rcaStatus})`,
            performedBy: validUserId
        });

        await ticket.save();
        broadcastCrmUpdate('TICKET', 'UPDATE', ticket);
        res.json(ticket);
    } catch (error) {
        console.error('Update RCA error:', error);
        res.status(500).json({ message: error.message || 'Error updating RCA report' });
    }
};

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TICKET_CUSTOMER_FIELDS = 'externalCode customerName companyName contactPerson gstin billingAddress mobile email employeeProfileId';
const TICKET_CUSTOMER_COLLATION = { locale: 'en', strength: 2 };
const TICKET_CUSTOMER_SORT = { companyName: 1, customerName: 1, _id: 1 };
// A vacant position is not a person and has no customer.
const EMPLOYEE_PERSON_FILTER = { isVacant: { $ne: true }, status: { $ne: 'Vacant' } };

/**
 * The customers of employees (every employee is also a customer: services/employeeCustomerService.js)
 * the Raise Ticket form offers. An employee's customer keeps the branch it was created in, so the
 * branch rule of the other customers missed an employee transferred since, or one working in several
 * branches. Without a search: the employees of the branch being worked in (home or assigned branch).
 * With one: any employee of the company, by name, code, mobile or email.
 */
const ticketEmployeeCustomers = async ({ companyId, branchId, searchOr, limit, notDeleted }) => {
    const filter = { employeeProfileId: { $ne: null }, $and: [notDeleted] };
    if (companyId) filter.companyId = companyId;
    if (searchOr) {
        filter.$or = searchOr;
    } else if (branchId) {
        const employeeIds = await EmployeeProfile.find({
            ...(companyId ? { companyId } : {}),
            ...EMPLOYEE_PERSON_FILTER,
            $or: [{ branchId }, { assignedBranches: branchId }]
        }).setOptions({ bypassBranch: true }).distinct('_id');
        filter.employeeProfileId = { $in: employeeIds };
    }
    return Customer.find(filter)
        .select(TICKET_CUSTOMER_FIELDS)
        .collation(TICKET_CUSTOMER_COLLATION)
        .sort(TICKET_CUSTOMER_SORT)
        .limit(limit)
        .setOptions({ bypassBranch: true })
        .lean();
};

/**
 * Customers the Raise Ticket form offers (?search, up to ?limit=50 customers and as many employees):
 * the Customer Master customers of the branch being worked in, by name, followed by the employees
 * (see ticketEmployeeCustomers). Anyone who may use tickets sees all of them: Customer Master's own
 * list also limits Employee and Sales users to the customers of their territories, which left
 * employees without territories (e.g. Ularia's) with an empty Customer field.
 */
exports.getTicketCustomerOptions = async (req, res) => {
    try {
        const query = {};
        // Same branch rule as Customer Master: the customers of the selected branch.
        const branchId = req.user?.activeBranchId || null;
        if (branchId) query.branchId = branchId;
        const search = String(req.query.search || '').trim();
        let searchOr = null;
        if (search) {
            const pattern = new RegExp(escapeRegex(search), 'i');
            searchOr = [
                { companyName: pattern }, { customerName: pattern }, { externalCode: pattern },
                { mobile: pattern }, { gstin: pattern }, { email: pattern }
            ];
            query.$or = searchOr;
        }
        const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 50));
        // A deleted employee's customer record is not offered (client, 2026-12-29).
        const notDeleted = await customerNotDeletedEmployee(req.user?.companyId);
        query.$and = [notDeleted];
        const [customers, employeeCustomers] = await Promise.all([
            Customer.find(query)
                .select(TICKET_CUSTOMER_FIELDS)
                .collation(TICKET_CUSTOMER_COLLATION)
                .sort(TICKET_CUSTOMER_SORT)
                .limit(limit)
                .lean(),
            ticketEmployeeCustomers({ companyId: req.user?.companyId, branchId, searchOr, limit, notDeleted })
        ]);
        const listed = new Set(customers.map((customer) => String(customer._id)));
        res.json([...customers, ...employeeCustomers.filter((customer) => !listed.has(String(customer._id)))]);
    } catch (error) {
        console.error('Get ticket customer options error:', error);
        res.status(500).json({ message: error.message || 'Error fetching customers' });
    }
};

/**
 * The customer of a manual ticket whose name was typed ("+ Enter Manually"): { customerName, mobile,
 * email, branchId }. Needs only the permission to raise tickets, not the one of Customer Master, which
 * most employees do not have (client, 2026-12-21). A customer of the ticket's branch with that name is
 * used as it is; else one is added to the branch. The contact's mobile or email is left out when
 * another customer has it already: customers may not share them, and the ticket keeps both anyway.
 */
exports.createTicketCustomer = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const text = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
        const name = text(req.body?.customerName);
        if (!name) return res.status(400).json({ message: 'Customer Name is required' });
        if (name.length > 200) return res.status(400).json({ message: 'Customer Name is too long (200 characters at most).' });

        const requestedBranch = parseTicketBranch(req.body.branchId);
        if (requestedBranch.invalid) return res.status(400).json({ message: 'Invalid branch selected' });
        if (requestedBranch.given && !(await canUseTicketBranch(req.user, requestedBranch.branchId))) {
            return res.status(403).json({ message: 'You do not have access to the selected branch.' });
        }
        const branchId = requestedBranch.branchId || req.user?.activeBranchId || req.user?.branchId || null;

        // The same name whatever its capitals and spacing.
        const sameName = new RegExp(`^\\s*${name.split(' ').map(escapeRegex).join('\\s+')}\\s*$`, 'i');
        const existing = await Customer.findOne({
            companyId,
            ...(branchId ? { branchId: { $in: [branchId, null] } } : {}),
            $or: [{ companyName: sameName }, { customerName: sameName }]
        }).select(TICKET_CUSTOMER_FIELDS).sort({ employeeProfileId: 1, createdAt: 1 }).setOptions(CROSS_BRANCH).lean();
        if (existing) return res.json(existing);

        const freeValue = async (field, value) => (
            value && !(await Customer.exists({ companyId, [field]: value }).setOptions(CROSS_BRANCH)) ? value : undefined
        );
        const [mobile, email] = await Promise.all([
            freeValue('mobile', text(req.body.mobile)),
            freeValue('email', text(req.body.email).toLowerCase())
        ]);
        const customer = await Customer.create({
            companyId,
            branchId,
            customerName: name,
            companyName: name,
            mobile,
            email,
            createdBy: req.user?.id || null
        });
        invalidateCustomerCaches().catch((error) => console.error('Cache invalidation error:', error));
        res.status(201).json(customer);
    } catch (error) {
        console.error('Create ticket customer error:', error);
        res.status(500).json({ message: error.message || 'Error adding the customer' });
    }
};

exports.getTicketCustomers = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const mgrCondition = await exports.getTicketMgrCondition(req);
        // ?tab=team, ?tab=my: the customers of those tabs, whose tickets come from every branch (getTickets).
        const tab = String(req.query.tab || '').toLowerCase().trim();
        const conditions = [mgrCondition];
        if (tab === 'team') conditions.push(teamTicketCondition(await getHierarchyUserAndStaffIds(req.user)));
        if (tab === 'my') conditions.push(ownTicketCondition(await getHierarchyUserAndStaffIds(req.user)));
        const ticketFilter = { companyId };
        if (conditions.some(Boolean)) ticketFilter.$and = conditions.filter(Boolean);
        // Not .distinct(): it skips tenantPlugin, and this list must stay within the selected branch.
        const branchTickets = await Ticket.find(ticketFilter).select('customerId').setOptions(listsEveryBranch(req.query) ? CROSS_BRANCH : {}).lean();
        const uniqueCustomerIds = [...new Set(branchTickets.map((ticket) => String(ticket.customerId || '')).filter(Boolean))];
        
        const customers = await Customer.find({ 
            _id: { $in: uniqueCustomerIds },
            companyId
        }).select('customerName companyName email mobile').setOptions(CROSS_BRANCH).lean();
        
        res.json(customers);
    } catch (error) {
        console.error('Get ticket customers error:', error);
        res.status(500).json({ message: error.message || 'Error fetching ticket customers' });
    }
};

