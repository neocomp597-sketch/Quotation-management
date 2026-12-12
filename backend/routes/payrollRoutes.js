const express = require('express');
const router = express.Router();
const payrollController = require('../controllers/payrollController');
const { protect } = require('../middlewares/authMiddleware');
const { requirePermission } = require('../middlewares/permissionMiddleware');
const { inEmployeeBranch } = require('../middlewares/employeeBranch');
const PayrollEmployeeSummary = require('../models/PayrollEmployeeSummary');

// Middleware: Enforce admin role for general payroll management actions
const checkAdmin = (req, res, next) => {
    const { isSuperAdminRole } = require('../middlewares/authMiddleware');
    if (req.user && (req.user.role === 'admin' || isSuperAdminRole(req.user.role))) {
        return next();
    }
    return res.status(403).json({ message: 'Only admin can manage payroll' });
};

// Middleware: Allow employee to view only their own payslip summary, while admin has full access
const checkEmployeeSelfOrAdmin = async (req, res, next) => {
    try {
        const { summaryId } = req.params;
        const summary = await PayrollEmployeeSummary.findById(summaryId).lean();
        if (!summary) {
            return res.status(404).json({ message: 'Employee payroll summary not found' });
        }

        // Admins can view everything
        if (req.user && req.user.role === 'admin') {
            return next();
        }

        // Regular users (employees) can only view if their email matches the snapshot email
        if (req.user && req.user.email && summary.basicDetails?.email === req.user.email) {
            return next();
        }

        return res.status(403).json({ message: 'Access denied: You can only view your own payslip' });
    } catch (err) {
        return res.status(500).json({ message: 'Authorization check failed', error: err.message });
    }
};

// All routes are protected by auth token verification
router.use(protect);

// ─── EMPLOYEE PROFILES ─────────────────────────────────────────
router.get('/employees', payrollController.getEmployees);
// Employee Master (add, open, edit, delete) follows Authorization > Master > Employees
// (payroll_employees): `protect` checks Create / Modify / Delete for every request
// (config/apiPermissions.js). Salary stays with administrators (PUT /employees/:id/structure).
router.post('/employees', payrollController.createEmployee);
router.post('/employees/sync-users', checkAdmin, payrollController.syncEmployeeUsers);
router.post('/employees/batch-assign-branch-id', checkAdmin, payrollController.batchAssignBranchAndEmployeeId);
router.post('/employees/vacant-position', checkAdmin, payrollController.createVacantPosition);
router.put('/employees/:id/reporting', checkAdmin, payrollController.updateReportingManager);
router.put('/employees/:id/kra', payrollController.updateEmployeeKra);
// inEmployeeBranch: the list shows several branches, so a row may be of another one than the header's.
router.put('/employees/:id/structure', checkAdmin, inEmployeeBranch, payrollController.updateEmployeeStructure);
// Branch Transfer on Edit Employee: same rule as editing an employee (admin, plus payroll_employees Modify).
router.put('/employees/:id/branch', checkAdmin, inEmployeeBranch, payrollController.transferEmployeeBranch);
router.get('/employees/:id', requirePermission('payroll_employees', 'view'), inEmployeeBranch, payrollController.getEmployee);
router.put('/employees/:id', inEmployeeBranch, payrollController.updateEmployee);
router.delete('/employees/:id', inEmployeeBranch, payrollController.deleteEmployee);

// ─── EMPLOYEE MY PAYSLIPS (Authenticated users) ────────────────────────────
router.get('/my-payslips', payrollController.getMyPayslips);
router.get('/settings/public', payrollController.getPublicSettings);

// ─── SETTINGS (Admin only) ──────────────────────────────────────────────────
router.get('/settings', checkAdmin, payrollController.getSettings);
router.put('/settings', checkAdmin, payrollController.updateSettings);

// ─── MONTHLY PAYROLL RUNS ───────────────────────────────────────────────────
router.get('/runs', checkAdmin, payrollController.getRuns);
router.post('/runs', checkAdmin, payrollController.createRun);
router.get('/runs/:id', checkAdmin, payrollController.getRunDetails);
router.post('/runs/:id/calculate', checkAdmin, payrollController.calculateRun);
router.post('/runs/:id/approve', checkAdmin, payrollController.approveRun);
router.post('/runs/:id/lock', checkAdmin, payrollController.lockRun);

// Employee summary updates (Admin only)
router.put('/runs/:id/employee/:summaryId', checkAdmin, payrollController.updateEmployeeSummary);

// Recording payment slip details (Admin only)
router.put('/runs/:id/employee/:summaryId/payment', checkAdmin, payrollController.updatePaymentDetails);

// View specific employee summary (Admin or Self)
router.get('/runs/:id/employee/:summaryId', checkEmployeeSelfOrAdmin, payrollController.getEmployeeSummary);

// ─── LETTERS (Admin only) ───────────────────────────────────────────────────
router.get('/letters', checkAdmin, payrollController.getLetters);
router.post('/letters', checkAdmin, payrollController.createLetter);
router.get('/letters/:id', checkAdmin, payrollController.getLetter);
router.delete('/letters/:id', checkAdmin, payrollController.deleteLetter);

// ─── REPORTS (Admin only) ───────────────────────────────────────────────────
router.get('/reports', checkAdmin, payrollController.getReports);

// ─── AUDIT LOGS (Admin only) ────────────────────────────────────────────────
router.get('/audit-logs', checkAdmin, payrollController.getAuditLogs);

// ─── DEPARTMENTS ────────────────────────────────────────────────────────────
// Department and Designation Master: protect checks their Create / Modify / Delete switches in
// Authorization (config/apiPermissions.js), so a role given them can use them (2026-11-17).
router.get('/departments', payrollController.getDepartments);
router.post('/departments', payrollController.createDepartment);
router.put('/departments/:id', payrollController.updateDepartment);
router.delete('/departments/:id', payrollController.deleteDepartment);

// ─── DESIGNATIONS ───────────────────────────────────────────────────────────
router.get('/designations', payrollController.getDesignations);
router.post('/designations', payrollController.createDesignation);
router.put('/designations/:id', payrollController.updateDesignation);
router.delete('/designations/:id', payrollController.deleteDesignation);

module.exports = router;
