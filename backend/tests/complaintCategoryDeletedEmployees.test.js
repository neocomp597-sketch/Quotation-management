// Ticket Category from the Details of Complaint, tickets of a serial, and deleted employees left out
// of dropdowns (client, 2026-12-29). Run: npm test (node --test)
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const { categoryOfDetail, COMPLAINT_CATEGORIES } = require('../config/complaintCategories');
const ticketController = require('../controllers/ticketController');
const userController = require('../controllers/userController');
const serialTransferController = require('../controllers/serialTransferController');
const Ticket = require('../models/Ticket');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const priority = { _id: oid(), name: 'Low', responseSlaHours: 1, resolutionSlaHours: 2 };
const type = { _id: oid(), name: 'Relay problem', status: 'Active', details: ['Relay Display Problem', 'Something new'] };
const employee = { _id: oid(), email: 'Back@test.local' };
const users = [
    { _id: oid(), name: 'Working', email: 'w@test.local', employeeProfileId: employee._id },
    { _id: oid(), name: 'Deleted', email: 'gone@test.local', employeeProfileId: oid() },
    { _id: oid(), name: 'Added again', email: 'back@test.local', employeeProfileId: oid() },
    { _id: oid(), name: 'Admin without employee', email: 'a@test.local' }
];
const asset = { _id: oid(), serialNumber: 'CCTV-001' };
const seen = [];
const db = install((query) => {
    seen.push(query);
    switch (query.model.modelName) {
        case 'Priority': return priority;
        case 'Counter': return { seq: 1 };
        case 'ComplaintType': return type;
        case 'EmployeeProfile': return query.op === 'distinct' ? [employee._id] : [employee];
        case 'User': return query.op === 'find' ? users : null;
        case 'Asset': return query.op === 'findOne' ? asset : [];
        case 'Ticket': return query.op === 'find' ? [{ _id: oid(), ticketNo: 'T-2', issueTitle: 'No display', status: 'Open', createdAt: new Date() }] : null;
        default: return query.op === 'find' || query.op === 'distinct' ? [] : null;
    }
});
const realCreate = Ticket.create;
let saved;
Ticket.create = async (data) => { saved = new Ticket(data); await saved.validate(); return saved; };
beforeEach(() => { seen.length = 0; saved = null; });
after(() => { db.restore(); Ticket.create = realCreate; });
const user = { id: String(oid()), companyId, role: 'admin', name: 'Admin' };

test('category of a detail: any case and spacing, the CRM wording, per type, none when not in the sheet', () => {
    assert.equal(categoryOfDetail('Trip catch welding broken'), 'Site');
    assert.equal(categoryOfDetail(' trip  CATCH jam'), 'Site');
    assert.equal(categoryOfDetail('Jaw contact mis-alignment', 'VCB Trolley Problem'), 'Manufacturing');
    assert.equal(categoryOfDetail('Jaw contact mis-alignment', 'Mechanical problem'), 'Vendor');
    assert.equal(categoryOfDetail('Something new'), '');
    assert.deepEqual(COMPLAINT_CATEGORIES, ['Site', 'Vendor', 'Manufacturing', 'Logistics', 'Design']);
});

const raise = async (body) => {
    const res = makeRes();
    await quietly(() => ticketController.createTicket({
        user, body: { customerId: String(oid()), productId: String(oid()), priorityId: String(priority._id), issueTitle: 'x', pincode: '422001', complaintTypeId: String(type._id), ...body }
    }, res));
    return res;
};

test('a ticket keeps the category chosen, gets the one of its detail without one, and refuses another', async () => {
    assert.equal((await raise({ complaintDetail: 'Relay Display Problem' })).statusCode, 201);
    assert.equal(saved.complaintCategory, 'Vendor');
    assert.equal((await raise({ complaintDetail: 'Relay Display Problem', complaintCategory: 'Site' })).statusCode, 201);
    assert.equal(saved.complaintCategory, 'Site');
    const refused = await raise({ complaintDetail: 'Relay Display Problem', complaintCategory: 'Other' });
    assert.equal(refused.statusCode, 400);
});

test('users of deleted employees are left out, except for Authorization', async () => {
    const names = async (query) => {
        const res = makeRes();
        await quietly(() => userController.getAllUsers({ user, query }, res));
        return res.body.map((row) => row.name);
    };
    assert.deepEqual(await names({}), ['Working', 'Added again', 'Admin without employee']);
    assert.equal((await names({ includeDeletedEmployees: 'true' })).length, 4);
});

test("a serial's tickets: by the serial, of every branch, newest first", async () => {
    const res = makeRes();
    await quietly(() => serialTransferController.listSerialTickets({ user, query: {}, params: { assetId: String(asset._id) } }, res));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.data[0].ticketNo, 'T-2');
    const query = seen.find((item) => item.model.modelName === 'Ticket');
    assert.deepEqual(query.options.sort, { createdAt: -1, _id: -1 });
    assert.equal(query.options.bypassBranch, true);
    assert.equal(String(query.getFilter().$or[0].assetId), String(asset._id));
});
