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
        return filter.$or.some((condition) => condition.productCode.test('MON-22')) ? [monitor] : [];
    }
    return [];
});
after(() => db.restore());
beforeEach(() => db.reset());

const admin = { id: String(oid()), companyId, role: 'admin', name: 'Admin' };
const summary = async (query = {}) => {
    const res = makeRes();
    await serialTransfers.mgrAssetSummary({ user: admin, query }, res);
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

test('each product carries its MGR 1-5 ids, with the MGR values listed once', async () => {
    const { body } = await summary();
    const byName = Object.fromEntries(body.products.map((product) => [product.productName, product]));
    assert.deepEqual(byName.Laptop.mgr, { mgr1: String(it._id), mgr2: String(laptops._id), mgr3: null, mgr4: null, mgr5: null });
    assert.equal(byName.Monitor.mgr.mgr1, String(it._id));
    assert.equal(byName['Mystery item'].mgr.mgr1, null);
    assert.equal(byName['Old printer'].mgr.mgr1, null);
    assert.deepEqual(body.mgrs.map((mgr) => [mgr.level, mgr.code]).sort(), [['mgr1', 'IT'], ['mgr2', 'LAP']]);
    assert.equal(body.mgrAccess, null);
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
