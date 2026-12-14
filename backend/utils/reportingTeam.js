const idOf = (value) => (value ? String(value._id || value) : '');
const emailOf = (value) => String(value || '').toLowerCase().trim();
const addTo = (map, key, value) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
};

/**
 * Everyone who reports to a user, directly or further down, from both places a manager is set: the
 * login's "Reports To" (User.reportsTo) and Employee Master's Reporting To, Main or Sub. A branch of
 * the tree may go from one to the other and back.
 *
 * A login belongs to the employee it is linked to (User.employeeProfileId). The email alone is not
 * enough: an employee without an email of their own, or who shares one, has a login under another
 * address. It still counts as well, for logins not linked yet and for people entered twice in
 * Employee Master, whose login is linked to their other record. Such a login counts by itself only:
 * a shared address may be another person's, whose own team is not the user's.
 *
 * `users` ({ _id, email, reportsTo, employeeProfileId }) and `employees` ({ _id, email, reportingTo,
 * secondaryReportingTo }) are those of the user's company, of every branch. Returns the team without
 * the user: { userIds, employeeIds, emails }, as strings.
 */
const reportingTeamOf = ({ userId, email, users, employees }) => {
    const selfId = idOf(userId);
    const selfEmail = emailOf(email);
    const userById = new Map(users.map((user) => [idOf(user), user]));
    const employeeById = new Map(employees.map((employee) => [idOf(employee), employee]));

    const userIdByEmail = new Map();
    const loginsOfEmployee = new Map();
    const usersUnder = new Map();
    users.forEach((user) => {
        if (emailOf(user.email)) userIdByEmail.set(emailOf(user.email), idOf(user));
        addTo(loginsOfEmployee, idOf(user.employeeProfileId), idOf(user));
        addTo(usersUnder, idOf(user.reportsTo), idOf(user));
    });
    const employeeIdByEmail = new Map();
    const employeesUnder = new Map();
    employees.forEach((employee) => {
        if (emailOf(employee.email)) employeeIdByEmail.set(emailOf(employee.email), idOf(employee));
        new Set([idOf(employee.reportingTo), idOf(employee.secondaryReportingTo)])
            .forEach((managerId) => addTo(employeesUnder, managerId, idOf(employee)));
    });

    const employeeOfUser = (id, address) => {
        const linked = idOf(userById.get(id)?.employeeProfileId);
        return employeeById.has(linked) ? linked : employeeIdByEmail.get(address);
    };

    const seenUsers = new Set();
    const sameEmailUsers = new Set();
    const seenEmployees = new Set();
    const queue = [];
    const visitUser = (id) => {
        if (!id || seenUsers.has(id)) return;
        seenUsers.add(id);
        queue.push(() => {
            visitEmployee(employeeOfUser(id, id === selfId ? selfEmail : emailOf(userById.get(id)?.email)));
            (usersUnder.get(id) || []).forEach(visitUser);
        });
    };
    const visitEmployee = (id) => {
        if (!id || seenEmployees.has(id)) return;
        seenEmployees.add(id);
        queue.push(() => {
            (loginsOfEmployee.get(id) || []).forEach(visitUser);
            const sameEmail = userIdByEmail.get(emailOf(employeeById.get(id)?.email));
            if (employeeById.has(idOf(userById.get(sameEmail)?.employeeProfileId))) sameEmailUsers.add(sameEmail);
            else visitUser(sameEmail);
            (employeesUnder.get(id) || []).forEach(visitEmployee);
        });
    };
    visitUser(selfId);
    while (queue.length) queue.shift()();

    const selfEmployeeId = employeeOfUser(selfId, selfEmail);
    const userIds = [...new Set([...seenUsers, ...sameEmailUsers])].filter((id) => id !== selfId);
    const employeeIds = [...seenEmployees].filter((id) => id !== selfEmployeeId);
    const emails = new Set([
        ...userIds.map((id) => emailOf(userById.get(id)?.email)),
        ...employeeIds.map((id) => emailOf(employeeById.get(id)?.email))
    ]);
    emails.delete('');
    emails.delete(selfEmail);
    return { userIds, employeeIds, emails: [...emails] };
};

module.exports = { reportingTeamOf };
