// ULARIA (client, 2026-12-31): a manual ticket needs every product, complaint and Discom field; other
// branches and the standard form do not. Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes, quietly } = require('./helpers/fakeDb');
const ticketController = require('../controllers/ticketController');
const Ticket = require('../models/Ticket');

const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const branchId = oid();
const priority = { _id: oid(), name: 'Low', responseSlaHours: 1, resolutionSlaHours: 2 };
const type = { _id: oid(), name: 'VCB', status: 'Active', details: ['Stuck'] };
const areas = [];
['discom', 'circle', 'division', 'subDivision'].forEach((level, i) => areas.push({ _id: oid(), level, name: level, status: 'Active', parentId: i ? areas[i - 1]._id : null }));
let branchName;
let department;
const db = install((query) => {
    const name = query.model.modelName;
    if (name === 'Priority') return priority;
    if (name === 'Counter') return { seq: 1 };
    if (name === 'Branch') return { _id: branchId, name: branchName };
    if (name === 'User') return { employeeProfileId: branchId };
    if (name === 'EmployeeProfile') return { department };
    if (name === 'ComplaintType') return type;
    if (name === 'DiscomArea') return areas;
    return null;
});
const realCreate = Ticket.create;
let saved;
Ticket.create = async (data) => { saved = new Ticket(data); await saved.validate(); return saved; };
after(() => { db.restore(); Ticket.create = realCreate; });
beforeEach(() => { branchName = 'ULARIA'; department = 'Production'; saved = null; });

const full = () => ({
    serialNumber: 'SN-1', manualProductName: 'VCB', complaintTypeId: String(type._id), complaintDetail: 'Stuck', siteName: 'Substation 1',
    ...Object.fromEntries(areas.map((area) => [`${area.level}Id`, String(area._id)]))
});
const raise = async (body, role = 'admin') => {
    const res = makeRes();
    await quietly(() => ticketController.createTicket({
        user: { id: String(oid()), companyId, role, name: 'Admin', activeBranchId: String(branchId) },
        body: { customerId: String(oid()), priorityId: String(priority._id), issueTitle: 'No display', pincode: '421303', isManual: true, ...body }
    }, res));
    return res;
};

test('ULARIA: an empty manual ticket is refused, naming every field', async () => {
    const res = await raise({});
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /Product Serial No\., Product Name, Type of Complaint, Details of Complaint, Discom, Circle, Division, Sub Division, Site Name/);
    assert.equal(saved, null);
});

test('ULARIA: each field alone is needed, spaces do not count', async () => {
    for (const field of Object.keys(full())) {
        const res = await raise({ ...full(), [field]: field === 'siteName' ? '  ' : '' });
        assert.equal(res.statusCode, 400, field);
    }
    const res = await raise(full());
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(saved.serialNumber, 'SN-1');
    assert.equal(saved.subDivisionName, 'subDivision');
});

test('other branches and the standard form stay as they were', async () => {
    assert.equal((await raise({ isManual: false })).statusCode, 201);
    branchName = 'STC-NASHIK';
    assert.equal((await raise({})).statusCode, 201);
});

test('ULARIA: the IT department may leave them empty, by role or by department', async () => {
    assert.equal((await raise({}, 'it_infra')).statusCode, 201);
    for (department of ['IT', 'Information Technology (IT)', 'EDP & IT, SGCC']) {
        assert.equal((await raise({}, 'employee')).statusCode, 201, department);
    }
    for (department of ['', 'Quality', 'Unit Head']) {
        assert.equal((await raise({}, 'employee')).statusCode, 400, department);
    }
});
