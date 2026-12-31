'use strict';
// Runs the Electron client logic against the REAL central server (not the mock):
// offline save -> server comes up -> auto sync -> report + photo are really on the server, no duplicates.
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
// This test needs the server's dependencies (run `npm install` in server-client first); otherwise it is skipped.
let serverReady = true;
try { require.resolve('express', { paths: [path.join(__dirname, '..', '..', '..', 'server_src','server-client')] }); } catch { serverReady = false; }

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

test('offline report from the Electron client syncs to the real server exactly once, with its photo',
  { skip: serverReady ? false : 'run npm install in server-client first' }, async () => {
  const { openDb, seedDemoUsers } = require('../../../server_src/server-client/db');
  const { createApp } = require('../../../server_src/server-client/app');
  const serverDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-srv-'));
  const db = openDb(path.join(serverDir, 't.db'));
  seedDemoUsers(db);
  const app = createApp({ db, uploadDir: path.join(serverDir, 'uploads'), publicDir: null });

  // Client side
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-cli-'));
  const store = new Store(dir), logger = new Logger(dir);
  const sync = new SyncService({ store, api, logger });
  const ctl = new Controller({ store, api, logger, sync });

  // 1. Server is DOWN: the staff member still has a (previously saved) session and records an item.
  store.setServerUrl('http://localhost:1');
  store.setSession('stale-until-login', { email: 'staff@tku.edu.tw', role: 'staff' });
  const photo = path.join(dir, 'wallet.png'); fs.writeFileSync(photo, PNG);
  const saved = await ctl.submit({ type: 'Found', description: 'Offline wallet', date: '2026-11-18', location: 'E402', retrieval_location: 'B401' }, photo);
  assert.equal(saved.mode, 'offline');
  assert.equal(store.pendingCount(), 1);

  // 2. Server comes UP; staff logs in; sync runs.
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const url = `http://localhost:${server.address().port}`;
  try {
    store.setServerUrl(url);
    const login = await ctl.login('staff@tku.edu.tw', 'staff123');
    assert.equal(login.ok, true, JSON.stringify(login));
    const r = await sync.run('test');
    assert.equal(r.summary.synced, 1, JSON.stringify(r));
    assert.equal(store.pendingCount(), 0);

    // 3. The report and photo are really on the server.
    const list = await api.http(url, '/api/items?keyword=Offline%20wallet');
    assert.equal(list.data.items.length, 1);
    const item = list.data.items[0];
    assert.match(item.photo, /^uploads\/[0-9a-f]+\.png$/);
    const img = await fetch(`${url}/${item.photo}`);
    assert.equal(img.status, 200);

    // 4. Re-sending the same report (e.g. the response was lost) is a 409, not a duplicate row.
    const pending = store.listPending();
    assert.equal(pending.length, 0);
    const again = await api.syncReport(url, store.getSession().token,
      { report_id: saved.report_id || 'x', type: 'Found', description: 'Offline wallet', date: '2026-11-18', location: 'E402', retrieval_location: 'B401' }, null, store.deviceId);
    assert.ok([201, 409].includes(again.status));
    const again2 = await api.syncReport(url, store.getSession().token,
      { report_id: saved.report_id || 'x', type: 'Found', description: 'Offline wallet', date: '2026-11-18', location: 'E402', retrieval_location: 'B401' }, null, store.deviceId);
    assert.equal(again2.status, 409);

    // 5. A student account cannot use the staff sync endpoint.
    const stu = await api.login(url, 'student@tku.edu.tw', 'student123');
    const denied = await api.syncReport(url, stu.data.token, { report_id: 'z1', type: 'Lost', description: 'x', date: '2026-11-18', location: 'E402', retrieval_location: '' }, null, 'dev');
    assert.equal(denied.status, 403);
  } finally {
    server.close(); server.closeAllConnections?.();
  }
});
