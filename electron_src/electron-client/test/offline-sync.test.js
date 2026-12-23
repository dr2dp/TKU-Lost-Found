'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../lib/store');
const { Logger } = require('../lib/logger');
const api = require('../lib/api');
const { SyncService } = require('../lib/syncService');
const { Controller } = require('../lib/controller');
const { createMockServer } = require('../dev/mock-server');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const goodReport = (over = {}) => ({ type: 'Found', description: 'Black wallet', date: '2026-11-18', location: 'E402', retrieval_location: 'B401', ...over });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-'));
  const store = new Store(dir);
  const logger = new Logger(dir);
  const events = [];
  const sync = new SyncService({ store, api, logger, onProgress: e => events.push(e) });
  const ctl = new Controller({ store, api, logger, sync });
  const mock = createMockServer();
  return { dir, store, logger, sync, ctl, mock, events };
}
const listen = m => new Promise(r => m.server.listen(0, () => r(`http://localhost:${m.server.address().port}`)));
const close = m => new Promise(r => { m.server.close(r); m.server.closeAllConnections?.(); });

test('validation rejects bad reports and accepts good ones', () => {
  const { ctl } = setup();
  assert.equal(ctl.saveOffline(goodReport({ description: '' })).ok, false);
  assert.equal(ctl.saveOffline(goodReport({ retrieval_location: '' })).ok, false);   // Found needs a claim place
  assert.equal(ctl.saveOffline(goodReport({ date: '2026-02-31' })).ok, false);        // impossible date
  assert.equal(ctl.saveOffline(goodReport({ type: 'Lost', retrieval_location: '' })).ok, true);
});

test('photo must really be JPEG/PNG (magic bytes), not just named .png', () => {
  const { ctl, dir } = setup();
  const fake = path.join(dir, 'fake.png'); fs.writeFileSync(fake, 'not an image');
  assert.equal(ctl.saveOffline(goodReport(), fake).ok, false);
  const real = path.join(dir, 'real.png'); fs.writeFileSync(real, PNG);
  assert.equal(ctl.saveOffline(goodReport(), real).ok, true);
});

test('offline: report is queued locally, survives restart, then syncs once when server returns', async () => {
  const t = setup();
  const url = 'http://localhost:1';                                   // nothing listening -> offline
  t.store.setServerUrl(url);
  t.store.setSession('tok', { email: 'staff@tku.edu.tw', role: 'staff' });

  assert.equal((await t.ctl.checkNetwork()).online, false);
  const photo = path.join(t.dir, 'w.png'); fs.writeFileSync(photo, PNG);
  const r = await t.ctl.submit(goodReport(), photo);                  // server unreachable -> saved locally
  assert.equal(r.mode, 'offline');
  assert.equal(t.store.pendingCount(), 1);

  const restarted = new Store(t.dir);                                 // simulate app restart
  assert.equal(restarted.pendingCount(), 1);
  assert.ok(fs.existsSync(path.join(t.dir, 'pending-photos', restarted.listPending()[0].photo_file)));

  const base = await listen(t.mock);                                  // server comes back
  t.store.setServerUrl(base);
  const login = await t.ctl.login('staff@tku.edu.tw', 'staff123');
  assert.equal(login.ok, true);
  assert.equal((await t.ctl.checkNetwork()).online, true);

  const out = await t.sync.run();
  assert.equal(out.summary.synced, 1);
  assert.equal(t.store.pendingCount(), 0);
  assert.equal(t.mock.items.length, 1);
  assert.equal(t.mock.items[0].photo.startsWith('uploads/'), true);
  assert.equal(fs.readdirSync(path.join(t.dir, 'pending-photos')).length, 0);   // photo cleaned up
  await close(t.mock);
});

test('retrying a sync never creates duplicates (server answers 409 -> treated as done)', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  await t.ctl.login('staff@tku.edu.tw', 'staff123');
  const entry = t.store.addPending(goodReport(), null);

  // Pretend an earlier attempt reached the server but the reply was lost.
  t.mock.synced.set(t.store.deviceId + '|' + entry.report_id, '999');
  const out = await t.sync.run();
  assert.equal(out.summary.duplicates, 1);
  assert.equal(t.store.listPending().length, 0);
  assert.equal(t.mock.items.length, 0);
  await close(t.mock);
});

test('server 500 keeps the report for retry; later sync succeeds', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  await t.ctl.login('staff@tku.edu.tw', 'staff123');
  t.store.addPending(goodReport(), null);
  t.mock.state.failNextSync = 1;

  let out = await t.sync.run();
  assert.equal(out.summary.failed, 1);
  assert.equal(t.store.pendingCount(), 1);
  assert.equal(t.store.listPending()[0].attempts, 1);

  out = await t.sync.run();
  assert.equal(out.summary.synced, 1);
  assert.equal(t.store.pendingCount(), 0);
  await close(t.mock);
});

test('expired token (401) stops sync, clears session, and keeps the queue', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  await t.ctl.login('staff@tku.edu.tw', 'staff123');
  t.store.addPending(goodReport(), null);
  t.mock.state.forceUnauthorized = true;

  const out = await t.sync.run();
  assert.equal(out.summary.stopped, 'login-required');
  assert.equal(t.store.getSession(), null);
  assert.equal(t.store.pendingCount(), 1);
  assert.deepEqual(await t.sync.run(), { ok: false, reason: 'login-required' });
  await close(t.mock);
});

test('server 400 parks the report as rejected instead of retrying forever', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  await t.ctl.login('staff@tku.edu.tw', 'staff123');
  const e = t.store.addPending(goodReport(), null);
  e.date = 'garbage'; t.store._save();                                 // corrupt it locally

  const out = await t.sync.run();
  assert.equal(out.summary.rejected, 1);
  assert.equal(t.store.pendingCount(), 0);
  assert.equal(t.store.listPending()[0].status, 'rejected');
  assert.equal((await t.sync.run()).summary.total, 0);                 // rejected items are not re-sent
  await close(t.mock);
});

test('student accounts cannot use the staff client', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  const r = await t.ctl.login('student@tku.edu.tw', 'student123');
  assert.equal(r.ok, false);
  assert.equal(t.store.getSession(), null);
  await close(t.mock);
});

test('action log records actions and never contains the password or token', async () => {
  const t = setup();
  const base = await listen(t.mock);
  t.store.setServerUrl(base);
  await t.ctl.login('staff@tku.edu.tw', 'staff123');
  t.ctl.saveOffline(goodReport(), null);
  t.logger.log('ui.evil\nINJECTED line', {});
  const log = fs.readFileSync(t.logger.file, 'utf8');
  assert.match(log, /auth\.login/);
  assert.match(log, /report\.savedOffline/);
  assert.doesNotMatch(log, /staff123/);
  assert.doesNotMatch(log, new RegExp([...t.mock.tokens.keys()][0]));
  assert.equal(log.split('\n').filter(l => l.includes('INJECTED')).length, 1);
  assert.doesNotMatch(log, /\nINJECTED/);                              // newline was neutralised
  await close(t.mock);
});
