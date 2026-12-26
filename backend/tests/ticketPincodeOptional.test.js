// A ticket raised from Serial No Transfer may have no pincode; other tickets need one
// (client, 2026-12-26). Run: npm test (node --test)
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');
const Ticket = require('../models/Ticket');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const priority = { _id: oid(), name: 'Low', responseSlaHours: 1, resolutionSlaHours: 2 };
const db = install((query) => (query.model.modelName === 'Priority' ? priority : query.model.modelName === 'Counter' ? { seq: 1 } : null));
const realCreate = Ticket.create;
let saved;
Ticket.create = async (data) => { saved = new Ticket(data); await saved.validate(); return saved; };
after(() => { db.restore(); Ticket.create = realCreate; });

const raise = async (body) => {
    saved = null;
    const res = makeRes();
    await quietly(() => ticketController.createTicket({
        user: { id: String(oid()), companyId, role: 'admin', name: 'Admin' },
        body: { customerId: String(oid()), productId: String(oid()), priorityId: String(priority._id), issueTitle: 'No display', ...body }
    }, res));
    return res;
};

test('without a pincode: refused in general, saved from Serial No Transfer', async () => {
    const refused = await raise({});
    assert.equal(refused.statusCode, 400);
    assert.match(refused.body.message, /Pincode/);
    const res = await raise({ pincodeOptional: true });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(saved.pincode, '');
});
