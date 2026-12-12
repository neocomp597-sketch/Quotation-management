// Help (client, 2026-12-12): user manual PDFs of each module. A user sees the manuals of the modules
// they can open; only administrators upload and delete. Run: npm test (node --test)
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { MENU_GROUPS } = require('../config/authorization');
const helpManuals = require('../controllers/helpManualController');

const db = install((query) => (query.model.modelName === 'HelpManual'
    ? (query.op === 'find' ? [] : null)
    : new Error(`unexpected query ${query.model.modelName}.${query.op}`)));
after(() => db.restore());
beforeEach(() => db.reset());

const companyId = new mongoose.Types.ObjectId();
// `effectivePermissions` is what permissionMiddleware works out once per request
const request = (role, permissions = {}, extra = {}) => ({ user: { id: String(new mongoose.Types.ObjectId()), role, companyId }, effectivePermissions: permissions, params: {}, body: {}, ...extra });

test('every module belongs to known permission groups', () => {
    const known = new Set(MENU_GROUPS.map((group) => group.key));
    helpManuals.MODULES.forEach((module) => (module.groups || []).forEach((group) => assert.ok(known.has(group), `${module.key}: ${group}`)));
});

test('a user gets the general manuals and those of the modules they can open', async () => {
    const res = makeRes();
    await helpManuals.list(request('employee', { own_assets_mine: true, csm_tickets: true }), res);
    assert.deepEqual(res.body.modules.map((module) => module.key), ['general', 'own_assets', 'csm']);
    assert.equal(res.body.canManage, false);
    const filter = db.queries('HelpManual', 'find')[0].getFilter();
    assert.deepEqual(filter.module.$in, ['general', 'own_assets', 'csm']);
    assert.equal(String(filter.companyId), String(companyId));
});

test('an administrator gets every module and may manage them', async () => {
    const res = makeRes();
    await helpManuals.list(request('admin'), res);
    assert.equal(res.body.modules.length, helpManuals.MODULES.length);
    assert.equal(res.body.canManage, true);
});

test('only an administrator uploads or deletes', async () => {
    for (const handler of [helpManuals.upload, helpManuals.remove]) {
        const res = makeRes();
        await handler(request('manager', { admin_authorization: true }, { params: { id: String(new mongoose.Types.ObjectId()) } }), res);
        assert.equal(res.statusCode, 403);
    }
    assert.equal(db.executed.length, 0);
});

test('a file that is not a PDF is refused, whatever its name', async () => {
    const res = makeRes();
    await helpManuals.upload(request('admin', {}, { body: { module: 'inventory' }, file: { originalname: 'manual.pdf', size: 5, buffer: Buffer.from('hello') } }), res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /not a PDF/);
});
