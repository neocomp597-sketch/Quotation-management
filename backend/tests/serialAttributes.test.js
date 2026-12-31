// Serial No Transfer > a serial > Attribute (client, 2026-12-30): the pop-up offers the Attribute Master
// fields of the product's MGR values, and saves the serial's own values. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const AuditLog = require('../models/AuditLog');
const { getSerialAttributes, saveSerialAttributes } = require('../controllers/serialAttributeController');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const assetId = oid();
const [group, laptop] = [oid(), oid()];
const attribute = (mgr3Id, code, description = code) => ({ _id: oid(), mgr3Id, code, description });
let asset;
let attributes;
let audits;

const db = install((query) => {
    const name = `${query.model.modelName}.${query.op}`;
    if (name === 'Asset.findOne') return asset;
    if (name === 'Asset.updateOne') { asset = { ...asset, ...query.getUpdate().$set }; return { matchedCount: 1 }; }
    if (name === 'Attribute.find') return attributes;
    if (query.op === 'find') return [];
    if (query.op === 'findOne') return null;
    return new Error(`unexpected query ${name}`);
});
const realCreate = AuditLog.create;
AuditLog.create = async (entry) => { audits.push(entry); };
after(() => { db.restore(); AuditLog.create = realCreate; });
beforeEach(() => {
    db.reset();
    audits = [];
    asset = {
        _id: assetId, companyId, serialNumber: 'LAP-1', productCode: 'LAP', status: 'IN_STOCK',
        productId: { _id: oid(), productCode: 'LAP', mgr1: { _id: group, code: 'IT' }, mgr4: { _id: laptop, code: 'Laptop' } }
    };
    attributes = ['Brand', 'CPU', 'HDD', 'RAM', 'Screen Size'].map((code) => attribute(laptop, code));
});

const call = async (handler, body) => {
    const res = makeRes();
    await handler({ user: { id: String(oid()), name: 'Asha', role: 'admin', companyId: String(companyId), allowedBranchIds: null }, params: { assetId: String(assetId) }, query: {}, headers: {}, body }, res);
    return res;
};

test("the fields are the active attributes of the product's MGR values, of every level", async () => {
    const res = await call(getSerialAttributes);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.fields.map((field) => field.code), ['Brand', 'CPU', 'HDD', 'RAM', 'Screen Size']);
    const filter = db.queries('Attribute', 'find')[0].getFilter();
    assert.deepEqual(filter.mgr3Id.$in.map(String), [String(group), String(laptop)]);
    assert.equal(filter.status, 'Active');
});

test('a code with several descriptions is one field that suggests them; higher MGR levels come first', async () => {
    attributes = [attribute(laptop, 'Brand', 'HP'), attribute(laptop, 'brand', 'Dell'), attribute(laptop, 'HDD', 'Hard Disk'), attribute(group, 'Owner')];
    const { fields } = (await call(getSerialAttributes)).body;
    assert.deepEqual(fields.map((field) => [field.code, field.description, field.options]), [
        ['Owner', '', []], ['Brand', '', ['HP', 'Dell']], ['HDD', 'Hard Disk', []]
    ]);
});

test("saving keeps the serial's values, clears blank ones and logs only what changed", async () => {
    asset.attributes = [{ code: 'RAM', value: '8 GB' }, { code: 'CPU', value: 'i5' }, { code: 'Colour', value: 'Grey' }];
    const res = await call(saveSerialAttributes, { attributes: [{ code: 'Brand', value: ' HP ' }, { code: 'RAM', value: '16 GB' }, { code: 'CPU', value: '' }] });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const expected = [{ code: 'Brand', value: 'HP' }, { code: 'RAM', value: '16 GB' }, { code: 'Colour', value: 'Grey' }];
    assert.deepEqual(res.body.asset.attributes, expected, 'a value whose attribute left the master is kept');
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0].oldValue.attributes, [{ code: 'Brand', value: '' }, { code: 'CPU', value: 'i5' }, { code: 'RAM', value: '8 GB' }]);
    assert.deepEqual(audits[0].newValue.attributes, [{ code: 'Brand', value: 'HP' }, { code: 'CPU', value: '' }, { code: 'RAM', value: '16 GB' }]);
});

test('nothing changed: nothing is saved or logged', async () => {
    await call(saveSerialAttributes, { attributes: [{ code: 'Brand', value: '' }] });
    assert.equal(db.queries('Asset', 'updateOne').length, 0);
    assert.equal(audits.length, 0);
});

test('an unknown attribute, a wrong request and a serial out of reach are refused', async () => {
    assert.equal((await call(saveSerialAttributes, { attributes: [{ code: 'Wheels', value: '4' }] })).statusCode, 400);
    assert.equal((await call(saveSerialAttributes, {})).statusCode, 400);
    asset = null;
    assert.equal((await call(getSerialAttributes)).statusCode, 404);
});

test('a product without MGR values has no fields', async () => {
    delete asset.productId.mgr1;
    delete asset.productId.mgr4;
    assert.deepEqual((await call(getSerialAttributes)).body, { fields: [], mgrs: [] });
});
