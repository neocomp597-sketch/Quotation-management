// CSM Config > Discom, Circle, Division, Sub Division, Section (client, 2026-12-09): the import
// checks each row's chain, and one row per chain is kept. Run: npm test (node --test)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const importModule = require('../services/importEngine/modules/discomAreas');

const issuesOf = (data) => importModule.validate(data, { issues: [] }).map((issue) => `${issue.field}:${issue.code}`);

test('a full chain passes; a level without the one above it is flagged', () => {
    assert.deepEqual(issuesOf({ discom: 'UPCL', zone: 'Garhwal Zone', circle: 'EUDC Dehradun', division: 'Dehradun(Center)', subDivision: 'Araghar' }), []);
    assert.deepEqual(issuesOf({ discom: 'TPCODL', circle: 'BHUBANESWAR', division: 'Bhubaneswar Electrical Division', divisionCode: 'BED' }), []);
    assert.deepEqual(issuesOf({ discom: 'UPCL', division: 'Dehradun(Center)' }), ['division:MISSING_PARENT']);
    assert.deepEqual(issuesOf({ discom: 'UPCL', zone: 'Garhwal Zone' }), ['zone:MISSING_NAME']);
    assert.deepEqual(issuesOf({ discom: 'UPCL', circle: 'EUDC Dehradun', divisionCode: 'X1' }), ['divisionCode:MISSING_NAME']);
});

test('two rows with the same chain (capitals and spaces aside) are the same row; the zone does not count', () => {
    const key = (data) => importModule.identityKeys(data)[0].key;
    assert.equal(
        key({ discom: 'UPCL', zone: 'Garhwal Zone', circle: 'EUDC  Dehradun', subDivision: undefined }),
        key({ discom: 'upcl', circle: 'eudc dehradun' })
    );
    assert.notEqual(key({ discom: 'UPCL', circle: 'A' }), key({ discom: 'UPCL', circle: 'A', division: 'B' }));
});

test('a row matches only when its whole chain is there already', () => {
    const discom = { _id: 'd1', level: 'discom', name: 'UPCL', parentId: null };
    const circle = { _id: 'c1', level: 'circle', name: 'EUDC Dehradun', parentId: 'd1' };
    const byKey = new Map([['discom||upcl', discom], ['circle|d1|eudc dehradun', circle]]);
    assert.equal(importModule.match({ discom: 'UPCL', circle: 'EUDC Dehradun' }, { byKey }).record, circle);
    assert.equal(importModule.match({ discom: 'UPCL', circle: 'EUDC Dehradun', division: 'New Division' }, { byKey }), null);
});
