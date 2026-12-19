// Daily CRM Changes Update fills itself from the commits on the live branch (client, 2026-12-14).
// Run: npm test (node --test)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const SystemUpdate = require('../models/SystemUpdate');
const { rowsOfCommit, rowsOfCommits } = require('../utils/commitChangeRows');
const { syncChangeLog, startChangeLogSync, isLiveServer } = require('../services/changeLogSync');
const systemUpdateController = require('../controllers/systemUpdateController');

const commit = (message, files = ['frontend/src/pages/CSMTickets.jsx'], parents = ['p']) => ({ message, files, parents });

test('"Area: what changed" gives the submodule and the text', () => {
    assert.deepEqual(rowsOfCommit(commit('Raise Ticket: the form keeps the picked branch\n\nDetails for developers')), [
        { module: 'CSM Support', submodule: 'Raise Ticket', changes: 'The form keeps the picked branch.' }
    ]);
    assert.deepEqual(rowsOfCommit(commit('feat(csm): add a filter for the engineer')), [
        { module: 'CSM Support', submodule: 'Tickets Register', changes: 'Add a filter for the engineer.' }
    ]);
});

test('a message that says nothing is replaced by the screens it changed', () => {
    for (const message of ['none', 'thats open', 'i', '']) {
        assert.deepEqual(rowsOfCommit(commit(message, ['backend/controllers/serialTransferController.js', 'frontend/src/pages/SerialNoMaster.jsx'])), [
            { module: 'Inventory', submodule: 'Invoice Bulk Upload, Serial No Transfer', changes: 'Changes in Invoice Bulk Upload and Serial No Transfer.' }
        ]);
    }
});

test('merges, tests, documents and "Log: none" give no row', () => {
    assert.deepEqual(rowsOfCommit(commit("Merge branch 'x'", ['frontend/src/pages/CSMTickets.jsx'], ['a', 'b'])), []);
    assert.deepEqual(rowsOfCommit(commit('Tests for the ticket list sorting', ['backend/tests/ticketListSort.test.js', 'notes.md', 'backend/.env.example'])), []);
    assert.deepEqual(rowsOfCommit(commit('Remove an old key from the server\n\nLog: none')), []);
});

test('"Log:" lines are used as they are written', () => {
    const rows = rowsOfCommit(commit([
        'Own Assets and tickets',
        '',
        'Log: Inventory | Own Assets | The list can be printed',
        'Log: My Team Tickets | Sorted by date',
        'Log: One more change'
    ].join('\n')));
    assert.deepEqual(rows, [
        { module: 'Inventory', submodule: 'Own Assets', changes: 'The list can be printed.' },
        { module: 'CSM Support', submodule: 'My Team Tickets', changes: 'Sorted by date.' },
        { module: 'CSM Support', submodule: 'Tickets Register', changes: 'One more change.' }
    ]);
});

test('newest change first, the same message once; without its files only a clear message counts', () => {
    const rows = rowsOfCommits([
        commit('Help: the first change'), commit('added format and schedule changes'), commit('added format and schedule changes'),
        commit('none', null), commit('Login: the second change', null)
    ]);
    assert.deepEqual(rows.map((row) => row.changes), ['The second change.', 'Added format and schedule changes.', 'The first change.']);
});

// A stand-in for the collection and for GitHub
let saved;
let asked;
let createError;
const real = { findOne: SystemUpdate.findOne, create: SystemUpdate.create };
const query = (value) => { const chain = { sort: () => chain, select: () => chain, lean: async () => value }; return chain; };
beforeEach(() => {
    saved = [];
    asked = [];
    createError = null;
    SystemUpdate.findOne = () => query(saved.at(-1) || null);
    SystemUpdate.create = async (doc) => {
        if (createError) throw createError;
        const invalid = new SystemUpdate(doc).validateSync();
        if (invalid) throw invalid;
        saved.push(doc);
        return doc;
    };
});
after(() => Object.assign(SystemUpdate, real));

const github = (commits) => async (path) => {
    asked.push(path);
    if (path.startsWith('/compare/')) {
        const base = path.slice('/compare/'.length).split('...')[0];
        const from = commits.findIndex((item) => item.sha === base) + 1;
        return { commits: commits.slice(from).map(({ sha, message, parents = [{}] }) => ({ sha, parents, commit: { message } })) };
    }
    return { files: commits.find((item) => path.endsWith(item.sha)).files.map((filename) => ({ filename })) };
};
const HISTORY = [
    { sha: 'aaaaaaaaaaaaaaaa', message: 'Tickets Register: a new column', files: ['frontend/src/pages/CSMTickets.jsx'] },
    { sha: 'bbbbbbbbbbbbbbbb', message: 'none', files: ['frontend/src/pages/Help.jsx'] },
    { sha: 'cccccccccccccccc', message: "Merge branch 'x'", parents: [{}, {}], files: [] }
];

test('a push becomes one release, dated the day it went live in India, and is not written twice', async () => {
    const getJson = github(HISTORY);
    const release = await syncChangeLog({ getJson, now: new Date('2026-12-14T19:00:00Z') });
    assert.equal(release.commit, 'cccccccccccccccc');
    assert.equal(release.source, 'git');
    assert.equal(release.isActive, true);
    assert.deepEqual(release.detailedChanges, [
        { date: '15.12.2026', module: 'Platform', submodule: 'Help', changes: 'Changes in Help.' },
        { date: '15.12.2026', module: 'CSM Support', submodule: 'Tickets Register', changes: 'A new column.' }
    ]);
    assert.equal(asked.filter((path) => path.startsWith('/commits/')).length, 2, 'no file lookup for the merge');

    assert.equal(await syncChangeLog({ getJson }), null);
    assert.equal(saved.length, 1);

    HISTORY.push({ sha: 'dddddddddddddddd', message: 'Login: a clearer message', files: ['frontend/src/pages/Login.jsx'] });
    const next = await syncChangeLog({ getJson });
    assert.deepEqual(next.detailedChanges.map((row) => row.changes), ['A clearer message.']);
});

test('a push with nothing to show is remembered but hidden', async () => {
    const release = await syncChangeLog({ getJson: github([{ sha: 'eeeeeeeeeeeeeeee', message: 'Tests', files: ['backend/tests/a.test.js'] }]) });
    assert.equal(release.isActive, false);
    assert.equal(saved.at(-1).commit, 'eeeeeeeeeeeeeeee');
});

test('another server process saved it first: no error; GitHub not reachable: nothing is written', async () => {
    createError = Object.assign(new Error('duplicate'), { code: 11000 });
    assert.equal(await syncChangeLog({ getJson: github(HISTORY) }), null);
    await assert.rejects(syncChangeLog({ getJson: async () => { throw new Error('GitHub answered 403'); } }), /403/);
    assert.equal(saved.length, 0);
});

test('releases from commits do not open the "System Updated!" popup', async () => {
    let filter;
    SystemUpdate.findOne = (value) => { filter = value; return query({ version: 'v6.10.1' }); };
    let body;
    await systemUpdateController.getLatestUpdate({}, { json: (value) => { body = value; } });
    assert.deepEqual(filter, { isActive: true, source: { $ne: 'git' } });
    assert.equal(body.version, 'v6.10.1');
});

test('runs on the live server whatever its NODE_ENV says, never on a developer\'s computer', () => {
    assert.equal(isLiveServer({ nodeEnv: 'development', inContainer: true }), true, 'the live server on 2026-12-19');
    assert.equal(isLiveServer({ nodeEnv: 'production', inContainer: false }), true);
    assert.equal(isLiveServer({ nodeEnv: 'development', inContainer: false }), false);
    assert.equal(isLiveServer({ nodeEnv: undefined, inContainer: false }), false);

    let looks = 0;
    const sync = async () => { looks += 1; return null; };
    assert.equal(startChangeLogSync({ live: false, sync }), null);
    assert.equal(looks, 0);
    clearInterval(startChangeLogSync({ live: true, sync }));
    assert.equal(looks, 1, 'looks at once, not only after ten minutes');
});
