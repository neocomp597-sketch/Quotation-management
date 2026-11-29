// Login sessions (controllers/authController.js): a session lasts until the user signs out. Every
// refresh moves its expiry a year ahead; logout, log out of all devices and a bad token still end it.
// Run: npm test (node --test)
process.env.JWT_SECRET = 'test-secret';
delete process.env.JWT_REFRESH_SECRET;
delete process.env.REFRESH_TOKEN_DAYS;
delete process.env.MAX_DEVICE_SESSIONS;

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const auth = require('../controllers/authController');

delete process.env.REDIS_URL; // the database copy of the session is the one under test

const DAY = 24 * 60 * 60 * 1000;
const REFRESH_SECRET = 'test-secret_refresh';
const DEVICE = 'device-1';
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const userId = oid();
const PASSWORD = 'Secret#123';
const passwordHash = bcrypt.hashSync(PASSWORD, 4);

let user;
let db;
const fake = install((q) => {
    const model = q.model.modelName;
    if (model === 'User' && q.op === 'findOne' && q.getFilter().refreshSessions) return db.storedSession ? { _id: userId } : null;
    if (model === 'User' && q.op === 'findOne') return { ...user };
    if (model === 'User' && q.op === 'updateOne') {
        if (db.failWrites) return new Error('write failed');
        return { matchedCount: db.entryExists ? 1 : 0, modifiedCount: db.entryExists ? 1 : 0 };
    }
    if (model === 'Company') return { _id: companyId, isActive: true, status: 'ACTIVE' };
    if (model === 'Branch') return [];
    return null;
});
after(() => fake.restore());

beforeEach(() => {
    fake.reset();
    user = { _id: userId, name: 'Asha', email: 'asha@example.com', role: 'admin', companyId, tokenVersion: 0, status: true, isActive: true, assignedBranches: [], employeeProfileId: oid(), passwordHash };
    db = { storedSession: true, entryExists: true, failWrites: false };
});

const refreshTokenFor = (payload = {}, secret = REFRESH_SECRET) => jwt.sign({ id: String(userId), tokenVersion: 0, deviceId: DEVICE, jti: crypto.randomUUID(), ...payload }, secret);

const makeCookieRes = () => {
    const res = makeRes();
    res.cookies = {};
    res.cleared = [];
    res.cookie = function cookie(name, value, options) { this.cookies[name] = { value, options }; return this; };
    res.clearCookie = function clearCookie(name) { this.cleared.push(name); return this; };
    return res;
};

const refresh = async (token) => {
    const req = { headers: { cookie: `refreshToken=${token}; deviceId=${DEVICE}` }, header: () => undefined, body: {} };
    const res = makeCookieRes();
    await auth.refresh(req, res);
    return res;
};

const updates = () => fake.queries('User', 'updateOne').map((q) => ({ filter: q.getFilter(), update: q.getUpdate() }));
const aboutAYearFromNow = (date) => Math.abs(new Date(date).getTime() - (Date.now() + 365 * DAY)) < 60 * 1000;

test('login gives a refresh token with no expiry date of its own; the stored session runs a year', async () => {
    const res = makeCookieRes();
    await auth.login({ headers: { cookie: `deviceId=${DEVICE}` }, header: () => undefined, body: { email: user.email, password: PASSWORD } }, res);

    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const token = res.cookies.refreshToken.value;
    assert.equal(jwt.decode(token).exp, undefined);
    assert.equal(res.cookies.refreshToken.options.maxAge, 365 * DAY);

    const push = updates().find((u) => u.update.$push)?.update.$push.refreshSessions;
    assert.ok(push, 'the session is stored');
    assert.equal(push.$each[0].tokenHash, hash(token));
    assert.ok(aboutAYearFromNow(push.$each[0].expiresAt));
    // Beyond 20 devices the one used longest ago goes, not the one signed in first.
    assert.deepEqual(push.$sort, { expiresAt: 1 });
    assert.equal(push.$slice, -20);
});

test('every refresh moves the session a year ahead, in place, and restarts the cookie', async () => {
    const token = refreshTokenFor();
    const res = await refresh(token);

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.accessToken);
    const extend = updates().find((u) => u.update.$set?.['refreshSessions.$.expiresAt']);
    assert.ok(extend, 'the expiry is moved');
    assert.deepEqual(extend.filter.refreshSessions.$elemMatch, { deviceId: DEVICE, tokenHash: hash(token) });
    assert.ok(aboutAYearFromNow(extend.update.$set['refreshSessions.$.expiresAt']));
    // Never removed and re-added, so a refresh from another tab at the same moment still finds it.
    assert.ok(!updates().some((u) => u.update.$pull));
    assert.equal(res.cookies.refreshToken.value, token);
    assert.equal(res.cookies.refreshToken.options.maxAge, 365 * DAY);
});

test('a token from before this change is still accepted after its 30-day date has passed', async () => {
    const issued = Math.floor((Date.now() - 31 * DAY) / 1000);
    const res = await refresh(refreshTokenFor({ iat: issued, exp: issued + 30 * 24 * 60 * 60 }));

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.accessToken);
    assert.deepEqual(res.cleared, []);
});

test('a session kept only in the old single-session fields gets its own per-device entry', async () => {
    const token = refreshTokenFor();
    db.storedSession = false;
    db.entryExists = false;
    user.refreshTokenHash = hash(token);
    user.refreshTokenExpiresAt = new Date(Date.now() + 5 * DAY);

    const res = await refresh(token);

    assert.equal(res.statusCode, 200);
    const push = updates().find((u) => u.update.$push)?.update.$push.refreshSessions;
    assert.ok(push, 'the device entry is added');
    assert.equal(push.$each[0].deviceId, DEVICE);
    assert.equal(push.$each[0].tokenHash, hash(token));
    assert.ok(aboutAYearFromNow(push.$each[0].expiresAt));
});

test('a failed write while moving the expiry does not sign the user out', async () => {
    db.failWrites = true;
    const res = await quietly(() => refresh(refreshTokenFor()));

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.accessToken);
});

test('after logout the token is refused: its stored session is gone', async () => {
    db.storedSession = false;
    const res = await refresh(refreshTokenFor());

    assert.equal(res.statusCode, 401);
    assert.ok(res.cleared.includes('refreshToken'));
});

test('after log out of all devices the token is refused (token version moved on)', async () => {
    user.tokenVersion = 1;
    const res = await refresh(refreshTokenFor({ tokenVersion: 0 }));

    assert.equal(res.statusCode, 401);
});

test('a token not signed by the server is refused', async () => {
    const res = await refresh(refreshTokenFor({}, 'someone-else'));

    assert.equal(res.statusCode, 401);
    assert.ok(!updates().length, 'nothing is written');
});

test('a deactivated account is still signed out on its next refresh', async () => {
    user.isActive = false;
    const res = await refresh(refreshTokenFor());

    assert.equal(res.statusCode, 403);
});
