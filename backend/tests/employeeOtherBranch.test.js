// The Employees screen lists several branches at once, so opening, editing or deleting a row works
// on an employee of another of the user's branches too (client, 2026-12-12: an ULARIA duplicate
// answered "Employee not found" from DANI PARK). Run: npm test (node --test)
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install, makeRes } = require('./helpers/fakeDb');
const { runWithTenant, getScopedBranches, getActiveBranchId } = require('../middlewares/tenantContext');
const { inEmployeeBranch } = require('../middlewares/employeeBranch');

const id = () => new mongoose.Types.ObjectId();
const companyId = id();
const DANI = id();
const ULARIA = id();
const NASHIK = id();
let employee = null;
const db = install((query) => (query.model.modelName === 'EmployeeProfile' ? employee : new Error(`unexpected query ${query.model.modelName}.${query.op}`)));
after(() => db.restore());
beforeEach(() => db.reset());

const staff = { id: String(id()), role: 'it_infra', companyId, branchId: DANI, assignedBranches: [DANI, ULARIA] };

/** The branches the handler after the middleware runs in, for a user working in DANI PARK. */
const branchOfAction = async (profile) => {
    employee = profile && { _id: id(), ...profile };
    let ran = null;
    await runWithTenant(companyId, () => inEmployeeBranch(
        { user: staff, params: { id: String(employee?._id || id()) } },
        makeRes(),
        (error) => { assert.ifError(error); ran = { scoped: getScopedBranches().map(String), active: getActiveBranchId() }; }
    ), { branchScoped: true, branchIds: [String(DANI)], activeBranchId: String(DANI) });
    return ran;
};

test('an employee of another of the user\'s branches is handled in that branch', async () => {
    assert.deepEqual(await branchOfAction({ branchId: ULARIA, assignedBranches: [ULARIA] }), { scoped: [String(ULARIA)], active: String(ULARIA) });
    assert.equal(db.queries('EmployeeProfile')[0].options.bypassBranch, true);
});

test('an employee of the selected branch, of no branch, or unknown: the selected branch, as before', async () => {
    const here = { scoped: [String(DANI)], active: String(DANI) };
    assert.deepEqual(await branchOfAction({ branchId: DANI, assignedBranches: [DANI] }), here);
    assert.deepEqual(await branchOfAction({ branchId: NASHIK, assignedBranches: [NASHIK, DANI] }), here);
    assert.deepEqual(await branchOfAction({ branchId: null, assignedBranches: [] }), here);
    assert.deepEqual(await branchOfAction(null), here);
});

test('an employee of a branch the user may not use stays out of reach', async () => {
    assert.deepEqual(await branchOfAction({ branchId: NASHIK, assignedBranches: [NASHIK] }), { scoped: [String(DANI)], active: String(DANI) });
});
