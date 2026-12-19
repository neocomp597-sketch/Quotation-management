const fs = require('fs');
const SystemUpdate = require('../models/SystemUpdate');
const { needsFiles, rowsOfCommits } = require('../utils/commitChangeRows');

/**
 * Fills Daily CRM Changes Update by itself (client, 2026-12-14). The server asks GitHub which commits
 * reached the live branch since the last ones it wrote down, and saves their rows as one release
 * (source "git"). It looks when it starts, which every deploy makes it do, and every ten minutes.
 *
 * The repository is public, so no key is needed; if it becomes private, set GITHUB_TOKEN on the server
 * (read access to the repository's contents).
 */
const REPOSITORY = process.env.CHANGE_LOG_REPOSITORY || 'neocomp597-sketch/Quotation-management';
const BRANCH = process.env.CHANGE_LOG_BRANCH || 'main';
// The last push whose changes were written in config/releaseNotes.json by hand.
const FIRST_BASE = '2d89e17';
const EVERY_MS = 10 * 60 * 1000;
// One request per commit for its files; GitHub allows 60 an hour without a key.
const MAX_FILE_LOOKUPS = 25;
const IST_OFFSET_MS = 330 * 60 * 1000;

const githubJson = async (path) => {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'change-log-sync' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}${path}`, { headers, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
    return response.json();
};

const istDay = (date) => {
    const [year, month, day] = new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10).split('-');
    return `${day}.${month}.${year}`;
};

/**
 * Saves the rows of the commits that are new on the live branch. Returns the saved release, or null
 * when there is nothing new. `getJson` is GitHub's API (a stand-in in the tests).
 */
const syncChangeLog = async ({ getJson = githubJson, now = new Date() } = {}) => {
    const last = await SystemUpdate.findOne({ source: 'git' }).sort({ createdAt: -1 }).select('commit').lean();
    const { commits: found = [] } = await getJson(`/compare/${last?.commit || FIRST_BASE}...${BRANCH}`);
    if (!found.length) return null;
    const head = found.at(-1).sha;

    const commits = found.map((item) => ({ sha: item.sha, message: item.commit?.message || '', parents: item.parents || [], files: null }));
    for (const commit of commits.filter(needsFiles).slice(-MAX_FILE_LOOKUPS)) {
        const detail = await getJson(`/commits/${commit.sha}`);
        commit.files = (detail.files || []).map((file) => file.filename);
    }

    const day = istDay(now);
    const rows = rowsOfCommits(commits);
    const names = [...new Set(rows.map((row) => row.submodule))];
    try {
        return await SystemUpdate.create({
            version: `auto-${head.slice(0, 12)}`,
            source: 'git',
            commit: head,
            title: names.slice(0, 3).join(', ') || 'No visible change',
            message: `Release Updates (${day}): ${names.join(', ') || 'no visible change'}`,
            releaseNotes: names.length > 1 ? names : [],
            detailedChanges: rows.map((row) => ({ date: day, ...row })),
            deployedBy: 'Automatic',
            deployedAt: now,
            // Kept hidden when nothing is to be shown, so the next look starts after these commits.
            isActive: rows.length > 0
        });
    } catch (error) {
        if (error.code === 11000) return null; // another server process saved it first
        throw error;
    }
};

/**
 * The live server, not a developer's computer, which must not write to the log. NODE_ENV alone does
 * not tell: the live one had "development" in its settings, so the log stayed empty there
 * (2026-12-19). It runs in a Docker container, which has the file /.dockerenv; developers run node.
 */
const isLiveServer = ({ nodeEnv = process.env.NODE_ENV, inContainer = fs.existsSync('/.dockerenv') } = {}) => (
    nodeEnv === 'production' || inContainer
);

const startChangeLogSync = ({ live = isLiveServer(), sync = syncChangeLog } = {}) => {
    if (!live) {
        console.log('[Change log] Off: not the live server');
        return null;
    }
    console.log(`[Change log] On: looks for new commits now and every ${EVERY_MS / 60000} minutes`);
    const run = () => sync()
        .then((release) => { if (release?.isActive) console.log(`[Change log] ${release.detailedChanges.length} rows added`); })
        .catch((error) => console.warn('[Change log] Not updated:', error.message));
    run();
    const timer = setInterval(run, EVERY_MS);
    timer.unref();
    return timer;
};

module.exports = { syncChangeLog, startChangeLogSync, isLiveServer };
