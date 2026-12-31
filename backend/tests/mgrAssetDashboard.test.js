// MGR Asset Dashboard (serialTransferController.mgrAssetSummary): serial counts per product, each
// product with its MGR 1-5, and who may open it. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const serialTransfers = require('../controllers/serialTransferController');
const { resolvePermissions } = require('../config/authorization');
const { getApiRequirement } = require('../config/apiPermissions');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const it = { _id: oid(), code: 'IT', description: 'IT Hardware' };
const laptops = { _id: oid(), code: 'LAP', description: 'Laptops' };
const laptop = { _id: oid(), productCode: 'LAP-01', productName: 'Laptop', description: '', mgr1: it, mgr2: laptops };
const monitor = { _id: oid(), productCode: 'MON-22', productName: 'Monitor', description: '', mgr1: it };
const deletedProductId = oid();
// Product MGR Master: the values above and two no serial carries yet.
const ais = { _id: oid(), mgrType: 'MGR2', code: 'AIS', description: 'Air Insulated' };
const rmu = { _id: oid(), mgrType: 'MGR2', code: 'RMU', description: '' };
const master = [{ ...it, mgrType: 'MGR1' }, { ...laptops, mgrType: 'MGR2' }, ais, rmu];
let saved; // the request user's saved MGR access

// What the Asset aggregation answers: counts per linked product, per code of unlinked serials.
const rows = [
    { _id: { productId: laptop._id, productCode: '' }, count: 3, productName: 'Laptop' },
    { _id: { productId: monitor._id, productCode: '' }, count: 2, productName: 'Monitor' },
    { _id: { productId: null, productCode: ' mon-22 ' }, count: 1, productName: 'old text' },
    { _id: { productId: null, productCode: 'ZZZ-9' }, count: 1, productName: 'Mystery item' },
    { _id: { productId: deletedProductId, productCode: '' }, count: 4, productName: 'Old printer' }
];

const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'Asset' && query.op === 'aggregate') return rows;
    if (name === 'Product' && query.op === 'find') {
        const filter = query.getFilter();
        if (filter._id) return [laptop, monitor];
        // Unlinked serials are matched by product code (loadProductsByCode)
        return [laptop, monitor].filter((product) => filter.$or.some((condition) => condition.productCode.test(product.productCode)));
    }
    if (name === 'MGR' && query.op === 'find') {
        const ids = query.getFilter()._id?.$in?.map(String);
        return ids ? master.filter((mgr) => ids.includes(String(mgr._id))) : master;
    }
    if (name === 'User' && query.op === 'findOne') return saved;
    return [];
});
after(() => db.restore());
beforeEach(() => { db.reset(); saved = null; });

const admin = { id: String(oid()), companyId, role: 'admin', name: 'Admin' };
const summary = async (query = {}, user = admin) => {
    const res = makeRes();
    await serialTransfers.mgrAssetSummary({ user, query }, res);
    return res;
};

test('counts serials per product, a serial without a product link counted with the product of its code', async () => {
    const res = await summary();
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.total, 11);
    const counts = Object.fromEntries(res.body.products.map((product) => [product.productName, product.count]));
    assert.deepEqual(counts, { 'Old printer': 4, Laptop: 3, Monitor: 3, 'Mystery item': 1 });
    // Most serials first
    assert.deepEqual(res.body.products.map((product) => product.count), [4, 3, 3, 1]);
});

test('a serial of a product since deleted is counted with the product of its code', async () => {
    rows.push({ _id: { productId: deletedProductId, productCode: 'lap-01' }, count: 5, productName: 'Lenovo V14' });
    try {
        const { body } = await summary();
        assert.equal(body.products.find((product) => product.productName === 'Laptop').count, 8);
        assert.equal(body.total, 16);
    } finally { rows.pop(); }
});

test('each product carries its MGR 1-5 ids, with the MGR values listed once', async () => {
    const { body } = await summary();
    const byName = Object.fromEntries(body.products.map((product) => [product.productName, product]));
    assert.deepEqual(byName.Laptop.mgr, { mgr1: String(it._id), mgr2: String(laptops._id), mgr3: null, mgr4: null, mgr5: null });
    assert.equal(byName.Monitor.mgr.mgr1, String(it._id));
    assert.equal(byName['Mystery item'].mgr.mgr1, null);
    assert.equal(byName['Old printer'].mgr.mgr1, null);
    assert.deepEqual(body.mgrs.filter((mgr) => mgr.code === 'IT' || mgr.code === 'LAP').map((mgr) => [mgr.level, mgr.code]).sort(), [['mgr1', 'IT'], ['mgr2', 'LAP']]);
    assert.equal(new Set(body.mgrs.map((mgr) => mgr._id)).size, body.mgrs.length);
    assert.equal(body.mgrAccess, null);
});

test('every active value of Product MGR Master is listed for the dropdowns, also one no serial carries', async () => {
    const { body } = await summary();
    assert.deepEqual(body.mgrs.map((mgr) => [mgr.level, mgr.code]).sort(), [['mgr1', 'IT'], ['mgr2', 'AIS'], ['mgr2', 'LAP'], ['mgr2', 'RMU']]);
    assert.deepEqual(body.mgrs.find((mgr) => mgr.code === 'AIS'), { _id: String(ais._id), level: 'mgr2', code: 'AIS', description: 'Air Insulated' });
    // The company's values, the inactive ones left out
    const [masterQuery] = db.queries('MGR', 'find');
    assert.deepEqual(masterQuery.getFilter(), { companyId, status: { $ne: 'Inactive' } });
});

test("a value removed from the user's MGR access is not offered", async () => {
    const userId = oid();
    saved = { _id: userId, mgrRemoved: [ais._id], mgrAccess: [] };
    const { statusCode, body } = await summary({}, { id: String(userId), companyId, role: 'employee', name: 'Asha' });
    assert.equal(statusCode, 200, JSON.stringify(body));
    assert.deepEqual(body.mgrs.map((mgr) => mgr.code).sort(), ['IT', 'LAP', 'RMU']);
    assert.deepEqual(body.mgrAccess.removed.mgr2.map((mgr) => mgr.code), ['AIS']);
});

test('the status filter goes into the aggregation, and an unknown status is refused', async () => {
    await summary({ status: 'IN_STOCK' });
    const [aggregate] = db.queries('Asset', 'aggregate');
    assert.deepEqual(aggregate.pipeline[0].$match.status, { $in: ['IN_STOCK', null] });

    const res = await summary({ status: 'NOPE' });
    assert.equal(res.statusCode, 400);
});

test('its own switch in Authorization, View only, following Invoice Bulk Upload until saved', async () => {
    const requirement = await getApiRequirement({ method: 'GET', originalUrl: '/api/asset-dashboard/mgr', baseUrl: '/api/asset-dashboard', path: '/mgr', query: {}, body: {} });
    assert.deepEqual(requirement, { anyOf: [['mgr_asset_dashboard', 'view']] });

    assert.equal(resolvePermissions('admin', {}).mgr_asset_dashboard, true);
    assert.equal(resolvePermissions('manager', {}).mgr_asset_dashboard, true);
    assert.equal(resolvePermissions('sales', {}).mgr_asset_dashboard, false);
    assert.equal(resolvePermissions('employee', { master_serials: true }).mgr_asset_dashboard, true);
    assert.equal(resolvePermissions('manager', { master_serials: false }).mgr_asset_dashboard, false);
    assert.equal(resolvePermissions('manager', { master_serials: false, mgr_asset_dashboard: true }).mgr_asset_dashboard, true);
});
