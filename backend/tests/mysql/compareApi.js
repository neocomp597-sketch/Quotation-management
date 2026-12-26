// Starts the whole app twice, on MongoDB and on MySQL with the same (fake) data, calls every GET
// route on both and compares the answers and the time they took.
//   TEST_MONGO_URI=... TEST_MYSQL_URI=... node tests/mysql/compareApi.js
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

const SECRET = 'compare-api-test';
const appFile = path.join(__dirname, '..', '..', 'server.js');

if (process.argv[2] === 'serve') {
    const app = require(appFile);
    const mongoose = require('mongoose');
    const routes = [];
    const walk = (stack, prefix) => stack.forEach((layer) => {
        if (layer.route) { [].concat(layer.route.path).forEach((p) => Object.keys(layer.route.methods).forEach((method) => routes.push(`${method} ${prefix}${p}`))); } else if (layer.handle && layer.handle.stack) {
            const at = layer.regexp.source.replace('\\/?(?=\\/|$)', '').replace(/^\^/, '').replace(/\\\//g, '/').replace(/\\-/g, '-').replace('(?:/|$)', '').replace(/\\/g, '');
            walk(layer.handle.stack, prefix + (at === '' || at === '?(?=/|$)' ? '' : at));
        }
    });
    walk(app._router.stack, '');
    app.get('/__counts', async (req, res) => { const out = {}; for (const model of Object.values(mongoose.models)) out[model.collection.name] = await model.collection.countDocuments({}); res.json(out); });
    app.get('/__routes', (req, res) => res.json(routes));
    // Added after the catch-all, so it has to be moved to the front.
    app._router.stack.splice(2, 0, ...app._router.stack.splice(-2));
    mongoose.connection.asPromise().then(async () => { await Promise.all(Object.values(mongoose.models).map((m) => m.init().catch((e) => console.log('init', m.modelName, e.message)))); setTimeout(() => app.listen(Number(process.env.PORT), '127.0.0.1', () => process.send('ready')), 4000); });
    return;
}

const jwt = require('jsonwebtoken');
const start = (port, uri) => new Promise((resolve, reject) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PORT: port, DATABASE_URL: uri, JWT_SECRET: SECRET, JWT_REFRESH_SECRET: SECRET, DISABLE_SCHEDULER: 'true', SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: 'x', MEMORY_CACHE_MAX_KEYS: '0', AUTH_USER_CACHE_TTL_SECONDS: '1' };
    const child = spawn(process.execPath, [__filename, 'serve'], { env, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const log = []; child.stdout.on('data', (d) => log.push(d)); child.stderr.on('data', (d) => log.push(d));
    child.log = () => Buffer.concat(log).toString();
    child.on('message', () => resolve(child)); child.on('exit', (c) => reject(new Error(`server stopped (${c})\n${child.log().slice(-3000)}`)));
});

const VOLATILE = /"passwordHash":"[^"]*"|"(?:[^"]*(?:generatedAt|timestamp|uptime|lastSeen|serverTime|requestId|responseTime|durationMs|latency)[^"]*)":(?:"[^"]*"|[\d.]+)/g;
const sorted = (v, loose) => {
    if (Array.isArray(v)) { const l = v.map((x) => sorted(x, loose)); return loose ? l.map((x) => JSON.stringify(x)).sort() : l; }
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k], loose)]));
    return typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(11)) : v;
};
const today = new Date().toISOString().slice(0, 13);
const text = (body, loose) => JSON.stringify(sorted(body, loose)).replace(VOLATILE, '').replaceAll(new RegExp(`${today}:\\d\\d:\\d\\d\\.\\d{3}Z`, 'g'), 'NOW').replace(/"6[0-9a-f]{23}"/g, '"NEW"').replace(/ObjectId\('6[0-9a-f]{23}'\)/g, 'NEW');

const main = async () => {
    const ports = [4811, 4812];
    const servers = await Promise.all([start(ports[0], process.env.TEST_MONGO_URI), start(ports[1], process.env.TEST_MYSQL_URI)]);
    const base = ports.map((p) => `http://127.0.0.1:${p}`);
    const hex = (m, i) => `${Buffer.from(m.padEnd(6, '_').slice(0, 6)).toString('hex')}${String(m.length).padStart(4, '0')}${i.toString(16).padStart(8, '0')}`;
    const tokens = { super: 0, admin: 1, staff: 5 };
    for (const k of Object.keys(tokens)) tokens[k] = jwt.sign({ id: hex('User', tokens[k]), tokenVersion: 0, jti: k }, SECRET);
    const call = async (i, url, who, method = 'get', data) => {
        const at = performance.now();
        try {
            const r = await fetch(base[i] + url, { method: method.toUpperCase(), ...(data ? { body: JSON.stringify(data) } : {}), headers: { authorization: `Bearer ${tokens[who]}`, 'x-company-id': hex('Company', 0), ...(data ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(25000) });
            const type = r.headers.get('content-type') || ''; const raw = Buffer.from(await r.arrayBuffer());
            let body; try { body = /json/.test(type) ? JSON.parse(raw) : /text|csv|html/.test(type) ? raw.toString() : `${type} file`; } catch { body = raw.toString(); }
            return { status: r.status, body, ms: performance.now() - at };
        } catch (e) { return { status: 0, body: e.message, ms: performance.now() - at }; }
    };
    const all = [...new Set(await (await fetch(`${base[0]}/__routes`)).json())].filter((r) => / \/api/.test(r) && !/refresh|github|stream|supabase/.test(r));
    const routes = all.filter((r) => r.startsWith('get ')).map((r) => r.slice(4));
    const firstIds = new Map();
    const results = [];
    const check = async (url, who, method, data, url2 = url, data2 = data) => {
        const [a, b] = await Promise.all([call(0, url, who, method, data), call(1, url2, who, method, data2)]);
        const kind = a.status !== b.status ? 'STATUS' : text(a.body) === text(b.body) ? 'same' : text(a.body, true) === text(b.body, true) ? 'order' : 'DIFFERENT';
        results.push({ url: method ? `${method} ${url}` : url, who, kind, a, b });
        return a;
    };
    const findId = (body) => { const m = /"_id":"([0-9a-f]{24})"/.exec(JSON.stringify(body)); return m && m[1]; };
    const workers = async (list, fn, n = 3) => { const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); };
    await workers(routes.filter((r) => !r.includes(':')), async (r) => {
        const a = await check(r, 'super'); const found = a.status === 200 && findId(a.body); if (found) firstIds.set(r.replace(/\/$/, ''), found);
        await check(r, 'admin'); await check(r, 'staff');
        for (const q of ['?page=2&limit=10&search=pu', '?search=motor%20(3hp)&sortBy=createdAt&sortOrder=asc&limit=25', '?status=Active&from=2025-06-01&to=2026-06-30&startDate=2025-06-01&endDate=2026-06-30', '?q=CUS-12&page=1&limit=5']) await check(r + q, 'admin');
    });
    await workers(routes.filter((r) => r.includes(':')), async (r) => {
        const parent = r.slice(0, r.indexOf('/:'));
        const found = firstIds.get(parent) || [...firstIds].find(([k]) => k.startsWith(parent))?.[1] || hex('Ticket', 3);
        await check(r.replace(/:\w+(\([^)]*\))?\??/g, found), 'super'); await check(r.replace(/:\w+(\([^)]*\))?\??/g, found), 'admin');
    });
    // Create, change and delete, one request at a time: bodies are existing records with a few changes.
    const skip = /login|logout|auth|password|otp|send|email|upload|import|webhook|generate|sync|impersonat|session/i;
    const listed = async (parent, side) => { const a = await call(side, `${parent}?limit=5`, 'super'); const found = a.body && (Array.isArray(a.body) ? a.body : Object.values(a.body).find((v) => Array.isArray(v) && v[0] && v[0]._id)); return found && found[0] && typeof found[0] === 'object' ? found[0] : null; };
    const writes = all.filter((r) => !r.startsWith('get ') && !skip.test(r)).map((r) => r.split(' ')).sort((x, y) => ['post', 'put', 'patch', 'delete'].indexOf(x[0]) - ['post', 'put', 'patch', 'delete'].indexOf(y[0]));
    const failed = [];
    const expiring = ['importjobs', 'importjobrows', 'apirequestlogs', 'requestlocks']; // removed on a timer, not at the same second
    for (const [method, route] of writes) {
        const parent = (route.includes('/:') ? route.slice(0, route.indexOf('/:')) : route).replace(/\/$/, '');
        const [sample, sample2] = await Promise.all([listed(parent, 0), listed(parent, 1)]);
        // A record created a moment ago has another id on each side; an old one is asked for by the same id.
        const isNew = (d) => d && /^6/.test(d._id);
        const id1 = (sample && sample._id) || firstIds.get(parent) || hex('Ticket', 3);
        const id2 = isNew(sample) && isNew(sample2) ? sample2._id : id1;
        const [url, url2] = [id1, id2].map((x) => route.replace(/:\w+(\([^)]*\))?\??/g, x));
        const { _id, __v, createdAt, updatedAt, ...rest } = sample || {};
        const plain = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, v && typeof v === 'object' && v._id ? v._id : v]));
        const unique = Object.fromEntries(Object.entries(plain).map(([k, v]) => [k, typeof v === 'string' && /code|name|number|no$|email|serial|title/i.test(k) ? (/email/i.test(k) ? `new${results.length}@test.local` : `New ${results.length}`) : v]));
        const bodies = method === 'delete' ? [undefined] : method === 'post' ? [unique, { name: `Made ${results.length}`, status: 'Active' }] : [{ ...plain, remarks: 'changed', description: 'changed' }, { status: 'Active', name: `Edit ${results.length}` }];
        for (const data of bodies) await check(url, 'super', method, data, url2);
    }
    const [ca, cb] = await Promise.all(base.map(async (u) => (await fetch(`${u}/__counts`)).json()));
    for (const k of Object.keys(ca)) if (ca[k] !== cb[k] && !expiring.includes(k)) failed.push(`${k}: mongo ${ca[k]}, mysql ${cb[k]}`);
    const done = results.filter((r) => / /.test(r.url));
    console.log(`writes: ${writes.length} routes, ${done.length} calls, ${done.filter((r) => r.a.status < 300).length} succeeded on MongoDB, ${done.filter((r) => r.b.status < 300).length} on MySQL. Row counts: ${failed.length ? failed.join('; ') : 'the same in every table'}`);
    const tally = {}; const codes = {};
    results.forEach((r) => { tally[r.kind] = (tally[r.kind] || 0) + 1; codes[r.a.status] = (codes[r.a.status] || 0) + 1; });
    const shown = new Set();
    for (const r of results.filter((x) => x.kind !== 'same')) {
        const key = `${r.url.split('?')[0]} ${r.kind}`; if (shown.has(key)) continue; shown.add(key);
        const [x, y] = [text(r.a.body), text(r.b.body)]; let i = 0; while (i < x.length && x[i] === y[i]) i += 1;
        console.log(`${r.kind} [${r.who}] ${r.url} ${r.a.status}/${r.b.status}\n    mongo …${x.slice(Math.max(0, i - 60), i + 110)}\n    mysql …${y.slice(Math.max(0, i - 60), i + 110)}`);
    }
    const ok = results.filter((r) => r.a.status === 200 && r.b.status === 200);
    const pct = (list, p) => Math.round(list.sort((m, n) => m - n)[Math.floor(list.length * p)]);
    console.log(`\n${routes.length} routes, ${results.length} calls`, tally, 'status codes', codes);
    console.log('ms  mongo median/95%/max', [0.5, 0.95, 0.9999].map((p) => pct(ok.map((r) => r.a.ms), p)).join('/'), ' mysql', [0.5, 0.95, 0.9999].map((p) => pct(ok.map((r) => r.b.ms), p)).join('/'));
    console.log('slowest on mysql:'); [...ok].sort((m, n) => n.b.ms - m.b.ms).slice(0, 14).forEach((r) => console.log(`  ${Math.round(r.b.ms)} ms (mongo ${Math.round(r.a.ms)})  [${r.who}] ${r.url}`));
    require('node:fs').writeFileSync(path.join(os.tmpdir(), 'arcrm-mysql-server.log'), servers[1].log()); require('node:fs').writeFileSync(path.join(os.tmpdir(), 'arcrm-mongo-server.log'), servers[0].log());
    servers.forEach((s) => { s.removeAllListeners('exit'); s.kill('SIGKILL'); });
    process.exit(tally.DIFFERENT || tally.STATUS ? 1 : 0);
};
main().catch((e) => { console.error(e); process.exit(1); });
