// Type Test: category from MGR2, sub category from MGR3, "Test conducted by" and the email to them
// when a record is created (client, 2026-12-26). Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');

// Replaced before the code under test loads it, so no test can send a real email.
const mailPath = require.resolve('../utils/sendEmail');
let mails;
let mailResult;
require.cache[mailPath] = {
    id: mailPath, filename: mailPath, loaded: true,
    exports: async (mail) => { mails.push(mail); if (mailResult instanceof Error) throw mailResult; return mailResult; }
};
const typeTests = require('../controllers/typeTestController');
const TypeTest = require('../models/TypeTest');
const { runWithTenant } = require('../middlewares/tenantContext');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const ais = { _id: oid(), mgrType: 'MGR2', code: 'AIS', description: 'Air Insulated' };
const rmu = { _id: oid(), mgrType: 'MGR2', code: 'RMU', description: 'Ring Main' };
const panel = { _id: oid(), mgrType: 'MGR3', code: 'PNL', description: 'Panel' };
const product = { _id: oid(), productCode: 'P-1', productName: 'Panel <1>', mgr2: ais, mgr3: panel };
const asha = { _id: oid(), name: 'Asha', email: 'Asha@test.local' };
let created;

const realSave = TypeTest.prototype.save;
TypeTest.prototype.save = async function save() { await this.validate(); created = this; return this; };
const db = install((query) => {
    const { modelName } = query.model;
    if (modelName === 'MGR') return [ais, rmu, panel];
    if (modelName === 'Product') return query.op === 'aggregate' ? [{ _id: { mgr2: ais._id, mgr3: panel._id } }] : [product];
    if (modelName === 'TypeTest' && query.getFilter()._id) return { ...created.toObject(), productId: product, ownerId: asha };
    return null;
});
after(() => { db.restore(); TypeTest.prototype.save = realSave; });
beforeEach(() => { db.reset(); mails = []; mailResult = { success: true }; created = null; });

const user = { id: String(oid()), name: 'Manager', companyId };
const create = async (body = {}) => {
    const res = makeRes();
    const full = { productId: String(product._id), testName: 'Temperature rise', ownerId: String(asha._id), reminderLeadDays: '120, 60, 15', ...body };
    await runWithTenant(companyId, () => typeTests.createTypeTest({ user, body: full }, res));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    return res;
};

test('the form options: MGR2 as categories, MGR3 with the categories its products are in', async () => {
    const res = makeRes();
    await typeTests.getFormOptions({ user, query: {} }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.categories.map((m) => m.code), ['AIS', 'RMU']);
    assert.deepEqual(res.body.subCategories.map((m) => [m.code, m.categoryIds]), [['PNL', [String(ais._id)]]]);
    assert.equal(res.body.products.length, 1);
});

test('creating a record emails the Email ID of the person who conducted the test', async () => {
    const res = await create({ conductedByEmail: 'Lab@Test.local ', ackDocumentUrl: '/uploads/receipt.pdf' });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(created.reminderLeadDays.toObject(), [120, 60, 15]);
    assert.equal(created.ackDocumentUrl, '/uploads/receipt.pdf');
    assert.deepEqual(mails.map((mail) => mail.to), ['lab@test.local']);
    assert.equal(mails[0].variables.category, 'Air Insulated');
    assert.equal(mails[0].variables.sub_category, 'Panel');
    assert.match(mails[0].variables.record_url, /\/type-tests\?open=[0-9a-f]{24}$/);
    assert.ok(mails[0].html.includes('Panel &lt;1&gt;'), 'typed text is escaped');
    assert.ok(mails[0].template_id, 'without a template MSG91 would send the OTP email');
});

test("without an Email ID the person's own email is used", async () => {
    await create();
    assert.deepEqual(mails.map((mail) => mail.to), ['asha@test.local']);
});

test('a wrong Email ID is refused, and a mail failure does not fail the record', async () => {
    assert.equal((await create({ conductedByEmail: 'not-an-email' })).statusCode, 400);
    assert.equal(mails.length, 0);
    mailResult = new Error('mail server down');
    assert.equal((await quietly(() => create())).statusCode, 201);
});
