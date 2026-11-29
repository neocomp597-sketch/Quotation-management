// Live updates (config/socket.js): a change goes only to the signed-in browsers of the record's
// company, and says which kind of record changed, never the record itself. Run: npm test (node --test)
process.env.JWT_SECRET = 'test-secret';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const jwt = require('jsonwebtoken');
const { WebSocket } = require('ws');

const { initSocket, broadcastCrmUpdate, getWss } = require('../config/socket');

const companyA = '64b000000000000000000001';
const companyB = '64b000000000000000000002';
const tokenFor = (claims, options = { expiresIn: '20m' }) => jwt.sign(claims, 'test-secret', options);

let server;
let port;
const clients = {};

const open = (token) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`);
    ws.received = [];
    ws.on('message', (raw) => ws.received.push(JSON.parse(raw.toString())));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const clear = () => Object.values(clients).forEach((ws) => { ws.received.length = 0; });

before(async () => {
    const quiet = console.log;
    console.log = () => {};
    server = http.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    initSocket(server);
    console.log = quiet;
    clients.a = await open(tokenFor({ id: 'u1', role: 'admin', companyId: companyA }));
    // A page left open: its 20-minute access token has run out, it still gets its company's updates.
    clients.aExpired = await open(tokenFor({ id: 'u2', role: 'employee', companyId: companyA, exp: Math.floor(Date.now() / 1000) - 3600 }, {}));
    clients.b = await open(tokenFor({ id: 'u3', role: 'admin', companyId: companyB }));
    clients.superAdmin = await open(tokenFor({ id: 'u4', role: 'super_admin', companyId: null }));
    clients.anonymous = await open(null);
    clients.forged = await open(jwt.sign({ id: 'x', role: 'admin', companyId: companyB }, 'not-the-server-secret'));
});

after(async () => {
    Object.values(clients).forEach((ws) => ws.terminate());
    getWss().close();
    await new Promise((resolve) => server.close(resolve));
});

const silently = (fn) => { const quiet = console.log; console.log = () => {}; try { fn(); } finally { console.log = quiet; } };

test("a change reaches only its company's browsers (and a super admin's), whatever its token's age", async () => {
    clear();
    silently(() => broadcastCrmUpdate('TICKET', 'UPDATE', { _id: 'abc', companyId: { _id: companyA }, customerName: 'Asha Traders', contactPhone: '9800000000' }));
    await settle();

    assert.equal(clients.a.received.length, 1);
    assert.equal(clients.aExpired.received.length, 1);
    assert.equal(clients.superAdmin.received.length, 1);
    assert.equal(clients.b.received.length, 0, 'another company gets nothing');
    assert.equal(clients.anonymous.received.length, 0, 'a browser that is not signed in gets nothing');
    assert.equal(clients.forged.received.length, 0, 'a token the server did not sign gets nothing');
});

test('a message says what changed, never the record', async () => {
    clear();
    silently(() => broadcastCrmUpdate('TICKET', 'UPDATE', { _id: 'abc', companyId: companyA, customerName: 'Asha Traders', contactPhone: '9800000000', timeline: [{ note: 'x' }] }));
    await settle();

    const [message] = clients.a.received;
    assert.equal(message.entity, 'TICKET');
    assert.equal(message.action, 'UPDATE');
    assert.deepEqual(message.data, { _id: 'abc', companyId: companyA });
});

test('a permission change keeps the user and role the browser checks', async () => {
    clear();
    silently(() => broadcastCrmUpdate('PERMISSIONS', 'UPDATE', { companyId: companyB, role: 'sales' }));
    await settle();

    assert.deepEqual(clients.b.received[0].data, { companyId: companyB, role: 'sales' });
    assert.equal(clients.a.received.length, 0);
});

test('a change naming no company (a delete) goes to every signed-in browser, still without the record', async () => {
    clear();
    silently(() => broadcastCrmUpdate('ENQUIRY', 'DELETE', { id: 'e1' }));
    await settle();

    for (const name of ['a', 'aExpired', 'b', 'superAdmin']) assert.equal(clients[name].received.length, 1, name);
    assert.equal(clients.anonymous.received.length, 0);
    assert.deepEqual(clients.b.received[0].data, { id: 'e1' });
});
