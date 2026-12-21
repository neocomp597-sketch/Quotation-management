// Run: npm test (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mgrAccessSummary, removedMgrIds, usesAllowedList } from './mgrAccess.js';

const options = [
    { _id: 'ind', mgrType: 'MGR1', code: 'IND' },
    { _id: 'it', mgrType: 'MGR1', code: 'IT' },
    { _id: 'hr', mgrType: 'MGR1', code: 'HR' },
    { _id: 'lap', mgrType: 'MGR2', code: 'LAP' },
    { _id: 'oth', mgrType: 'MGR2', code: 'OTH' },
];

test('a user nothing was removed from sees every value', () => {
    assert.deepEqual(removedMgrIds({}, options), []);
    assert.deepEqual(removedMgrIds({ mgrRemoved: [], mgrAccess: [] }, options), []);
    assert.equal(mgrAccessSummary([], options), '');
});

test('only the removed values are hidden, so a value added later is seen', () => {
    const user = { mgrRemoved: ['it', 'deleted'] };
    assert.deepEqual(removedMgrIds(user, options), ['it']);
    const later = [...options, { _id: 'new', mgrType: 'MGR1', code: 'NEW' }];
    assert.deepEqual(removedMgrIds(user, later), ['it']);
    assert.equal(mgrAccessSummary(['it'], later), 'MGR 1: all except IT');
});

test('an earlier list of allowed values shows as ticks on the levels it limits', () => {
    const user = { mgrAccess: ['ind'] };
    assert.equal(usesAllowedList(user), true);
    assert.deepEqual(removedMgrIds(user, options), ['it', 'hr']);
    assert.equal(mgrAccessSummary(removedMgrIds(user, options), options), 'MGR 1: only IND');
    assert.equal(usesAllowedList({ mgrRemoved: ['it'], mgrAccess: ['ind'] }), false);
});

test('a level with every value removed says so', () => {
    assert.equal(mgrAccessSummary(['lap', 'oth'], options), 'MGR 2: none');
});
