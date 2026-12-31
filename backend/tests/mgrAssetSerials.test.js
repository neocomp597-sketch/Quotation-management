// MGR Asset Dashboard > an opened MGR value (client, 2026-12-30): its serials with product code, user
// email, branch and the first three attributes, a page at a time. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { listMgrSerials } = require('../controllers/mgrAssetSerialsController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const it = { _id: oid(), code: 'IT' };
const laptopMgr = { _id: oid(), code: 'Laptop' };
const laptop = { _id: oid(), productCode: 'LAP-01', productName: 'Laptop', mgr1: it, mgr4: laptopMgr };
const mouse = { _id: oid(), productCode: 'MOU-01', productName: 'Mouse', mgr1: it };
const chair = { _id: oid(), productCode: 'CHR-01', productName: 'Chair', mgr1: { _id: oid(), code: 'FUR' } };
const employeeId = oid();
const branchId = { name: 'NASHIK', code: 'NSK' };
const row = (serialNumber, extra = {}) => ({ _id: oid(), serialNumber, branchId, ...extra });
const serials = {
    [laptop._id]: [
        row('L1', { customerId: { companyName: 'Asha', email: 'old@x.com', employeeProfileId: employeeId }, attributes: [{ code: 'CPU', value: 'i5' }, { code: 'Brand', value: 'HP' }] }),
        row('L2', { customerId: { companyName: 'Acme', email: 'acme@x.com' } }),
        row('L3')
    ],
    [mouse._id]: [row('M1', { customerNameStr: 'Ravi' }), row('M2')]
};

const db = install((query) => {
    const name = `${query.model.modelName}.${query.op}`;
    if (name === 'Asset.aggregate') return [[mouse, 2], [laptop, 3], [chair, 9]].map(([product, count]) => ({ _id: { productId: product._id, productCode: '' }, count }));
    if (name === 'Product.find') return [laptop, mouse, chair];
    if (name === 'EmployeeProfile.find') return [{ _id: employeeId, name: 'Asha', email: 'asha@x.com' }];
    if (name === 'Attribute.find') return ['Brand', 'CPU', 'HDD', 'RAM'].map((code) => ({ _id: oid(), mgr3Id: laptopMgr._id, code, description: code }));
    if (name === 'Asset.find') {
        const { $or } = query.getFilter().$and[1];
        const { skip = 0, limit } = query.getOptions();
        return serials[$or[0].productId].slice(skip, skip + limit);
    }
    return query.op === 'find' ? [] : null;
});
after(() => db.restore());
beforeEach(() => db.reset());

const list = async (query = {}) => {
    const res = makeRes();
    await listMgrSerials({ user: { id: String(oid()), companyId, role: 'admin' }, query: { level: 'mgr1', group: String(it._id), ...query } }, res);
    return res;
};

test('lists the serials of the value only, products in the order of the counts', async () => {
    const { statusCode, body } = await list();
    assert.equal(statusCode, 200, JSON.stringify(body));
    assert.equal(body.total, 5);
    assert.deepEqual(body.rows.map((r) => [r.productCode, r.serialNumber, r.branch]), [
        ['LAP-01', 'L1', 'NASHIK'], ['LAP-01', 'L2', 'NASHIK'], ['LAP-01', 'L3', 'NASHIK'], ['MOU-01', 'M1', 'NASHIK'], ['MOU-01', 'M2', 'NASHIK']
    ]);
});

test("an employee's email comes from Employee Master, another user's from the customer", async () => {
    const { body } = await list();
    assert.deepEqual(body.rows.map((r) => [r.userEmail, r.userName]), [['asha@x.com', 'Asha'], ['acme@x.com', 'Acme'], ['', ''], ['', 'Ravi'], ['', '']]);
});

test('the first three attributes of the product, with the values of the serial', async () => {
    const { body } = await list();
    assert.deepEqual(body.rows[0].attributes, [{ code: 'Brand', value: 'HP' }, { code: 'CPU', value: 'i5' }, { code: 'HDD', value: '' }]);
    assert.deepEqual(body.rows[3].attributes, []);
});

test('pages run on across products', async () => {
    const pages = await Promise.all([1, 2, 3].map((page) => list({ page, limit: 2 })));
    assert.deepEqual(pages.map(({ body }) => body.rows.map((r) => r.serialNumber)), [['L1', 'L2'], ['L3', 'M1'], ['M2']]);
    assert.equal(pages[0].body.pages, 3);
});

test('the dropdowns and the search narrow the products, and a missing value is refused', async () => {
    assert.equal((await list({ mgr4: String(laptopMgr._id) })).body.total, 3);
    assert.equal((await list({ search: 'mouse' })).body.total, 2);
    assert.equal((await list({ group: '' })).statusCode, 400);
    assert.equal((await list({ level: 'mgr9' })).statusCode, 400);
});
