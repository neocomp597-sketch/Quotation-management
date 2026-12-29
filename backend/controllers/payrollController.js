const { requestedViewBranches } = require('../utils/viewBranches');
const EmployeeProfile = require('../models/EmployeeProfile');
const PayrollSettings = require('../models/PayrollSettings');
const PayrollRun = require('../models/PayrollRun');
const PayrollEmployeeSummary = require('../models/PayrollEmployeeSummary');
const PayrollLetter = require('../models/PayrollLetter');
const PayrollAuditLog = require('../models/PayrollAuditLog');
const Department = require('../models/Department');
const Designation = require('../models/Designation');
const Company = require('../models/Company');
const { getTenantId } = require('../middlewares/tenantContext');
const mongoose = require('mongoose');
const { broadcastCrmUpdate } = require('../config/socket');
const {
    checkEmployeeBranchChange,
    recordEmployeeBranchChange,
    sendBranchChangeError,
    movedAssignedBranches
} = require('../services/employeeBranchService');

const getEffectiveCompanyId = async (req) => {
    let companyId = req.query?.companyId || req.headers?.['x-company-id'] || req.body?.companyId || req.user?.companyId || getTenantId?.();
    if (!companyId) {
        const firstCompany = await Company.findOne().lean();
        if (firstCompany) {
            companyId = firstCompany._id;
        }
    }
    return companyId?.toString ? companyId.toString() : companyId;
};

// Helper to write to PayrollAuditLog
const writePayrollAudit = async (req, action, details, targetId = null, targetType = null) => {
    try {
        await PayrollAuditLog.create({
            actorId: req.user.id,
            actorEmail: req.user.email,
            action,
            details,
            targetId,
            targetType
        });
    } catch (err) {
        console.error('Failed to write payroll audit log:', err.message);
    }
};

// Check if a payroll month run is locked
const isRunLocked = async (payrollRunId) => {
    const run = await PayrollRun.findById(payrollRunId).select('status').lean();
    return run && run.status === 'locked';
};

// Core Calculation Helper
const calculateEmployeePayrollValues = (baseStructure, adjustments, settings) => {
    const isManual = settings.calculationType === 'manual';
    
    // Earnings (if manual, base structure earnings are ignored and start from 0)
    const basic = isManual ? (adjustments.basic || 0) : (baseStructure.basic || 0);
    const hra = isManual ? (adjustments.hra || 0) : (baseStructure.hra || 0);
    const da = isManual ? (adjustments.da || 0) : (baseStructure.da || 0);
    const specialAllowance = isManual ? (adjustments.specialAllowance || 0) : (baseStructure.specialAllowance || 0);
    
    // Adjustments added to earnings
    const bonus = (isManual ? 0 : (baseStructure.bonus || 0)) + (adjustments.bonus || 0);
    const incentive = (isManual ? 0 : (baseStructure.incentive || 0)) + (adjustments.incentive || 0);
    const reimbursement = (isManual ? 0 : (baseStructure.reimbursement || 0)) + (adjustments.reimbursement || 0);
    const arrears = adjustments.arrears || 0;

    const grossSalary = basic + hra + da + specialAllowance + bonus + incentive + reimbursement + arrears;

    // Deductions
    const pf = (settings.pfEnabled && !isManual) ? (baseStructure.pf || 0) : 0;
    const esi = (settings.esiEnabled && !isManual) ? (baseStructure.esi || 0) : 0;
    const pt = (settings.ptEnabled && !isManual) ? (baseStructure.pt || 0) : 0;
    const tds = (settings.tdsEnabled && !isManual) ? (baseStructure.tds || 0) : 0;

    const loan = (isManual ? 0 : (baseStructure.loan || 0)) + (adjustments.loanDeduction || 0);
    const advance = (isManual ? 0 : (baseStructure.advance || 0)) + (adjustments.advanceDeduction || 0);
    const otherDeduction = (isManual ? 0 : (baseStructure.otherDeduction || 0)) + (adjustments.otherDeduction || 0);
    const unpaidLeaveDeduction = adjustments.unpaidLeaveDeduction || 0;

    const totalDeduction = pf + esi + pt + tds + loan + advance + otherDeduction + unpaidLeaveDeduction;
    const netSalary = Math.max(0, grossSalary - totalDeduction);

    return {
        basic,
        hra,
        da,
        specialAllowance,
        bonus,
        incentive,
        reimbursement,
        grossSalary,
        pf,
        esi,
        pt,
        tds,
        loan,
        advance,
        unpaidLeaveDeduction,
        otherDeduction,
        totalDeduction,
        netSalary
    };
};

// ─── EMPLOYEE PROFILES ──────────────────────────────────────────────────────

exports.getEmployees = async (req, res) => {
    try {
        const companyId = await getEffectiveCompanyId(req);
        const andConditions = [];
        if (companyId) andConditions.push({ companyId });
        if (req.query.status) {
            andConditions.push({ status: req.query.status });
        }
        if (req.query.branchId) {
            andConditions.push({
                $or: [
                    { branchId: req.query.branchId },
                    { assignedBranches: req.query.branchId }
                ]
            });
        }
        if (req.query.search) {
            const escapedSearch = String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const searchRegex = new RegExp(escapedSearch, 'i');
            andConditions.push({
                $or: [
                    { name: searchRegex },
                    { email: searchRegex }
                ]
            });
        }
        
        // ?branchIds: the branches chosen with the branch buttons (several at once, as in Serial No
        // Transfer; client, 2026-12-06), each checked against the user's branches. The records of
        // those branches replace the active branch's, with the same rule the active branch uses
        // (home or assigned branch, or no branch at all).
        const viewBranches = await requestedViewBranches(req);
        if (viewBranches) {
            const ids = viewBranches.map((branch) => branch._id);
            andConditions.push({
                $or: [
                    { branchId: { $in: ids } },
                    { assignedBranches: { $in: ids } },
                    { branchId: null },
                ]
            });
        }

        const query = andConditions.length > 0 ? { $and: andConditions } : {};
        const queryOptions = (viewBranches || req.query.allBranches === 'true' || req.query.forReporting === 'true') ? { bypassBranch: true } : {};

        // Photos are kept in the record as images (one is 700 KB) and were most of a 2 MB list that
        // pickers on many screens load; only screens that show them (?withPhotos=true) get them.
        const employees = await EmployeeProfile.find(query)
            .setOptions(queryOptions)
            .select(req.query.withPhotos === 'true' ? '' : '-photo')
            .populate({ path: 'reportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .populate('assignedTerritories', 'name code type')
            .sort({ name: 1 })
            .lean();
        res.json(employees);
    } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.message, code: error.code });
        res.status(500).json({ message: 'Failed to load employees', error: error.message });
    }
};

exports.getEmployee = async (req, res) => {
    try {
        const employee = await EmployeeProfile.findById(req.params.id)
            .populate({ path: 'reportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .populate('assignedTerritories', 'name code type')
            .lean();
        if (!employee) {
            return res.status(404).json({ message: 'Employee not found' });
        }
        res.json(employee);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load employee details', error: error.message });
    }
};

const validateEmployeeFieldsBackend = (data) => {
    if (data.mobile && data.mobile.trim()) {
        const cleanMobile = data.mobile.trim().replace(/\D/g, '');
        if (cleanMobile.length < 8 || cleanMobile.length > 15) {
            return 'Invalid Mobile Number. Must be a valid contact number (8 to 15 digits)';
        }
    }
    if (data.pan && data.pan.trim()) {
        const cleanPan = data.pan.trim().toUpperCase();
        const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
        if (!panRegex.test(cleanPan)) {
            return 'Invalid PAN format. Must be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F)';
        }
    }
    if (data.aadhaar && data.aadhaar.trim()) {
        const cleanAadhaar = data.aadhaar.trim().replace(/\D/g, '');
        const aadhaarRegex = /^\d{12}$/;
        if (!aadhaarRegex.test(cleanAadhaar)) {
            return 'Invalid Aadhaar number. Must be a 12-digit numeric code.';
        }
    }
    if (data.uan && data.uan.trim()) {
        const cleanUan = data.uan.trim().replace(/\D/g, '');
        const uanRegex = /^\d{12}$/;
        if (!uanRegex.test(cleanUan)) {
            return 'Invalid UAN number. Must be a 12-digit numeric code.';
        }
    }
    if (data.pfNumber && data.pfNumber.trim()) {
        const cleanPf = data.pfNumber.trim().toUpperCase();
        const pfRegex = /^([A-Z]{2}\/?[A-Z]{3}\/?[0-9]{7}\/?[0-9]{3}\/?[0-9]{7}|[A-Z0-9\/]{10,25})$/i;
        if (!pfRegex.test(cleanPf)) {
            return 'Invalid PF Account No format (e.g. MH/BAN/0012345/000/0000123)';
        }
    }
    if (data.esiNumber && data.esiNumber.trim()) {
        const cleanEsi = data.esiNumber.trim().replace(/\D/g, '');
        const esiRegex = /^\d{17}$/;
        if (!esiRegex.test(cleanEsi)) {
            return 'Invalid ESI Number. Must be a 17-digit numeric code.';
        }
    }
    if (data.ifscCode && data.ifscCode.trim()) {
        const cleanIfsc = data.ifscCode.trim().toUpperCase();
        const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
        if (!ifscRegex.test(cleanIfsc)) {
            return 'Invalid IFSC Code format (e.g. SBIN0001234)';
        }
    }
    return null;
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const emailKey = (value) => String(value || '').trim().toLowerCase();
const nameKey = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const mobileKey = (value) => String(value || '').replace(/\D/g, '').slice(-10);

/**
 * The employee already on Employee Master that saving `data` would make a second record of, as
 * { employee, field }, or null. Same person = same email (the employee's login: a second employee
 * with it gets a made-up login nobody knows) or same name and mobile number. Every branch is
 * searched, since an employee is one person whichever branch is open. Only the fields given are
 * checked, and `excludeId` (the employee being edited) is skipped.
 */
const findSameEmployee = async (companyId, { email, name, mobile } = {}, excludeId = null) => {
    const wantedEmail = emailKey(email);
    const wantedName = nameKey(name);
    const wantedMobile = mobileKey(mobile);
    const checkNameMobile = Boolean(wantedName) && wantedMobile.length >= 8;
    const or = [];
    if (wantedEmail) or.push({ email: new RegExp(`^\\s*${escapeRegex(wantedEmail)}\\s*$`, 'i') });
    if (checkNameMobile) or.push({ name: new RegExp(`^\\s*${wantedName.split(' ').map(escapeRegex).join('\\s+')}\\s*$`, 'i') });
    if (!or.length) return null;

    const query = { $or: or };
    if (companyId) query.companyId = companyId;
    if (excludeId) query._id = { $ne: excludeId };
    const candidates = await EmployeeProfile.find(query)
        .select('name email mobile employeeId externalEmployeeCode')
        .setOptions({ bypassBranch: true })
        .lean();

    const byEmail = wantedEmail && candidates.find((employee) => emailKey(employee.email) === wantedEmail);
    if (byEmail) return { employee: byEmail, field: 'email' };
    const byNameAndMobile = checkNameMobile && candidates.find((employee) => (
        nameKey(employee.name) === wantedName && mobileKey(employee.mobile) === wantedMobile
    ));
    return byNameAndMobile ? { employee: byNameAndMobile, field: 'mobile' } : null;
};

const sameEmployeeMessage = ({ employee, field }) => {
    const code = employee.employeeId || employee.externalEmployeeCode;
    const who = code ? `${employee.name} (${code})` : employee.name;
    return field === 'email'
        ? `${who} already has the email ${emailKey(employee.email)}. An employee's email is their login, so the same person cannot be added twice. Open ${who} on the Employees screen instead, or use another email.`
        : `${who} is already on the Employees screen with mobile ${employee.mobile}. Open that profile instead of adding the person again.`;
};

// Salary is payroll: only an administrator sets it (PUT /employees/:id/structure). Adding and
// editing employees follows Authorization > Master > Employees, so other users' saves leave it out.
const isPayrollAdmin = (user) => {
    const { isSuperAdminRole } = require('../middlewares/authMiddleware');
    return user?.role === 'admin' || isSuperAdminRole(user?.role);
};
const PAYROLL_ONLY_FIELDS = ['salaryStructure'];

// Department and Designation Master follow Authorization (2026-11-17): anyone but an
// administrator works in their own company, whatever company the request names.
const masterCompanyId = async (req) => (!isPayrollAdmin(req.user) && req.user?.companyId
    ? String(req.user.companyId)
    : getEffectiveCompanyId(req));
// The fields a department or designation save may set: never its company or id.
const masterFields = (body = {}) => {
    const { companyId, _id, __v, createdAt, updatedAt, ...fields } = body || {};
    return fields;
};
const withoutPayrollFields = (req, data) => {
    if (!isPayrollAdmin(req.user)) PAYROLL_ONLY_FIELDS.forEach((field) => { delete data[field]; });
    return data;
};

// Reporting To (Main) and (Sub) are two different people, and neither is the employee. Fields the
// request leaves out keep their saved value (`current`).
const reportingError = (data, current = {}, selfId = null) => {
    const main = data.reportingTo !== undefined ? data.reportingTo : current.reportingTo;
    const sub = data.secondaryReportingTo !== undefined ? data.secondaryReportingTo : current.secondaryReportingTo;
    if (selfId && [main, sub].some((id) => id && String(id) === String(selfId))) {
        return 'An employee cannot report to themselves.';
    }
    if (main && sub && String(main) === String(sub)) {
        return 'Reporting To (Main) and Reporting To (Sub) must be different people.';
    }
    return null;
};

exports.createEmployee = async (req, res) => {
    try {
        const employeeData = withoutPayrollFields(req, { ...req.body });
        // Anyone but an administrator adds employees to their own company
        if (req.user?.companyId && !isPayrollAdmin(req.user)) employeeData.companyId = req.user.companyId;
        if (!employeeData.companyId && req.user?.companyId) {
            employeeData.companyId = req.user.companyId;
        }

        // Validate formats
        const validationError = validateEmployeeFieldsBackend(employeeData);
        if (validationError) {
            return res.status(400).json({ message: validationError });
        }

        // Before an Employee ID is generated, so a refused save does not use one up.
        const sameEmployee = await findSameEmployee(employeeData.companyId, employeeData);
        if (sameEmployee) {
            return res.status(409).json({ message: sameEmployeeMessage(sameEmployee), code: 'EMPLOYEE_EXISTS', employeeId: sameEmployee.employee._id });
        }

        // Clean up empty strings for ObjectId fields
        if (employeeData.reportingTo === '' || employeeData.reportingTo === null) {
            employeeData.reportingTo = null;
        }
        if (employeeData.secondaryReportingTo === '' || employeeData.secondaryReportingTo === null) {
            employeeData.secondaryReportingTo = null;
        }
        const reportingProblem = reportingError(employeeData);
        if (reportingProblem) {
            return res.status(400).json({ message: reportingProblem });
        }
        if (employeeData.branchId === '' || employeeData.branchId === null) {
            employeeData.branchId = null;
        }

        if (Array.isArray(employeeData.assignedBranches)) {
            employeeData.assignedBranches = employeeData.assignedBranches
                .map(b => (b && typeof b === 'object' && b._id ? b._id : b))
                .filter(b => b && mongoose.Types.ObjectId.isValid(b));
        } else if (employeeData.branchId) {
            employeeData.assignedBranches = [employeeData.branchId];
        }
        if (!employeeData.branchId && employeeData.assignedBranches?.length) {
            employeeData.branchId = employeeData.assignedBranches[0];
        }

        if (employeeData.branchId) {
            const { generateNextUniqueEmployeeId } = require('../utils/employeeIdHelper');
            const { employeeId, branchPrefix } = await generateNextUniqueEmployeeId(employeeData.companyId, employeeData.branchId);
            employeeData.branchPrefix = branchPrefix;
            if (!employeeData.employeeId) {
                employeeData.employeeId = employeeId;
            }
        }

        if (employeeData.employeeId) {
            const existingEmp = await EmployeeProfile.findOne({ employeeId: employeeData.employeeId, companyId: employeeData.companyId }).lean();
            if (existingEmp) {
                return res.status(400).json({ message: `Duplicate Employee ID '${employeeData.employeeId}' is not allowed` });
            }
        }

        if (Array.isArray(employeeData.assignedTerritories)) {
            employeeData.assignedTerritories = employeeData.assignedTerritories
                .map(t => (t && typeof t === 'object' && t._id ? t._id : t))
                .filter(t => t && mongoose.Types.ObjectId.isValid(t));
        }

        const employee = await EmployeeProfile.create(employeeData);
        
        // Requirement: Auto User Creation on Employee Addition
        const { syncUserForEmployee } = require('../services/employeeUserService');
        await syncUserForEmployee(employee);

        // Auto-sync Service Engineer to Engineers Master
        const { syncEmployeeToEngineer } = require('../services/engineerSyncService');
        await syncEmployeeToEngineer(employee);

        // Every employee is also a customer in Customer Master
        const { syncCustomerForEmployee } = require('../services/employeeCustomerService');
        await syncCustomerForEmployee(employee);

        await writePayrollAudit(req, 'EMPLOYEE_CREATED', `Created employee profile for ${employee.name}`, employee._id, 'EmployeeProfile');
        
        const populatedEmployee = await EmployeeProfile.findById(employee._id)
            .populate({ path: 'reportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .populate('assignedTerritories', 'name code type')
            .lean();
        res.status(201).json(populatedEmployee || employee);
    } catch (error) {
        console.error('Failed to create employee profile:', error);
        res.status(500).json({ message: 'Failed to create employee profile', error: error.message });
    }
};

exports.updateEmployee = async (req, res) => {
    try {
        const updateData = withoutPayrollFields(req, { ...req.body });
        delete updateData.employeeId;
        // Never moved to another company or record through Edit.
        delete updateData.companyId;
        delete updateData._id;

        // Clean up empty strings for ObjectId fields
        if (updateData.reportingTo === '' || updateData.reportingTo === null) {
            updateData.reportingTo = null;
        }
        if (updateData.secondaryReportingTo === '' || updateData.secondaryReportingTo === null) {
            updateData.secondaryReportingTo = null;
        }
        if (updateData.branchId === '' || updateData.branchId === null) {
            updateData.branchId = null;
        }

        if (Array.isArray(updateData.assignedBranches)) {
            updateData.assignedBranches = updateData.assignedBranches
                .map(b => (b && typeof b === 'object' && b._id ? b._id : b))
                .filter(b => b && mongoose.Types.ObjectId.isValid(b));
            updateData.branchId = updateData.branchId || updateData.assignedBranches[0] || null;
        } else if (updateData.branchId) {
            updateData.assignedBranches = [updateData.branchId];
        }

        if (Array.isArray(updateData.assignedTerritories)) {
            updateData.assignedTerritories = updateData.assignedTerritories
                .map(t => (t && typeof t === 'object' && t._id ? t._id : t))
                .filter(t => t && mongoose.Types.ObjectId.isValid(t));
        }

        // Validate formats
        const validationError = validateEmployeeFieldsBackend(updateData);
        if (validationError) {
            return res.status(400).json({ message: validationError });
        }

        // A changed email, or name / mobile, must not make this employee a copy of another one.
        // Unchanged values are not checked, so employees already sharing a mailbox still save.
        const current = await EmployeeProfile.findById(req.params.id).select('companyId name email mobile branchId assignedBranches reportingTo secondaryReportingTo').lean();
        const reportingProblem = reportingError(updateData, current || {}, req.params.id);
        if (reportingProblem) {
            return res.status(400).json({ message: reportingProblem });
        }
        if (current) {
            const changed = {};
            if (updateData.email !== undefined && emailKey(updateData.email) !== emailKey(current.email)) {
                changed.email = updateData.email;
            }
            const nextName = updateData.name !== undefined ? updateData.name : current.name;
            const nextMobile = updateData.mobile !== undefined ? updateData.mobile : current.mobile;
            if (nameKey(nextName) !== nameKey(current.name) || mobileKey(nextMobile) !== mobileKey(current.mobile)) {
                changed.name = nextName;
                changed.mobile = nextMobile;
            }
            const sameEmployee = await findSameEmployee(current.companyId, changed, current._id);
            if (sameEmployee) {
                return res.status(409).json({ message: sameEmployeeMessage(sameEmployee), code: 'EMPLOYEE_EXISTS', employeeId: sameEmployee.employee._id });
            }
        }

        // The Assign Branch switches follow the rule of Branch Transfer: every branch added must be
        // one the user may work in, and the change is recorded (services/employeeBranchService.js).
        let branchChange = null;
        if (current && (updateData.branchId !== undefined || updateData.assignedBranches !== undefined)) {
            try {
                branchChange = await checkEmployeeBranchChange({
                    user: req.user,
                    companyId: req.user?.companyId || current.companyId,
                    current,
                    next: {
                        branchId: updateData.branchId !== undefined ? updateData.branchId : current.branchId,
                        assignedBranches: updateData.assignedBranches !== undefined ? updateData.assignedBranches : current.assignedBranches
                    }
                });
            } catch (error) {
                if (sendBranchChangeError(res, error)) return;
                throw error;
            }
        }

        const employee = await EmployeeProfile.findByIdAndUpdate(
            req.params.id, 
            { $set: updateData }, 
            { new: true }
        )
        .populate({ path: 'reportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
        .populate({ path: 'secondaryReportingTo', select: 'name email designation employeeId branchId', options: { bypassBranch: true } })
        .populate('branchId', 'name code branchPrefix')
        .populate('assignedBranches', 'name code branchPrefix')
        .populate('assignedTerritories', 'name code type');
        
        if (!employee) {
            return res.status(404).json({ message: 'Employee not found' });
        }

        if (branchChange?.changed) {
            try {
                await recordEmployeeBranchChange({
                    user: req.user,
                    companyId: employee.companyId,
                    employee,
                    change: branchChange,
                    via: 'Edit Employee (Assign Branch)'
                });
            } catch (auditError) {
                // No branch change without its audit record: put the branches back.
                await EmployeeProfile.updateOne(
                    { _id: employee._id },
                    { $set: { branchId: current.branchId || null, assignedBranches: current.assignedBranches || [] } }
                ).setOptions({ bypassBranch: true });
                throw auditError;
            }
        }
        
        // Auto-sync User account if email present
        const { syncUserForEmployee } = require('../services/employeeUserService');
        await syncUserForEmployee(employee);

        // Auto-sync details/status to CSM Engineers Master
        const { syncEmployeeToEngineer } = require('../services/engineerSyncService');
        await syncEmployeeToEngineer(employee);

        // ...and the employee's customer in Customer Master (name, mobile, email, status)
        const { syncCustomerForEmployee } = require('../services/employeeCustomerService');
        await syncCustomerForEmployee(employee);

        // A new home branch (Assign Branch switches) is a move like Branch Transfer: their customer
        // and every asset they hold go with them.
        const home = employee.branchId;
        const newHomeId = String(home?._id || home || '');
        let holdings = null;
        if (current && newHomeId && newHomeId !== String(current.branchId || '')) {
            holdings = await moveEmployeeHoldings({
                req,
                employee,
                from: current.branchId ? { _id: current.branchId } : null,
                to: { _id: new mongoose.Types.ObjectId(newHomeId), name: home?.name || '', code: home?.code || '' },
                reason: 'Home branch changed in Edit Employee'
            });
        }

        await writePayrollAudit(req, 'EMPLOYEE_UPDATED', `Updated details for employee ${employee.name}`, employee._id, 'EmployeeProfile');
        broadcastCrmUpdate('EMPLOYEE', 'UPDATE', employee);
        if (!holdings) return res.json(employee);
        res.json({
            ...employee.toJSON(),
            assetTransfer: {
                moved: holdings.serials.length,
                serials: holdings.serials,
                transferNo: holdings.transferNo,
                transferNos: holdings.transferNos,
                customerMoved: holdings.customerMoved,
                error: holdings.error,
                note: holdingsNote(holdings).trim()
            }
        });
    } catch (error) {
        console.error('Failed to update employee details:', error);
        res.status(500).json({ message: 'Failed to update employee details', error: error.message });
    }
};

/**
 * What an employee's move to another home branch takes along (client, 2026-11-16: "the assets
 * should be transferred to that branch along with the employee"; Rohit Manoj Dixit, NASHIK to
 * DANI PARK, kept his laptop FTR3Y04 in HEAD OFFICE). Every employee is also a customer
 * (services/employeeCustomerService.js), and the company's assets given to them are serial numbers
 * of that customer:
 *   - the employee's customer moves to the new branch (recorded as CUSTOMER_BRANCH_TRANSFER);
 *   - every serial number they hold moves to the new branch, whichever branch it is booked in: one
 *     Branch Transfer (Serial No Transfer > Branch Transfer, number BT/...) per branch it leaves,
 *     with its history.
 * Used by Branch Transfer, by Edit Employee when the home branch changes, and by the Org Chart's
 * batch branch assignment. Never throws: the employee's move is already saved, so a failure is
 * reported in `error` for the screen to show (serials of the other branches still move).
 */
const moveEmployeeHoldings = async ({ req, employee, from, to, reason }) => {
    const result = { customerMoved: false, transferNo: null, transferNos: [], serials: [], error: null };
    try {
        const Customer = require('../models/Customer');
        const Asset = require('../models/Asset');
        const Branch = require('../models/Branch');
        const AuditLog = require('../models/AuditLog');
        const { syncCustomerForEmployee } = require('../services/employeeCustomerService');
        const { moveSerialsToBranch } = require('./serialTransferController');
        const ANY_BRANCH = { bypassBranch: true };
        const label = (branch) => branch?.name || branch?.code || 'No branch';

        const customer = await syncCustomerForEmployee(employee);
        if (!customer) return result;

        if (String(customer.branchId || '') !== String(to._id)) {
            await Customer.updateOne({ _id: customer._id }, { $set: { branchId: to._id } }).setOptions(ANY_BRANCH);
            result.customerMoved = true;
            try {
                await AuditLog.create({
                    action: 'CUSTOMER_BRANCH_TRANSFER',
                    entityType: 'Customer',
                    entityId: customer._id,
                    userId: req.user.id,
                    userName: req.user.name || req.user.email || '',
                    oldValue: { branchId: customer.branchId || null },
                    newValue: { branchId: to._id, branchName: label(to) },
                    reason: `Employee ${employee.name}${employee.employeeId ? ` (${employee.employeeId})` : ''} moved to ${label(to)}`
                });
            } catch (auditError) {
                console.error('Employee transfer: customer move not recorded in the audit log:', auditError.message);
            }
        }

        // Everything they hold that is not in the new branch yet (a serial without a branch has
        // no Branch Transfer to record, so it is left as it is)
        const assets = await Asset.find({ customerId: customer._id, branchId: { $nin: [to._id, null] } })
            .select('serialNumber productId productCode productName status branchId')
            .setOptions(ANY_BRANCH)
            .lean();
        if (!assets.length) return result;

        const byBranch = new Map();
        for (const asset of assets) {
            const key = String(asset.branchId);
            if (!byBranch.has(key)) byBranch.set(key, []);
            byBranch.get(key).push(asset);
        }
        const branches = await Branch.find({ _id: { $in: [...byBranch.keys()] } })
            .select('name code')
            .setOptions({ bypassTenant: true, bypassBranch: true })
            .lean();
        const branchById = new Map(branches.map((branch) => [String(branch._id), branch]));
        if (from?._id && !branchById.has(String(from._id))) branchById.set(String(from._id), from);

        const reference = `Employee transfer: ${employee.name}${employee.employeeId ? ` (${employee.employeeId})` : ''}`.slice(0, 100);
        const errors = [];
        for (const [branchId, held] of byBranch) {
            const source = branchById.get(branchId) || { _id: held[0].branchId, name: '' };
            try {
                const transferNo = await moveSerialsToBranch({
                    // The same value as the Branch Transfer tab, so both count one BT sequence
                    companyId: req.user.companyId,
                    assets: held,
                    from: { ...source, _id: held[0].branchId },
                    to,
                    reference,
                    remarks: String(reason || '').slice(0, 500),
                    user: req.user
                });
                result.transferNos.push(transferNo);
                result.serials.push(...held.map((asset) => asset.serialNumber));
            } catch (error) {
                console.error(`Employee transfer: assets in ${label(source)} not moved:`, error);
                errors.push(`${label(source)}: ${error.message || 'unknown error'}`);
            }
        }
        result.transferNo = result.transferNos.join(', ') || null;
        if (errors.length) result.error = errors.join('; ');
    } catch (error) {
        console.error('Employee transfer: assets not moved:', error);
        result.error = error.message || 'unknown error';
    }
    return result;
};

/** The sentence a screen shows about the assets that moved with an employee (or could not). */
const holdingsNote = (holdings) => {
    if (!holdings) return '';
    const count = holdings.serials.length;
    let note = count ? ` ${count} asset${count === 1 ? '' : 's'} moved with them (${holdings.transferNo}).` : '';
    if (holdings.error) note += ` Some assets could not be moved (${holdings.error}). Move them in Serial No Transfer > Branch Transfer.`;
    return note;
};
exports.moveEmployeeHoldings = moveEmployeeHoldings;

/**
 * PUT /payroll/employees/:id/branch - Branch Transfer on Edit Employee.
 *
 * Moves the employee to another branch the signed-in user may use (the same branch rule as the
 * branch switcher: utils/branchScope canUseBranch). The same record is kept: same _id, same Employee
 * ID (the code is never renumbered). The new branch becomes the home branch and takes the old home
 * branch's place among the employee's branches; other branches they were given stay. Their login
 * follows through syncUserForEmployee, as for any edit, and so do their customer and every asset
 * they hold (moveEmployeeHoldings). Attendance, payroll, payslips, tickets,
 * service visits and other saved records keep the branch they were saved with. Every transfer is
 * written to the audit log (old branch, new branch, who, when).
 */
exports.transferEmployeeBranch = async (req, res) => {
    try {
        const Branch = require('../models/Branch');
        const User = require('../models/User');
        const { normalizeBranchId, isBranchAdminRole } = require('../utils/branchScope');
        const { invalidateAuthUserCache } = require('../middlewares/authMiddleware');

        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid employee.', code: 'INVALID_EMPLOYEE' });
        }
        const branchId = normalizeBranchId(req.body?.branchId);
        if (!branchId || !mongoose.Types.ObjectId.isValid(branchId)) {
            return res.status(400).json({ message: 'Choose the branch to transfer the employee to.', code: 'BRANCH_REQUIRED' });
        }

        // Found in the branch the user is working in, like every other edit of an employee.
        const employee = await EmployeeProfile.findById(id).select('name employeeId companyId branchId assignedBranches').lean();
        if (!employee) {
            return res.status(404).json({ message: 'Employee not found' });
        }

        const companyId = String(req.user?.companyId || employee.companyId || '');
        const destination = await Branch.findOne({ _id: branchId, ...(companyId ? { companyId } : {}) })
            .select('name code branchPrefix status')
            .setOptions({ bypassTenant: true, bypassBranch: true })
            .lean();
        if (!destination) {
            return res.status(400).json({ message: 'The selected branch does not belong to this company.', code: 'BRANCH_INVALID' });
        }
        if (destination.status === 'Inactive') {
            return res.status(400).json({ message: `Branch ${destination.name} is inactive. Choose an active branch.`, code: 'BRANCH_INACTIVE' });
        }
        const fromId = employee.branchId ? String(employee.branchId) : null;
        if (fromId === branchId) {
            return res.status(400).json({ message: `${employee.name} is already in branch ${destination.name}.`, code: 'SAME_BRANCH' });
        }
        const source = fromId
            ? await Branch.findById(fromId).select('name').setOptions({ bypassTenant: true, bypassBranch: true }).lean()
            : null;

        const assignedBranches = movedAssignedBranches(employee, branchId);

        // The same rule as every other change of an employee's branches (services/employeeBranchService.js):
        // the new branch must be one the user may work in, and so must the branch the employee leaves.
        let change;
        try {
            change = await checkEmployeeBranchChange({ user: req.user, companyId, current: employee, next: { branchId, assignedBranches } });
        } catch (error) {
            if (sendBranchChangeError(res, error)) return;
            throw error;
        }
        const reason = String(req.body?.reason || '').trim().slice(0, 500);
        const before = { ...change.before, branchName: change.before.branchName || source?.name || '' };
        const after = { ...change.after, branchName: change.after.branchName || destination.name };

        await EmployeeProfile.updateOne(
            { _id: employee._id },
            { $set: { branchId: new mongoose.Types.ObjectId(branchId), assignedBranches: assignedBranches.map((value) => new mongoose.Types.ObjectId(value)) } }
        );

        try {
            await recordEmployeeBranchChange({ user: req.user, companyId: employee.companyId, employee, change: { before, after }, reason });
        } catch (auditError) {
            // No transfer without its audit record: put the branches back.
            await EmployeeProfile.updateOne(
                { _id: employee._id },
                { $set: { branchId: employee.branchId || null, assignedBranches: employee.assignedBranches || [] } }
            ).setOptions({ bypassBranch: true });
            throw auditError;
        }
        await writePayrollAudit(req, 'EMPLOYEE_BRANCH_TRANSFER', `Transferred ${employee.name} (${employee.employeeId || 'no code'}) from ${before.branchName || 'no branch'} to ${after.branchName}`, employee._id, 'EmployeeProfile');

        // The employee has left the branch being worked in, so read it without the branch filter.
        const updated = await EmployeeProfile.findById(employee._id)
            .setOptions({ bypassBranch: true })
            .populate({ path: 'reportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .populate('assignedTerritories', 'name code type');

        // The login follows Employee Master (home branch + branches). A branch being worked in that
        // the login no longer has moves to the new branch, so the next sign-in opens there.
        const { syncUserForEmployee } = require('../services/employeeUserService');
        const login = await syncUserForEmployee(updated);
        let loginInfo = null;
        if (login?._id) {
            const keep = new Set(assignedBranches);
            if (!isBranchAdminRole(login.role) && login.activeBranchId && !keep.has(String(login.activeBranchId))) {
                await User.updateOne({ _id: login._id }, { $set: { activeBranchId: new mongoose.Types.ObjectId(branchId) } });
                await invalidateAuthUserCache(String(login._id));
            }
            loginInfo = { userId: login._id, email: login.email, branchId };
        }

        const { syncEmployeeToEngineer } = require('../services/engineerSyncService');
        await syncEmployeeToEngineer(updated);

        // Their customer and every asset they hold go with them
        const holdings = await moveEmployeeHoldings({
            req,
            employee: updated,
            from: fromId ? { _id: new mongoose.Types.ObjectId(fromId), name: source?.name || before.branchName || '' } : null,
            to: destination,
            reason
        });
        const count = holdings.serials.length;

        broadcastCrmUpdate('EMPLOYEE', 'UPDATE', updated);
        res.json({
            message: `${employee.name} was transferred to ${destination.name}.${holdingsNote(holdings)}`,
            employee: updated,
            from: before,
            to: after,
            login: loginInfo,
            assets: { moved: count, serials: holdings.serials, transferNo: holdings.transferNo, transferNos: holdings.transferNos, customerMoved: holdings.customerMoved, error: holdings.error }
        });
    } catch (error) {
        console.error('Failed to transfer employee branch:', error);
        res.status(500).json({ message: 'Failed to transfer the employee', error: error.message });
    }
};

exports.syncEmployeeUsers = async (req, res) => {
    try {
        const { syncUsersForExistingEmployees } = require('../services/employeeUserService');
        const companyId = req.user?.companyId || null;
        const result = await syncUsersForExistingEmployees(companyId);
        res.json({ message: 'User sync complete for existing employees', ...result });
    } catch (error) {
        res.status(500).json({ message: 'Failed to sync users for employees', error: error.message });
    }
};

exports.updateEmployeeStructure = async (req, res) => {
    try {
        const employee = await EmployeeProfile.findByIdAndUpdate(
            req.params.id,
            { $set: { salaryStructure: req.body } },
            { new: true }
        );
        if (!employee) {
            return res.status(404).json({ message: 'Employee not found' });
        }
        await writePayrollAudit(req, 'STRUCTURE_UPDATED', `Updated salary structure for ${employee.name}`, employee._id, 'EmployeeProfile');
        res.json(employee);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update salary structure', error: error.message });
    }
};

exports.deleteEmployee = async (req, res) => {
    try {
        // Check if employee has summaries in locked runs
        const summaryInLockedRun = await PayrollEmployeeSummary.findOne({ employeeId: req.params.id })
            .populate({ path: 'payrollRunId', select: 'status' })
            .lean();
        
        if (summaryInLockedRun && summaryInLockedRun.payrollRunId?.status === 'locked') {
            return res.status(400).json({ message: 'Cannot delete employee profile associated with locked payroll months' });
        }

        const employee = await EmployeeProfile.findByIdAndDelete(req.params.id);
        if (!employee) {
            return res.status(404).json({ message: 'Employee not found' });
        }

        // Clean up pending summaries in draft runs
        await PayrollEmployeeSummary.deleteMany({ employeeId: req.params.id });

        // Update corresponding Engineer record to Inactive if exists
        const Engineer = require('../models/Engineer');
        await Engineer.updateMany({ employeeId: req.params.id }, { status: 'Inactive' });

        // Their customer record stays (tickets, transfer history), but pickers must stop offering it now.
        const { invalidateCache, invalidateCustomerCaches } = require('../utils/cacheInvalidation');
        Promise.all([invalidateCustomerCaches(), invalidateCache('salespersons:*')])
            .catch(err => console.error('Cache invalidation error:', err));

        await writePayrollAudit(req, 'EMPLOYEE_DELETED', `Deleted employee profile for ${employee.name}`, req.params.id, 'EmployeeProfile');
        res.json({ message: 'Employee profile deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to delete employee profile', error: error.message });
    }
};

// ─── PAYROLL SETTINGS ───────────────────────────────────────────────────────

exports.getSettings = async (req, res) => {
    try {
        let settings = await PayrollSettings.findOne().lean();
        if (!settings) {
            // Seed default settings on first load
            settings = await PayrollSettings.create({
                currentMonth: new Date().toISOString().substring(0, 7),
                calculationType: 'fixed',
                pfEnabled: true,
                esiEnabled: true,
                ptEnabled: true,
                tdsEnabled: true,
                payslipFormat: 'format1',
                lockDate: 25
            });
        }
        res.json(settings);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load payroll settings', error: error.message });
    }
};

exports.updateSettings = async (req, res) => {
    try {
        let settings = await PayrollSettings.findOne();
        if (!settings) {
            settings = new PayrollSettings(req.body);
            await settings.save();
        } else {
            Object.assign(settings, req.body);
            await settings.save();
        }
        await writePayrollAudit(req, 'SETTINGS_UPDATED', 'Updated global payroll settings', settings._id, 'PayrollSettings');
        res.json(settings);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update payroll settings', error: error.message });
    }
};

// ─── PAYROLL MONTH RUNS ─────────────────────────────────────────────────────

exports.getRuns = async (req, res) => {
    try {
        const runs = await PayrollRun.find().sort({ month: -1 }).lean();
        res.json(runs);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load payroll runs', error: error.message });
    }
};

exports.createRun = async (req, res) => {
    try {
        const { month } = req.body;
        if (!month) {
            return res.status(400).json({ message: 'Month is required' });
        }

        const companyId = await getEffectiveCompanyId(req);

        // Check if run already exists
        const existingRun = await PayrollRun.findOne({ month, companyId }).lean();
        if (existingRun) {
            return res.status(400).json({ message: `Payroll run for ${month} already exists` });
        }

        // Fetch settings
        const settings = await PayrollSettings.findOne({ companyId }).lean() || { calculationType: 'fixed', pfEnabled: true, esiEnabled: true, ptEnabled: true, tdsEnabled: true };

        // Fetch all active/hold employees for this organization
        const employees = await EmployeeProfile.find({ companyId, status: { $in: ['Active', 'Hold'] } }).lean();
        if (employees.length === 0) {
            return res.status(400).json({ message: 'No active employees to generate payroll for' });
        }

        // Create the run
        const payrollRun = await PayrollRun.create({
            month,
            status: 'draft',
            calculatedBy: req.user.id
        });

        // Generate employee summaries
        const summaries = employees.map(emp => {
            const baseStructure = emp.salaryStructure || {};
            const defaultAdjustments = {
                bonus: 0, incentive: 0, arrears: 0, reimbursement: 0,
                loanDeduction: 0, advanceDeduction: 0, unpaidLeaveDeduction: 0, otherDeduction: 0
            };
            
            // System calculates values based on settings
            const calculated = calculateEmployeePayrollValues(baseStructure, defaultAdjustments, settings);

            return {
                payrollRunId: payrollRun._id,
                employeeId: emp._id,
                month,
                status: emp.status,
                basicDetails: {
                    name: emp.name,
                    email: emp.email,
                    dob: emp.dob,
                    pan: emp.pan,
                    aadhaar: emp.aadhaar,
                    uan: emp.uan,
                    pfNumber: emp.pfNumber,
                    esiNumber: emp.esiNumber,
                    bankName: emp.bankName,
                    accountNumber: emp.accountNumber,
                    ifscCode: emp.ifscCode,
                    department: emp.department,
                    designation: emp.designation,
                    workerType: emp.workerType || 'PERMANENT WORKER',
                    employeeType: emp.employeeType || 'ONSITE'
                },
                baseStructure,
                adjustments: defaultAdjustments,
                calculatedValues: calculated,
                paymentDetails: {
                    status: 'pending',
                    paymentMode: '',
                    transactionRef: '',
                    receivedConfirmation: false
                }
            };
        });

        await PayrollEmployeeSummary.insertMany(summaries);
        await writePayrollAudit(req, 'RUN_CREATED', `Initialized payroll run for month ${month}`, payrollRun._id, 'PayrollRun');

        res.status(201).json(payrollRun);
    } catch (error) {
        res.status(500).json({ message: 'Failed to create payroll run', error: error.message });
    }
};

exports.getRunDetails = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id).lean();
        if (!run) {
            return res.status(404).json({ message: 'Payroll run not found' });
        }

        const summaries = await PayrollEmployeeSummary.find({ payrollRunId: run._id })
            .populate('employeeId', 'status salaryStructure')
            .lean();

        res.json({ run, summaries });
    } catch (error) {
        res.status(500).json({ message: 'Failed to load payroll run details', error: error.message });
    }
};

exports.getEmployeeSummary = async (req, res) => {
    try {
        const summary = await PayrollEmployeeSummary.findById(req.params.summaryId).lean();
        if (!summary) {
            return res.status(404).json({ message: 'Employee payroll summary not found' });
        }
        res.json(summary);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load employee payroll summary', error: error.message });
    }
};

exports.updateEmployeeSummary = async (req, res) => {
    try {
        const summary = await PayrollEmployeeSummary.findById(req.params.summaryId);
        if (!summary) {
            return res.status(404).json({ message: 'Employee summary not found' });
        }

        if (await isRunLocked(summary.payrollRunId)) {
            return res.status(400).json({ message: 'Cannot modify employee adjustments/values because this payroll month is locked' });
        }

        const adjustments = req.body.adjustments || summary.adjustments;
        const baseStructure = summary.baseStructure || {};
        const settings = await PayrollSettings.findOne().lean() || { calculationType: 'fixed', pfEnabled: true, esiEnabled: true, ptEnabled: true, tdsEnabled: true };

        const calculated = calculateEmployeePayrollValues(baseStructure, adjustments, settings);

        summary.adjustments = adjustments;
        summary.calculatedValues = calculated;
        
        // Allow overriding basicDetails/status snapshot if admin requested
        if (req.body.basicDetails) {
            summary.basicDetails = { ...summary.basicDetails, ...req.body.basicDetails };
        }
        if (req.body.status) {
            summary.status = req.body.status;
        }

        await summary.save();
        res.json(summary);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update employee summary values', error: error.message });
    }
};

exports.calculateRun = async (req, res) => {
    try {
        const runId = req.params.id;
        if (await isRunLocked(runId)) {
            return res.status(400).json({ message: 'Cannot recalculate because this payroll month is locked' });
        }

        const settings = await PayrollSettings.findOne().lean() || { calculationType: 'fixed', pfEnabled: true, esiEnabled: true, ptEnabled: true, tdsEnabled: true };
        const summaries = await PayrollEmployeeSummary.find({ payrollRunId: runId });

        for (const summary of summaries) {
            summary.calculatedValues = calculateEmployeePayrollValues(
                summary.baseStructure || {},
                summary.adjustments || {},
                settings
            );
            await summary.save();
        }

        await writePayrollAudit(req, 'RUN_RECALCULATED', 'Recalculated salary figures for all run summaries', runId, 'PayrollRun');
        res.json({ message: 'Recalculated successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Recalculation failed', error: error.message });
    }
};

exports.approveRun = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) {
            return res.status(404).json({ message: 'Payroll run not found' });
        }

        if (run.status === 'locked') {
            return res.status(400).json({ message: 'Locked runs are already approved and locked' });
        }

        run.status = 'approved';
        run.approvedBy = req.user.id;
        run.approvedAt = new Date();
        await run.save();

        await writePayrollAudit(req, 'RUN_APPROVED', `Approved payroll run for month ${run.month}`, run._id, 'PayrollRun');
        res.json(run);
    } catch (error) {
        res.status(500).json({ message: 'Failed to approve payroll run', error: error.message });
    }
};

exports.lockRun = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) {
            return res.status(404).json({ message: 'Payroll run not found' });
        }

        run.status = 'locked';
        run.lockedBy = req.user.id;
        run.lockedAt = new Date();
        await run.save();

        await writePayrollAudit(req, 'RUN_LOCKED', `Locked payroll run for month ${run.month}`, run._id, 'PayrollRun');
        res.json(run);
    } catch (error) {
        res.status(500).json({ message: 'Failed to lock payroll run', error: error.message });
    }
};

exports.updatePaymentDetails = async (req, res) => {
    try {
        const summary = await PayrollEmployeeSummary.findById(req.params.summaryId);
        if (!summary) {
            return res.status(404).json({ message: 'Employee summary not found' });
        }

        // Lock constraint: The summary MUST belong to a locked or approved payroll run to record payment details.
        // Wait, the requirement says: "Admin records payment slip after lock". 
        // We can allow recording payment details in locked state. Wait, does payment detail change count as editing the salary? 
        // Salary numbers (calculated values) cannot be edited once locked. But recording transaction references and marking as paid
        // is explicitly allowed after lock!
        
        const run = await PayrollRun.findById(summary.payrollRunId).lean();
        if (!run) {
            return res.status(404).json({ message: 'Run not found' });
        }

        const payment = req.body.paymentDetails || {};
        summary.paymentDetails = {
            status: payment.status || 'paid',
            paymentMode: payment.paymentMode || 'bank',
            paymentDate: payment.paymentDate ? new Date(payment.paymentDate) : new Date(),
            transactionRef: payment.transactionRef || '',
            paidBy: req.user.id,
            receivedConfirmation: payment.receivedConfirmation !== undefined ? Boolean(payment.receivedConfirmation) : false
        };

        await summary.save();
        await writePayrollAudit(req, 'PAYMENT_RECORDED', `Recorded payment slip for ${summary.basicDetails.name} in month ${summary.month}`, summary._id, 'PayrollEmployeeSummary');
        
        res.json(summary);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update payment details', error: error.message });
    }
};

// ─── LETTERS ────────────────────────────────────────────────────────────────

exports.getLetters = async (req, res) => {
    try {
        const letters = await PayrollLetter.find()
            .populate('employeeId', 'name designation')
            .sort({ createdAt: -1 })
            .lean();
        res.json(letters);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load letters', error: error.message });
    }
};

exports.getLetter = async (req, res) => {
    try {
        const letter = await PayrollLetter.findById(req.params.id)
            .populate('employeeId')
            .lean();
        if (!letter) {
            return res.status(404).json({ message: 'Letter not found' });
        }
        res.json(letter);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load letter details', error: error.message });
    }
};

exports.createLetter = async (req, res) => {
    try {
        const { employeeId, type, recipientName, recipientEmail, content, metadata } = req.body;
        const letter = await PayrollLetter.create({
            employeeId: employeeId || null,
            type,
            recipientName,
            recipientEmail,
            content,
            metadata,
            generatedBy: req.user.id
        });

        await writePayrollAudit(req, 'LETTER_GENERATED', `Generated ${type} letter for ${recipientName}`, letter._id, 'PayrollLetter');
        res.status(201).json(letter);
    } catch (error) {
        res.status(500).json({ message: 'Failed to generate letter', error: error.message });
    }
};

exports.deleteLetter = async (req, res) => {
    try {
        const letter = await PayrollLetter.findByIdAndDelete(req.params.id);
        if (!letter) {
            return res.status(404).json({ message: 'Letter not found' });
        }
        await writePayrollAudit(req, 'LETTER_DELETED', `Deleted letter ID ${req.params.id}`, req.params.id, 'PayrollLetter');
        res.json({ message: 'Letter deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to delete letter', error: error.message });
    }
};

// ─── REPORTS ────────────────────────────────────────────────────────────────

exports.getReports = async (req, res) => {
    try {
        const { type, month, employeeId } = req.query;

        if (type === 'monthly-register') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month }).lean();
            return res.json(data);
        }

        if (type === 'employee-history') {
            if (!employeeId) return res.status(400).json({ message: 'Employee ID is required' });
            const data = await PayrollEmployeeSummary.find({ employeeId }).sort({ month: 1 }).lean();
            return res.json(data);
        }

        if (type === 'deductions') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month })
                .select('basicDetails calculatedValues')
                .lean();
            
            // Calculate totals
            const totals = data.reduce((acc, curr) => {
                const cv = curr.calculatedValues || {};
                acc.pf += cv.pf || 0;
                acc.esi += cv.esi || 0;
                acc.pt += cv.pt || 0;
                acc.tds += cv.tds || 0;
                acc.total += (cv.pf || 0) + (cv.esi || 0) + (cv.pt || 0) + (cv.tds || 0);
                return acc;
            }, { pf: 0, esi: 0, pt: 0, tds: 0, total: 0 });

            return res.json({ totals, register: data });
        }

        if (type === 'adjustments') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month })
                .select('basicDetails adjustments')
                .lean();
            
            const totals = data.reduce((acc, curr) => {
                const adj = curr.adjustments || {};
                acc.bonus += adj.bonus || 0;
                acc.incentive += adj.incentive || 0;
                acc.arrears += adj.arrears || 0;
                acc.reimbursement += adj.reimbursement || 0;
                acc.total += (adj.bonus || 0) + (adj.incentive || 0) + (adj.arrears || 0) + (adj.reimbursement || 0);
                return acc;
            }, { bonus: 0, incentive: 0, arrears: 0, reimbursement: 0, total: 0 });

            return res.json({ totals, register: data });
        }

        if (type === 'loans-advances') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month })
                .select('basicDetails adjustments')
                .lean();

            const totals = data.reduce((acc, curr) => {
                const adj = curr.adjustments || {};
                acc.loanDeduction += adj.loanDeduction || 0;
                acc.advanceDeduction += adj.advanceDeduction || 0;
                acc.unpaidLeaveDeduction += adj.unpaidLeaveDeduction || 0;
                acc.total += (adj.loanDeduction || 0) + (adj.advanceDeduction || 0) + (adj.unpaidLeaveDeduction || 0);
                return acc;
            }, { loanDeduction: 0, advanceDeduction: 0, unpaidLeaveDeduction: 0, total: 0 });

            return res.json({ totals, register: data });
        }

        if (type === 'department-wise') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month }).lean();

            const depts = {};
            data.forEach(item => {
                const deptName = item.basicDetails?.department || 'Unassigned';
                const net = item.calculatedValues?.netSalary || 0;
                const gross = item.calculatedValues?.grossSalary || 0;
                const deduction = item.calculatedValues?.totalDeduction || 0;

                if (!depts[deptName]) {
                    depts[deptName] = { department: deptName, net: 0, gross: 0, deduction: 0, count: 0 };
                }
                depts[deptName].net += net;
                depts[deptName].gross += gross;
                depts[deptName].deduction += deduction;
                depts[deptName].count += 1;
            });

            return res.json(Object.values(depts));
        }

        if (type === 'payments') {
            if (!month) return res.status(400).json({ message: 'Month is required' });
            const data = await PayrollEmployeeSummary.find({ month })
                .select('basicDetails calculatedValues paymentDetails')
                .lean();
            
            const summary = data.reduce((acc, curr) => {
                const isPaid = curr.paymentDetails?.status === 'paid';
                const net = curr.calculatedValues?.netSalary || 0;
                if (isPaid) {
                    acc.paidAmount += net;
                    acc.paidCount += 1;
                } else {
                    acc.pendingAmount += net;
                    acc.pendingCount += 1;
                }
                acc.totalAmount += net;
                acc.totalCount += 1;
                return acc;
            }, { paidAmount: 0, paidCount: 0, pendingAmount: 0, pendingCount: 0, totalAmount: 0, totalCount: 0 });

            return res.json({ summary, payments: data });
        }

        res.status(400).json({ message: 'Invalid or missing report type parameter' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to generate report data', error: error.message });
    }
};

// ─── AUDIT LOGS ─────────────────────────────────────────────────────────────

exports.getAuditLogs = async (req, res) => {
    try {
        const logs = await PayrollAuditLog.find()
            .populate('actorId', 'name email role')
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        res.json(logs);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load payroll audit logs', error: error.message });
    }
};

// ─── DEPARTMENTS ─────────────────────────────────────────────────────────────

exports.getDepartments = async (req, res) => {
    try {
        const companyId = await getEffectiveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ message: 'Company context missing' });
        }
        let query = { companyId };
        if (req.query.activeOnly === 'true') {
            query.isActive = { $ne: false };
        }
        let departments = await Department.find(query).sort({ name: 1 }).lean();
        if (departments.length === 0) {
            const defaults = [
                { code: 'DEP001', name: 'Sales Department', description: 'Sales and business development', companyId },
                { code: 'DEP002', name: 'Support Department', description: 'Customer support and service', companyId },
                { code: 'DEP003', name: 'Marketing Department', description: 'Marketing and brand management', companyId },
                { code: 'DEP004', name: 'Accounts Department', description: 'Finance, accounts, and tax', companyId },
                { code: 'DEP005', name: 'HR Department', description: 'Human resources and recruitment', companyId }
            ];
            await Department.insertMany(defaults, { bypassTenant: true });
            departments = await Department.find(query).sort({ name: 1 }).lean();
        }
        res.json(departments);
    } catch (error) {
        console.error('getDepartments error:', error);
        res.status(500).json({ message: 'Failed to load departments', error: error.message });
    }
};

exports.createDepartment = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        if (req.body.code && req.body.code.trim()) {
            const existingCode = await Department.findOne({
                ...(companyId ? { companyId } : {}),
                code: { $regex: new RegExp(`^${escapeRegex(req.body.code.trim())}$`, 'i') }
            }).lean();
            if (existingCode) {
                return res.status(400).json({ message: 'Department with this code already exists' });
            }
        }
        const existing = await Department.findOne({
            ...(companyId ? { companyId } : {}),
            name: { $regex: new RegExp(`^${escapeRegex(req.body.name.trim())}$`, 'i') }
        }).lean();
        if (existing) {
            return res.status(400).json({ message: 'Department with this name already exists' });
        }
        const dept = await Department.create({ ...masterFields(req.body), companyId });
        broadcastCrmUpdate('DEPARTMENT', 'CREATE', dept);
        res.status(201).json(dept);
    } catch (error) {
        res.status(500).json({ message: 'Failed to create department', error: error.message });
    }
};

exports.updateDepartment = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        if (req.body.code && req.body.code.trim()) {
            const existingCode = await Department.findOne({
                ...(companyId ? { companyId } : {}),
                _id: { $ne: req.params.id },
                code: { $regex: new RegExp(`^${escapeRegex(req.body.code.trim())}$`, 'i') }
            }).lean();
            if (existingCode) {
                return res.status(400).json({ message: 'Another department with this code already exists' });
            }
        }
        if (req.body.name) {
            const existing = await Department.findOne({
                ...(companyId ? { companyId } : {}),
                _id: { $ne: req.params.id },
                name: { $regex: new RegExp(`^${escapeRegex(req.body.name.trim())}$`, 'i') }
            }).lean();
            if (existing) {
                return res.status(400).json({ message: 'Another department with this name already exists' });
            }
        }
        const dept = await Department.findByIdAndUpdate(req.params.id, { $set: masterFields(req.body) }, { new: true });
        broadcastCrmUpdate('DEPARTMENT', 'UPDATE', dept);
        res.json(dept);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update department', error: error.message });
    }
};

exports.deleteDepartment = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        const dept = await Department.findById(req.params.id);
        if (!dept) {
            return res.status(404).json({ message: 'Department not found' });
        }
        const empCount = await EmployeeProfile.countDocuments({
            ...(companyId ? { companyId } : {}),
            department: dept.name
        });
        if (empCount > 0) {
            return res.status(400).json({ message: `Cannot delete department because it is currently assigned to ${empCount} employee(s)` });
        }
        await Department.findByIdAndDelete(req.params.id);
        broadcastCrmUpdate('DEPARTMENT', 'DELETE', { id: req.params.id });
        res.json({ message: 'Department deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to delete department', error: error.message });
    }
};

// ─── DESIGNATIONS ────────────────────────────────────────────────────────────

exports.getDesignations = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ message: 'Company context missing' });
        }
        let query = { companyId };
        if (req.query.activeOnly === 'true') {
            query.isActive = { $ne: false };
        }
        let designations = await Designation.find(query).sort({ name: 1 }).lean();
        if (designations.length === 0) {
            const defaults = [
                { code: 'DES001', name: 'Sales Executive', description: 'Sales executive role', companyId },
                { code: 'DES002', name: 'Sales Manager', description: 'Managing sales team', companyId },
                { code: 'DES003', name: 'Accounts Executive', description: 'Finance and billing executive', companyId },
                { code: 'DES004', name: 'HR Manager', description: 'Human resources head', companyId },
                { code: 'DES005', name: 'Software Engineer', description: 'Developer and engineering role', companyId }
            ];
            await Designation.insertMany(defaults, { bypassTenant: true });
            designations = await Designation.find(query).sort({ name: 1 }).lean();
        }
        res.json(designations);
    } catch (error) {
        console.error('getDesignations error:', error);
        res.status(500).json({ message: 'Failed to load designations', error: error.message });
    }
};

exports.createDesignation = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        if (req.body.code && req.body.code.trim()) {
            const existingCode = await Designation.findOne({
                ...(companyId ? { companyId } : {}),
                code: { $regex: new RegExp(`^${escapeRegex(req.body.code.trim())}$`, 'i') }
            }).lean();
            if (existingCode) {
                return res.status(400).json({ message: 'Designation with this code already exists' });
            }
        }
        const existing = await Designation.findOne({
            ...(companyId ? { companyId } : {}),
            name: { $regex: new RegExp(`^${escapeRegex(req.body.name.trim())}$`, 'i') }
        }).lean();
        if (existing) {
            return res.status(400).json({ message: 'Designation with this name already exists' });
        }
        const des = await Designation.create({ ...masterFields(req.body), companyId });
        res.status(201).json(des);
    } catch (error) {
        res.status(500).json({ message: 'Failed to create designation', error: error.message });
    }
};

exports.updateDesignation = async (req, res) => {
    try {
        const companyId = await masterCompanyId(req);
        if (req.body.code && req.body.code.trim()) {
            const existingCode = await Designation.findOne({
                ...(companyId ? { companyId } : {}),
                _id: { $ne: req.params.id },
                code: { $regex: new RegExp(`^${escapeRegex(req.body.code.trim())}$`, 'i') }
            }).lean();
            if (existingCode) {
                return res.status(400).json({ message: 'Another designation with this code already exists' });
            }
        }
        if (req.body.name) {
            const existing = await Designation.findOne({
                ...(companyId ? { companyId } : {}),
                _id: { $ne: req.params.id },
                name: { $regex: new RegExp(`^${escapeRegex(req.body.name.trim())}$`, 'i') }
            }).lean();
            if (existing) {
                return res.status(400).json({ message: 'Another designation with this name already exists' });
            }
        }
        const des = await Designation.findByIdAndUpdate(req.params.id, { $set: masterFields(req.body) }, { new: true });
        res.json(des);
    } catch (error) {
        res.status(500).json({ message: 'Failed to update designation', error: error.message });
    }
};

exports.deleteDesignation = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const des = await Designation.findById(req.params.id);
        if (!des) {
            return res.status(404).json({ message: 'Designation not found' });
        }
        const empCount = await EmployeeProfile.countDocuments({
            ...(companyId ? { companyId } : {}),
            designation: des.name
        });
        if (empCount > 0) {
            return res.status(400).json({ message: `Cannot delete designation because it is currently assigned to ${empCount} employee(s)` });
        }
        await Designation.findByIdAndDelete(req.params.id);
        res.json({ message: 'Designation deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to delete designation', error: error.message });
    }
};

// ─── EMPLOYEE MY PAYSLIPS (For logged-in employees) ───────────────────────

exports.getMyPayslips = async (req, res) => {
    try {
        const userEmail = req.user?.email;
        if (!userEmail) {
            return res.json([]);
        }

        const emailStr = String(userEmail).trim().toLowerCase();
        const escapedEmail = emailStr.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');

        const summaries = await PayrollEmployeeSummary.find({
            'basicDetails.email': { $regex: new RegExp("^" + escapedEmail + "$", "i") }
        })
        .populate({
            path: 'payrollRunId',
            select: 'month status totalNetSalary'
        })
        .sort({ createdAt: -1 })
        .lean();

        const validSummaries = summaries.filter(s => 
            s.payrollRunId && ['approved', 'locked'].includes(s.payrollRunId.status)
        );

        res.json(validSummaries);
    } catch (error) {
        console.error('getMyPayslips error:', error);
        res.status(500).json({ message: 'Failed to load employee payslips', error: error.message });
    }
};

exports.getPublicSettings = async (req, res) => {
    try {
        let settings = await PayrollSettings.findOne().lean();
        if (!settings) {
            settings = { pfEnabled: true, esiEnabled: true, ptEnabled: true, tdsEnabled: true };
        }
        res.json(settings);
    } catch (error) {
        res.status(500).json({ message: 'Failed to load payroll settings', error: error.message });
    }
};

// ─── BATCH ASSIGN BRANCH & EMPLOYEE ID ──────────────────────────────────────
exports.batchAssignBranchAndEmployeeId = async (req, res) => {
    try {
        const { assignments } = req.body; // Array of { employeeId_db: string, branchId: string, customEmployeeId?: string }
        if (!assignments || !Array.isArray(assignments) || assignments.length === 0) {
            return res.status(400).json({ message: 'No employee assignments provided' });
        }

        const Branch = require('../models/Branch');
        const Counter = require('../models/Counter');
        const { syncUserForEmployee } = require('../services/employeeUserService');
        const { syncEmployeeToEngineer } = require('../services/engineerSyncService');

        const companyId = req.user?.companyId;
        const updatedEmployees = [];
        const skipped = [];
        let assetsMoved = 0;
        const assetErrors = [];

        for (const item of assignments) {
            const emp = await EmployeeProfile.findById(item.employeeId_db);
            if (!emp) continue;

            let targetBranchId = item.branchId || emp.branchId;
            if (!targetBranchId) continue;

            const branch = await Branch.findById(targetBranchId).lean();
            if (!branch) continue;

            // A new branch follows the rule of Branch Transfer (services/employeeBranchService.js): it
            // must be one the user may work in, it replaces the old home branch in the employee's
            // branch list, and the change is recorded. A refused employee is left as it is.
            const before = { branchId: emp.branchId, assignedBranches: (emp.assignedBranches || []).map(String) };
            let branchChange = null;
            if (String(emp.branchId || '') !== String(branch._id)) {
                try {
                    branchChange = await checkEmployeeBranchChange({
                        user: req.user,
                        companyId,
                        current: before,
                        next: { branchId: branch._id, assignedBranches: movedAssignedBranches(before, String(branch._id)) }
                    });
                } catch (error) {
                    if (error.name !== 'BranchChangeError') throw error;
                    skipped.push({ employeeId: emp._id, name: emp.name, reason: error.message });
                    continue;
                }
                if (branchChange.changed) emp.assignedBranches = branchChange.after.assignedBranches;
            }

            emp.branchId = branch._id;
            emp.branchPrefix = branch.branchPrefix;

            // Generate Employee ID if empty or custom requested
            if (item.customEmployeeId) {
                emp.employeeId = item.customEmployeeId.trim();
            } else if (!emp.employeeId) {
                const { generateNextUniqueEmployeeId } = require('../utils/employeeIdHelper');
                const { employeeId } = await generateNextUniqueEmployeeId(companyId, branch._id);
                emp.employeeId = employeeId;
            }

            await emp.save();
            if (branchChange?.changed) {
                try {
                    await recordEmployeeBranchChange({ user: req.user, companyId: emp.companyId, employee: emp, change: branchChange, via: 'Batch branch assignment' });
                } catch (auditError) {
                    // No branch change without its audit record: put the branches back.
                    await EmployeeProfile.updateOne(
                        { _id: emp._id },
                        { $set: { branchId: before.branchId || null, assignedBranches: before.assignedBranches } }
                    ).setOptions({ bypassBranch: true });
                    throw auditError;
                }
            }
            await syncUserForEmployee(emp);
            await syncEmployeeToEngineer(emp);
            await require('../services/employeeCustomerService').syncCustomerForEmployee(emp);
            // A new home branch takes their customer and every asset they hold along (as Branch Transfer)
            if (String(before.branchId || '') !== String(branch._id)) {
                const holdings = await moveEmployeeHoldings({
                    req,
                    employee: emp,
                    from: before.branchId ? { _id: before.branchId } : null,
                    to: branch,
                    reason: 'Batch branch assignment'
                });
                assetsMoved += holdings.serials.length;
                if (holdings.error) assetErrors.push(`${emp.name}: ${holdings.error}`);
            }
            updatedEmployees.push(emp);
        }

        await writePayrollAudit(req, 'EMPLOYEE_BATCH_BRANCH_ASSIGN', `Assigned branch and employee ID for ${updatedEmployees.length} employees`, null, 'EmployeeProfile');
        const assetsNote = (assetsMoved ? `; ${assetsMoved} asset${assetsMoved === 1 ? '' : 's'} moved with them` : '')
            + (assetErrors.length ? `; assets not moved for ${assetErrors.join(', ')} (move them in Serial No Transfer > Branch Transfer)` : '');
        res.json({
            message: `Successfully updated ${updatedEmployees.length} employees${skipped.length ? `; ${skipped.length} not changed (no access to the branch)` : ''}${assetsNote}`,
            assetsMoved,
            assetErrors,
            count: updatedEmployees.length,
            skipped
        });
    } catch (error) {
        console.error('batchAssignBranchAndEmployeeId error:', error);
        res.status(500).json({ message: 'Failed to batch assign branch and employee IDs', error: error.message });
    }
};

// ─── REASSIGN REPORTING MANAGER (DRAG & DROP) ────────────────────────────────
exports.updateReportingManager = async (req, res) => {
    try {
        const { id } = req.params;
        const { reportingTo } = req.body; // Can be ObjectId or null

        const emp = await EmployeeProfile.findById(id);
        if (!emp) {
            return res.status(404).json({ message: 'Employee not found' });
        }

        // Prevent circular reporting loop (direct and transitive)
        if (reportingTo) {
            if (String(reportingTo) === String(id)) {
                return res.status(400).json({ message: 'An employee cannot report to themselves' });
            }

            // Traverse up from the target manager to see if they report to the current employee
            let currentManagerId = reportingTo;
            const visited = new Set([String(id)]);
            while (currentManagerId) {
                if (visited.has(String(currentManagerId))) {
                    return res.status(400).json({ message: 'Circular reporting loop detected: The selected manager reports back to this employee' });
                }
                visited.add(String(currentManagerId));

                const manager = await EmployeeProfile.findById(currentManagerId).select('reportingTo').lean();
                if (!manager) break;
                currentManagerId = manager.reportingTo;
            }
        }

        emp.reportingTo = reportingTo || null;
        // Moving an employee under their Sub supervisor makes that person the Main one only.
        if (emp.reportingTo && emp.secondaryReportingTo && String(emp.secondaryReportingTo) === String(emp.reportingTo)) {
            emp.secondaryReportingTo = null;
        }
        await emp.save();

        const populated = await EmployeeProfile.findById(id)
            .populate({ path: 'reportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .lean();

        await writePayrollAudit(req, 'REPORTING_MANAGER_UPDATED', `Reassigned reporting manager for ${emp.name}`, emp._id, 'EmployeeProfile');
        broadcastCrmUpdate('EMPLOYEE', 'UPDATE', populated);
        res.json(populated);
    } catch (error) {
        console.error('updateReportingManager error:', error);
        res.status(500).json({ message: 'Failed to update reporting manager', error: error.message });
    }
};

// ─── VACANT POSITION MANAGE ────────────────────────────────────────────────
exports.createVacantPosition = async (req, res) => {
    try {
        const { name, designation, department, branchId, reportingTo } = req.body;
        const companyId = req.user?.companyId;

        const vacantEmp = await EmployeeProfile.create({
            name: name || `Vacant - ${designation || 'Position'}`,
            designation: designation || 'Open Position',
            department: department || 'General',
            branchId: branchId || null,
            reportingTo: reportingTo || null,
            joiningDate: new Date(),
            status: 'Vacant',
            isVacant: true,
            companyId
        });

        const populated = await EmployeeProfile.findById(vacantEmp._id)
            .populate({ path: 'reportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate({ path: 'secondaryReportingTo', select: 'name email designation', options: { bypassBranch: true } })
            .populate('branchId', 'name code branchPrefix')
            .populate('assignedBranches', 'name code branchPrefix')
            .lean();

        await writePayrollAudit(req, 'VACANT_POSITION_CREATED', `Created vacant position ${vacantEmp.name}`, vacantEmp._id, 'EmployeeProfile');
        broadcastCrmUpdate('EMPLOYEE', 'CREATE', populated);
        res.status(201).json(populated);
    } catch (error) {
        console.error('createVacantPosition error:', error);
        res.status(500).json({ message: 'Failed to create vacant position', error: error.message });
    }
};

// ─── UPDATE KRA & PERFORMANCE METRICS ──────────────────────────────────────
exports.updateEmployeeKra = async (req, res) => {
    try {
        const { id } = req.params;
        const { kraList } = req.body; // Array of KRA items

        const emp = await EmployeeProfile.findById(id);
        if (!emp) {
            return res.status(404).json({ message: 'Employee not found' });
        }

        emp.kraList = kraList || [];
        await emp.save();

        res.json({ message: 'KRA updated successfully', kraList: emp.kraList });
    } catch (error) {
        console.error('updateEmployeeKra error:', error);
        res.status(500).json({ message: 'Failed to update KRA', error: error.message });
    }
};




