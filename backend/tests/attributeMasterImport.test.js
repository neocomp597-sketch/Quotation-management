// Attribute Master import: attributes belong to an MGR value of any level, MGR1 to MGR5.
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { install } = require('./helpers/fakeDb');
const attributeMaster = require('../services/importEngine/modules/attributeMaster');

const oid = () => new mongoose.Types.ObjectId();
const user = { companyId: oid() };
const ind = { _id: oid(), mgrType: 'MGR1', code: 'SAME' };
const line = { _id: oid(), mgrType: 'MGR3', code: 'SAME' };
const spare = { _id: oid(), mgrType: 'MGR5', code: 'SP' };
const master = [ind, line, spare];
const color = { _id: oid(), mgr3Id: spare._id, code: 'COLOR', description: 'Red', status: 'Active' };

const db = install((query) => {
    const key = `${query.model.modelName}.${query.op}`;
    const filter = query.getFilter();
    if (key === 'MGR.findOne') return master.find((mgr) => String(mgr._id) === String(filter._id)) || null;
    if (key === 'MGR.find') {
        return master.filter((mgr) => filter.$or.some((level) => level.mgrType === mgr.mgrType
            && level.code.$in.some((code) => code.toUpperCase() === mgr.code)));
    }
    if (key === 'Attribute.find') return [color].filter((a) => filter.mgr3Id.$in.map(String).includes(String(a.mgr3Id)));
    return new Error(`unexpected query ${key}`);
});
after(() => db.restore());
beforeEach(() => db.reset());

const check = async (row, params = {}) => {
    const data = { ...row };
    const context = await attributeMaster.loadContext({ params, user, rows: [data] });
    const issues = attributeMaster.validate(data, { context, params });
    return { data, issues, match: attributeMaster.match(data, context) };
};

test('a code goes to the MGR of its own column, also when two levels share the code', async () => {
    const one = await check({ mgr1Code: 'same', code: 'SIZE', description: 'XL' });
    assert.deepEqual(one.issues, []);
    assert.equal(one.data.mgr3Id, String(ind._id));
    const three = await check({ mgr3Code: 'SAME', code: 'SIZE', description: 'XL' });
    assert.equal(three.data.mgr3Id, String(line._id));
});

test('an attribute the MGR5 already has is updated', async () => {
    const { issues, match } = await check({ mgr5Code: 'SP', code: 'COLOR', description: 'Blue' });
    assert.deepEqual(issues, []);
    assert.equal(match.record, color);
});

test('without a code the MGR chosen on the screen is used, whatever its level', async () => {
    const params = await attributeMaster.resolveParams({ mgr3Id: String(spare._id) }, { user });
    assert.equal(attributeMaster.describeParams(params), 'MGR5: SP');
    const { data, issues } = await check({ code: 'SIZE', description: 'XL' }, params);
    assert.deepEqual(issues, []);
    assert.equal(data.mgr3Id, String(spare._id));
    assert.equal(data.mgr5Code, 'SP');
});

test('imports started before the other levels existed are still of their MGR3', async () => {
    const params = { mgr3Id: String(line._id), mgr3Code: 'SAME' };
    assert.equal(attributeMaster.describeParams(params), 'MGR3: SAME');
    const { data } = await check({ code: 'SIZE', description: 'XL' }, params);
    assert.equal(data.mgr3Code, 'SAME');
});

test('a missing, unknown or double MGR is refused', async () => {
    const row = { code: 'SIZE', description: 'XL' };
    assert.equal((await check(row)).issues[0].code, 'REQUIRED');
    assert.equal((await check({ ...row, mgr2Code: 'SAME' })).issues[0].code, 'NOT_FOUND');
    assert.equal((await check({ ...row, mgr1Code: 'SAME', mgr5Code: 'SP' })).issues[0].code, 'MORE_THAN_ONE_MGR');
});
