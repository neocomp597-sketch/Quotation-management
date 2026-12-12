// Help (client, 2026-12-12): user manual PDFs of each module. A user sees the manuals of the modules
// they can open; only administrators upload and delete. Run: npm test (node --test)
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { MENU_GROUPS } = require('../config/authorization');
const helpManuals = require('../controllers/helpManualController');

let hidden = [];
const db = install((query) => {
    if (query.model.modelName === 'HiddenHelpManual') return query.op === 'find' ? hidden : { acknowledged: true };
    if (query.model.modelName === 'HelpManual') return query.op === 'find' ? [] : null;
    return new Error(`unexpected query ${query.model.modelName}.${query.op}`);
});
after(() => db.restore());
beforeEach(() => { db.reset(); hidden = []; });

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
    for (const handler of [helpManuals.upload, helpManuals.remove, helpManuals.restoreSupplied]) {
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

const fileRes = () => Object.assign(makeRes(), { headers: {}, setHeader(name, value) { this.headers[name] = value; }, send(body) { this.body = body; return this; } });

test('every module has a manual that comes with ARCRM', async () => {
    assert.deepEqual(helpManuals.SUPPLIED_MANUALS.map((manual) => manual.module), helpManuals.MODULES.map((module) => module.key));
    for (const manual of helpManuals.SUPPLIED_MANUALS) {
        const res = fileRes();
        await helpManuals.openFile(request('admin', {}, { params: { id: manual._id } }), res);
        assert.equal(res.body.subarray(0, 5).toString(), '%PDF-', manual._id);
        assert.equal(res.body.length, manual.size);
    }
});

test('a supplied manual is listed and opened only for the modules the user can open', async () => {
    const permissions = { csm_tickets: true };
    const list = makeRes();
    await helpManuals.list(request('employee', permissions), list);
    assert.deepEqual(list.body.manuals.map((manual) => manual._id), ['supplied-general', 'supplied-csm']);
    const open = fileRes();
    await helpManuals.openFile(request('employee', permissions, { params: { id: 'supplied-csm' } }), open);
    assert.equal(open.headers['Content-Type'], 'application/pdf');
    const refused = fileRes();
    await helpManuals.openFile(request('employee', permissions, { params: { id: 'supplied-admin' } }), refused);
    assert.equal(refused.statusCode, 404);
});

test('a deleted supplied manual is hidden for that company only, and can be brought back', async () => {
    const admin = (extra) => request('admin', {}, extra);
    await helpManuals.remove(admin({ params: { id: 'supplied-tender' } }), makeRes());
    const [hide] = db.queries('HiddenHelpManual', 'updateOne');
    assert.equal(String(hide.getFilter().companyId), String(companyId));
    assert.equal(hide.getFilter().module, 'tender');
    assert.equal(hide.getOptions().upsert, true);
    assert.equal(db.queries('HelpManual', 'deleteOne').length, 0);

    hidden = [{ module: 'tender' }];
    const list = makeRes();
    await helpManuals.list(admin(), list);
    assert.ok(!list.body.manuals.some((manual) => manual.module === 'tender'));
    assert.equal(list.body.hiddenSupplied, 1);
    const gone = fileRes();
    await helpManuals.openFile(admin({ params: { id: 'supplied-tender' } }), gone);
    assert.equal(gone.statusCode, 404);

    await helpManuals.restoreSupplied(admin(), makeRes());
    assert.deepEqual(Object.keys(db.queries('HiddenHelpManual', 'deleteMany')[0].getFilter()), ['companyId']);
});
