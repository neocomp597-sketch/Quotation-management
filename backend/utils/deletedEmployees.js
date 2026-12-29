const EmployeeProfile = require('../models/EmployeeProfile');

/**
 * People whose employee record was deleted are not offered in dropdowns (client, 2026-12-04 for
 * Serial No Transfer, 2026-12-29 for every module). Their login and customer record stay, as
 * tickets, transfers and other saved records refer to them.
 */

const companyEmployees = (companyId) => EmployeeProfile.find(companyId ? { companyId } : {})
    .setOptions({ bypassBranch: true });

/** Customer condition: everyone but the customers of deleted employees. */
const customerNotDeletedEmployee = async (companyId) => {
    const ids = await companyEmployees(companyId).distinct('_id');
    return { $or: [{ employeeProfileId: null }, { employeeProfileId: { $in: ids } }] };
};

/**
 * A check for logins: true when the user's employee was deleted. An employee deleted and added again
 * with the same email is an employee, even before their login is linked to the new record.
 */
const deletedEmployeeCheck = async (companyId) => {
    const employees = await companyEmployees(companyId).select('_id email').lean();
    const ids = new Set(employees.map((employee) => String(employee._id)));
    const emailOf = (value) => String(value || '').trim().toLowerCase();
    const emails = new Set(employees.map((employee) => emailOf(employee.email)).filter(Boolean));
    return (user) => Boolean(user?.employeeProfileId)
        && !ids.has(String(user.employeeProfileId))
        && !emails.has(emailOf(user.email));
};

module.exports = { customerNotDeletedEmployee, deletedEmployeeCheck };
