'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb, seedDemoUsers } = require('../db');
const { createApp } = require('../app');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfs-'));
  const db = openDb(path.join(dir, 't.db'));
  seedDemoUsers(db);
  const app = createApp({ db, uploadDir: path.join(dir, 'uploads') });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, p, { token, json, form } = {}) => {
    const headers = {}; let body;
    if (token) headers.Authorization = 'Bearer ' + token;
    if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    const res = await fetch(base + p, { method, headers, body });
    let data = {}; try { data = await res.json(); } catch { /* none */ }
    return { status: res.status, data };
  };
  const login = async (email, password) => (await call('POST', '/api/auth/login', { json: { email, password } })).data.token;
  const close = () => new Promise(r => { server.close(r); server.closeAllConnections(); db.close(); });
  return { dir, call, login, close };
}
const form = (o, photo) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.append(k, v);
  if (photo) f.append('photo', new Blob([photo.data], { type: photo.type }), photo.name);
  return f;
};
const found = (o = {}) => ({ type: 'Found', description: 'Black wallet', date: '2026-11-18', location: 'E402', retrieval_location: 'B401', ...o });

test('login / me', async () => {
  const s = await start();
  assert.equal((await s.call('POST', '/api/auth/login', { json: { email: 'student@tku.edu.tw', password: 'nope' } })).status, 401);
  const ok = await s.call('POST', '/api/auth/login', { json: { email: 'student@tku.edu.tw', password: 'student123' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.role, 'student');
  assert.equal((await s.call('GET', '/api/auth/me')).status, 401);
  assert.equal((await s.call('GET', '/api/auth/me', { token: 'bad' })).status, 401);
  const me = await s.call('GET', '/api/auth/me', { token: ok.data.token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, 'student@tku.edu.tw');
  await s.close();
});

test('create report: auth, validation, photo', async () => {
  const s = await start();
  const tok = await s.login('student@tku.edu.tw', 'student123');
  assert.equal((await s.call('POST', '/api/reports', { form: form(found()) })).status, 401);
  assert.equal((await s.call('POST', '/api/reports', { token: tok, form: form(found({ description: '' })) })).status, 400);
  assert.equal((await s.call('POST', '/api/reports', { token: tok, form: form(found({ retrieval_location: '' })) })).status, 400);
  assert.equal((await s.call('POST', '/api/reports', { token: tok, form: form(found({ date: '2026-13-01' })) })).status, 400);
  const bad = await s.call('POST', '/api/reports', { token: tok, form: form(found(), { data: 'not an image', type: 'image/png', name: 'x.png' }) });
  assert.equal(bad.status, 400);                                      // right mime, wrong bytes
  const wrongType = await s.call('POST', '/api/reports', { token: tok, form: form(found(), { data: PNG, type: 'text/plain', name: 'x.txt' }) });
  assert.equal(wrongType.status, 400);
  const ok = await s.call('POST', '/api/reports', { token: tok, form: form(found(), { data: PNG, type: 'image/png', name: 'w.png' }) });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.report_id, '001');
  const lost = await s.call('POST', '/api/report', { token: tok, form: form(found({ type: 'Lost', retrieval_location: '' })) }); // legacy alias
  assert.equal(lost.status, 201);
  assert.equal(lost.data.report_id, '002');
  assert.equal(fs.readdirSync(path.join(s.dir, 'uploads')).length, 1);   // the bad uploads were not stored
  await s.close();
});

test('search: filters, empty result, invalid parameters, can_edit flags', async () => {
  const s = await start();
  const stu = await s.login('student@tku.edu.tw', 'student123');
  await s.call('POST', '/api/reports', { token: stu, form: form(found()) });
  await s.call('POST', '/api/reports', { token: stu, form: form(found({ type: 'Lost', description: 'Blue umbrella', location: 'Library 2F', date: '2026-11-20', retrieval_location: '' })) });

  const all = await s.call('GET', '/api/items');
  assert.equal(all.data.items.length, 2);
  assert.equal(all.data.items[0].can_edit, false);                    // anonymous
  assert.equal((await s.call('GET', '/api/items?keyword=wallet')).data.items.length, 1);
  assert.equal((await s.call('GET', '/api/items?type=Lost')).data.items[0].description, 'Blue umbrella');
  assert.equal((await s.call('GET', '/api/items?location=library')).data.items.length, 1);
  assert.equal((await s.call('GET', '/api/items?date=2026-11-18')).data.items.length, 1);
  assert.equal((await s.call('GET', '/api/items?status=Returned')).data.items.length, 0);
  const none = await s.call('GET', '/api/items?keyword=zzz');
  assert.equal(none.status, 200);
  assert.deepEqual(none.data.items, []);
  assert.equal((await s.call('GET', '/api/items?type=Banana')).status, 400);
  assert.equal((await s.call('GET', '/api/items?date=yesterday')).status, 400);
  assert.equal((await s.call('GET', '/api/items?status=Nope')).status, 400);
  assert.equal((await s.call('GET', '/api/items?keyword=%25')).data.items.length, 0);   // % is literal, not a wildcard
  const mine = await s.call('GET', '/api/items', { token: stu });
  assert.equal(mine.data.items[0].can_edit, true);
  assert.equal(mine.data.items[0].can_change_status, false);
  await s.close();
});

test('update / status / delete permissions', async () => {
  const s = await start();
  const owner = await s.login('student@tku.edu.tw', 'student123');
  const other = await s.login('student@demo.com', 'student123');
  const staff = await s.login('staff@tku.edu.tw', 'staff123');
  await s.call('POST', '/api/reports', { token: owner, form: form(found(), { data: PNG, type: 'image/png', name: 'a.png' }) });

  // PATCH contents
  assert.equal((await s.call('PATCH', '/api/reports/001', { json: { description: 'x' } })).status, 401);
  assert.equal((await s.call('PATCH', '/api/reports/001', { token: other, json: { description: 'x' } })).status, 403);
  assert.equal((await s.call('PATCH', '/api/reports/999', { token: owner, json: { description: 'x' } })).status, 404);
  assert.equal((await s.call('PATCH', '/api/reports/001', { token: owner, json: { date: 'bad' } })).status, 400);
  assert.equal((await s.call('PATCH', '/api/reports/001', { token: owner, json: { description: 'Brown wallet' } })).status, 200);
  assert.equal((await s.call('PATCH', '/api/reports/001', { token: staff, form: form({ location: 'Gym' }) })).status, 200);
  const item = (await s.call('GET', '/api/reports/001', { token: owner })).data.item;
  assert.equal(item.description, 'Brown wallet');
  assert.equal(item.location, 'Gym');
  assert.equal(item.retrieval_location, 'B401');                      // untouched fields stay

  // status
  assert.equal((await s.call('PATCH', '/api/reports/001/status', { token: owner, json: { status: 'Returned' } })).status, 403);
  assert.equal((await s.call('PATCH', '/api/reports/001/status', { token: staff, json: { status: 'Bogus' } })).status, 400);
  const st = await s.call('PATCH', '/api/reports/001/status', { token: staff, json: { status: 'Returned' } });
  assert.equal(st.status, 200);
  assert.equal(st.data.new_status, 'Returned');
  assert.equal((await s.call('PATCH', '/api/reports/001/status', { token: owner, json: { status: 'Cancelled' } })).status, 200);   // owner can cancel
  assert.equal((await s.call('PATCH', '/api/reports/404/status', { token: staff, json: { status: 'Found' } })).status, 404);

  // delete
  assert.equal((await s.call('DELETE', '/api/reports/001')).status, 401);
  assert.equal((await s.call('DELETE', '/api/reports/001', { token: other })).status, 403);
  assert.equal((await s.call('DELETE', '/api/reports/001', { token: owner })).status, 200);
  assert.equal((await s.call('DELETE', '/api/reports/001', { token: owner })).status, 404);
  assert.equal(fs.readdirSync(path.join(s.dir, 'uploads')).length, 0);   // photo removed with the report
  await s.close();
});

test('sync endpoint: staff only, creates once, duplicate -> 409', async () => {
  const s = await start();
  const stu = await s.login('student@tku.edu.tw', 'student123');
  const staff = await s.login('staff@tku.edu.tw', 'staff123');
  const payload = () => form({ ...found(), report_id: 'abc-1', device_id: 'device-001' }, { data: PNG, type: 'image/png', name: 'p.png' });

  assert.equal((await s.call('POST', '/api/sync/offline-reports', { form: payload() })).status, 401);
  assert.equal((await s.call('POST', '/api/sync/offline-reports', { token: stu, form: payload() })).status, 403);
  assert.equal((await s.call('POST', '/api/sync/offline-reports', { token: staff, form: form(found()) })).status, 400);   // no device_id
  const first = await s.call('POST', '/api/sync/offline-reports', { token: staff, form: payload() });
  assert.equal(first.status, 201);
  assert.equal(first.data.device_id, 'device-001');
  assert.equal(first.data.report_id, 'abc-1');
  const dup = await s.call('POST', '/api/sync/offline-reports', { token: staff, form: payload() });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.server_report_id, first.data.server_report_id);
  assert.equal((await s.call('GET', '/api/items')).data.items.length, 1);
  assert.equal(fs.readdirSync(path.join(s.dir, 'uploads')).length, 1);   // the duplicate's photo was not stored
  const other = await s.call('POST', '/api/sync/offline-reports', { token: staff, form: form({ ...found(), report_id: 'abc-1', device_id: 'device-002' }) });
  assert.equal(other.status, 201);                                    // same local id from a different device is fine
  await s.close();
});

test('sessions expire', async () => {
  const s = await start();
  const tok = await s.login('student@tku.edu.tw', 'student123');
  const db = openDbFromDir(s.dir);
  db.prepare('UPDATE sessions SET expires_at = 1').run();
  db.close();
  assert.equal((await s.call('GET', '/api/auth/me', { token: tok })).status, 401);
  await s.close();
});
function openDbFromDir(dir) { return new (require('node:sqlite').DatabaseSync)(path.join(dir, 't.db')); }
