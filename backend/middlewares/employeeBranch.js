const mongoose = require('mongoose');
const EmployeeProfile = require('../models/EmployeeProfile');
const { tenantStorage, getScopedBranches, isBranchBypassed } = require('./tenantContext');
const { canUseBranch } = require('../utils/branchScope');

/**
 * The Employees screen lists several of the user's branches at once (the branch buttons), but a
 * request works in the branch selected in the header, so opening, editing or deleting a row of
 * another branch answered "Employee not found" (client, 2026-12-12: an ULARIA duplicate could not
 * be deleted from DANI PARK). The request for such an employee runs in the employee's own branch,
 * exactly as if the user had switched to it first. An employee of a branch the user may not use
 * stays "not found". Goes after protect, on /employees/:id routes.
 */
const inEmployeeBranch = async (req, res, next) => {
    try {
        const { id } = req.params;
        const scoped = getScopedBranches();
        if (!scoped || isBranchBypassed() || !mongoose.Types.ObjectId.isValid(id)) return next();

        const employee = await EmployeeProfile.findById(id)
            .select('branchId assignedBranches')
            .setOptions({ bypassBranch: true })
            .lean();
        // An employee without a home branch is reachable from every branch (tenantPlugin).
        if (!employee?.branchId) return next();

        const branches = [employee.branchId, ...(employee.assignedBranches || [])].filter(Boolean).map(String);
        const current = new Set(scoped.map(String));
        if (branches.some((branchId) => current.has(branchId))) return next();

        for (const branchId of branches) {
            if (await canUseBranch(req.user, branchId, req.user?.companyId)) {
                return tenantStorage.run(
                    { ...tenantStorage.getStore(), branchScoped: true, branchIds: [branchId], activeBranchId: branchId },
                    next
                );
            }
        }
        return next();
    } catch (error) {
        return next(error);
    }
};

module.exports = { inEmployeeBranch };
