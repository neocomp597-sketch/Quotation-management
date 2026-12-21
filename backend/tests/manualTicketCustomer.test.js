// Manual Ticket Registration > Customer Name > Enter Manually: everyone who may raise tickets, without
// the permission of Customer Master; and the ticket's Site Name (client, 2026-12-21).
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');
const Customer = require('../models/Customer');
const Ticket = require('../models/Ticket');
const { getApiRequirement } = require('../config/apiPermissions');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const branchId = oid();
const userId = oid();

let existing; // the customer of that name, if any
let taken; // mobiles and emails other customers have
const db = install((query) => {
    const key = `${query.model.modelName}.${query.op}`;
    const filter = query.getFilter();
    if (key === 'Customer.findOne') {
        if (filter.$or) return existing;
        return taken.includes(filter.mobile || filter.email) ? { _id: oid() } : null;
    }
    return new Error(`unexpected query ${key}`);
});
const realCreate = Customer.create;
let created;
Customer.create = async (doc) => { created.push(doc); return { _id: oid(), ...doc }; };
after(() => { db.restore(); Customer.create = realCreate; });
beforeEach(() => { db.reset(); existing = null; taken = []; created = []; });

const add = async (body) => {
    const res = makeRes();
    const user = { id: String(userId), role: 'employee', companyId, activeBranchId: String(branchId) };
    await ticketController.createTicketCustomer({ user, body }, res);
    return res;
};

test('a new name is added to the branch being worked in', async () => {
    const res = await add({ customerName: '  Shree   Traders ', mobile: '9876543210', email: 'Shop@X.test' });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    const [doc] = created;
    assert.equal(doc.customerName, 'Shree Traders');
    assert.equal(doc.companyName, 'Shree Traders');
    assert.equal(doc.mobile, '9876543210');
    assert.equal(doc.email, 'shop@x.test');
    assert.equal(String(doc.branchId), String(branchId));
    assert.equal(String(doc.companyId), String(companyId));
    assert.equal(String(doc.createdBy), String(userId));
});

test('a customer of that name in the branch is used, not added twice', async () => {
    existing = { _id: oid(), companyName: 'SHREE TRADERS' };
    const res = await add({ customerName: 'Shree Traders' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, existing);
    assert.equal(created.length, 0);

    const filter = db.queries('Customer', 'findOne')[0].getFilter();
    assert.equal(String(filter.companyId), String(companyId));
    assert.deepEqual(filter.branchId.$in.map(String), [String(branchId), 'null']);
    const [{ companyName: pattern }] = filter.$or;
    assert.ok(pattern.test('SHREE  TRADERS '));
    assert.ok(!pattern.test('Shree Traders 2'));
});

test('a mobile or email another customer has does not stop the ticket: it is left out', async () => {
    taken = ['9876543210'];
    const res = await add({ customerName: 'A.B. (Pune)', mobile: '9876543210', email: 'new@x.test' });
    assert.equal(res.statusCode, 201);
    assert.equal(created[0].mobile, undefined);
    assert.equal(created[0].email, 'new@x.test');
});

test('a name is needed, as text', async () => {
    for (const customerName of ['', '   ', undefined, { $ne: null }]) {
        assert.equal((await add({ customerName })).statusCode, 400);
    }
    assert.equal(created.length, 0);
});

test('raising tickets is the only permission it needs', async () => {
    const need = (originalUrl) => getApiRequirement({ method: 'POST', originalUrl });
    assert.deepEqual(await need('/api/csm/tickets/customers'), { anyOf: [['csm_tickets', 'create']] });
    assert.deepEqual(await need('/api/customers'), { anyOf: [['master_customers', 'create']] }, 'Customer Master itself is unchanged');
});

test('Site Name is kept on the ticket as typed, without spaces around it', () => {
    assert.equal(new Ticket({ siteName: '  Araghar Substation ' }).siteName, 'Araghar Substation');
    assert.equal(new Ticket({}).siteName, '');
});
