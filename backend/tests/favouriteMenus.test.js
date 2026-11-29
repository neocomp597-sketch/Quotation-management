// Sidebar Favourites (users/favourite-menus in controllers/userController.js): what is saved for the
// user. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const userController = require('../controllers/userController');

const userId = new mongoose.Types.ObjectId();
let saved;
const db = install((query) => {
    if (query.model.modelName !== 'User') return new Error(`unexpected query ${query.model.modelName}.${query.op}`);
    if (query.op === 'findOneAndUpdate') {
        saved = query.getUpdate().$set.favouriteMenus;
        return { _id: userId, favouriteMenus: saved };
    }
    if (query.op === 'findOne') return { _id: userId, favouriteMenus: saved };
    return new Error(`unexpected query User.${query.op}`);
});
after(() => db.restore());
beforeEach(() => { db.reset(); saved = undefined; });

const save = async (paths) => {
    const res = makeRes();
    await userController.updateFavouriteMenus({ user: { id: String(userId) }, body: { paths } }, res);
    return res;
};

test('the starred paths are saved in order, without repeats or blanks', async () => {
    const res = await save(['/quotations?status=pending_approval', ' /own-assets/mine ', '/quotations?status=pending_approval', '', 42]);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.paths, ['/quotations?status=pending_approval', '/own-assets/mine']);
});

test('only paths inside the app are kept', async () => {
    const res = await save(['https://evil.example/x', '//evil.example', 'quotations', '/inventory/dashboard']);
    assert.deepEqual(res.body.paths, ['/inventory/dashboard']);
});

test('at most 30 are kept', async () => {
    const res = await save(Array.from({ length: 40 }, (_, i) => `/page-${i}`));
    assert.equal(res.body.paths.length, 30);
    assert.equal(res.body.paths[29], '/page-29');
});

test('anything but a list is refused and nothing is saved', async () => {
    const res = await save('/quotations');
    assert.equal(res.statusCode, 400);
    assert.equal(db.queries('User').length, 0);
});

test('the saved list is read back', async () => {
    saved = ['/own-assets/team'];
    const res = makeRes();
    await userController.getFavouriteMenus({ user: { id: String(userId) } }, res);
    assert.deepEqual(res.body, { paths: ['/own-assets/team'] });
});
