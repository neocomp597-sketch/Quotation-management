// Customer Master's list leaves out employees' own customer records when it asks to
// (client, 2026-12-02); other screens' pickers still get them. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const customers = require('../controllers/customerController');

const user = { id: String(new mongoose.Types.ObjectId()), companyId: new mongoose.Types.ObjectId(), role: 'admin' };
const db = install((query) => (query.op === 'countDocuments' ? 0 : []));
after(() => db.restore());
beforeEach(() => db.reset());

const listFilter = async (query) => {
    const res = makeRes();
    await customers.getAllCustomers({ user, query, originalUrl: '/api/customers', baseUrl: '/api/customers', path: '/' }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return db.queries('Customer', 'find')[0].getFilter();
};

test("Customer Master's list leaves out employees' records", async () => {
    const filter = await listFilter({ page: '1', limit: '25', search: 'patel', excludeEmployees: 'true' });
    assert.equal(filter.employeeProfileId, null);
    assert.ok('employeeProfileId' in filter);
    assert.ok(filter.$and, 'the search still applies');
});

test('other screens still get every customer, employees included', async () => {
    const filter = await listFilter({ page: '1', limit: '10', search: 'patel' });
    assert.ok(!('employeeProfileId' in filter));
});
