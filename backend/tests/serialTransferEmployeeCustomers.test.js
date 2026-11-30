// Serial No Transfer's customer picker finds employees of every branch (searchEmployeeCustomers), so
// Head Office can give a Nashik employee's laptop to their own customer, which My Assets reads
// (client, 2026-11-30). Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const serialTransfers = require('../controllers/serialTransferController');
const { getApiRequirement } = require('../config/apiPermissions');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const nashik = { _id: oid(), name: 'NASHIK', code: 'NSK' };
const employee = (name, extra = {}) => ({ _id: oid(), name, employeeId: '', externalEmployeeCode: '', email: '', status: 'Active', branchId: nashik, ...extra });
const resigned = employee('Ravi Kulkarni', { status: 'Resigned', employeeId: 'NSK002' });
const ravi = employee('Ravi Patil', { employeeId: 'NSK001', externalEmployeeCode: 'SBUI9001', email: 'ravi@example.com' });
const noCustomer = employee('Ravi Shinde');
const customerOf = (person) => ({ _id: oid(), companyName: person.name, externalCode: person.employeeId, employeeProfileId: person._id });
const customers = [customerOf(resigned), customerOf(ravi)];

const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'EmployeeProfile' && query.op === 'find') return [resigned, ravi, noCustomer];
    if (name === 'Customer' && query.op === 'find') return customers;
    return [];
});
after(() => db.restore());
beforeEach(() => db.reset());

const search = async (text) => {
    const res = makeRes();
    await serialTransfers.searchEmployeeCustomers({ user: { id: String(oid()), companyId, role: 'admin' }, query: { search: text } }, res);
    return res;
};

test('employees of every branch, each as their customer, working employees first', async () => {
    const res = await search('ravi');
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.map((row) => row.employee.name), ['Ravi Patil', 'Ravi Kulkarni']);
    const [first] = res.body.data;
    assert.equal(String(first._id), String(customers[1]._id));
    assert.deepEqual(first.employee, {
        _id: ravi._id, name: 'Ravi Patil', employeeId: 'NSK001', externalCode: 'SBUI9001', email: 'ravi@example.com', status: 'Active', branchName: 'NASHIK'
    });
});

test('searches across branches by name, Employee ID, external code and email, leaving vacant positions out', async () => {
    await search('sbui9001');
    const [query] = db.queries('EmployeeProfile', 'find');
    assert.equal(query.getOptions().bypassBranch, true);
    const filter = query.getFilter();
    assert.deepEqual(filter.$or.map((condition) => Object.keys(condition)[0]), ['name', 'employeeId', 'externalEmployeeCode', 'email']);
    assert.deepEqual(filter.isVacant, { $ne: true });
    assert.deepEqual(filter.status, { $ne: 'Vacant' });
    assert.equal(db.queries('Customer', 'find')[0].getOptions().bypassBranch, true);
});

test('a search shorter than two letters asks nothing', async () => {
    const res = await search('r');
    assert.deepEqual(res.body, { data: [] });
    assert.equal(db.executed.length, 0);
});

test('the search needs View on Serial No Transfer', async () => {
    const requirement = await getApiRequirement({ method: 'GET', originalUrl: '/api/serial-transfers/employee-customers', baseUrl: '/api/serial-transfers', path: '/employee-customers', query: {}, body: {} });
    assert.deepEqual(requirement, { anyOf: [['master_serial_transfer', 'view']] });
});
