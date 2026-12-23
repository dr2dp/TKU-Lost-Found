'use strict';
// Minimal stand-in for the real backend, for developing/testing the Electron client.
// Implements: POST /api/auth/login, GET /api/auth/me, GET /api/items,
//             POST /api/reports, POST /api/sync/offline-reports  (in memory, no dependencies)
// Run:  node dev/mock-server.js [port]     Accounts: staff@tku.edu.tw / staff123, student@tku.edu.tw / student123
const http = require('http');
const crypto = require('crypto');
const { Readable } = require('stream');

const USERS = {
  'staff@tku.edu.tw': { password: 'staff123', role: 'staff' },
  'student@tku.edu.tw': { password: 'student123', role: 'student' },
};

function createMockServer() {
  const tokens = new Map();      // token -> user
  const items = [];
  const synced = new Map();      // "device|report_id" -> server_report_id
  const state = { failNextSync: 0, forceUnauthorized: false };
  let counter = 0;

  const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readJson = req => new Promise(r => { let s = ''; req.on('data', c => s += c); req.on('end', () => { try { r(JSON.parse(s)); } catch { r({}); } }); });
  const readForm = req => new Request('http://mock' + req.url, { method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half' }).formData();
  const authUser = req => (state.forceUnauthorized ? null : tokens.get((req.headers.authorization || '').replace(/^Bearer /, '')) || null);

  function checkFields(f) {
    const type = f.get('type'), desc = f.get('description'), date = f.get('date'), loc = f.get('location'), ret = f.get('retrieval_location');
    if (!['Lost', 'Found'].includes(type) || !desc || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !loc || (type === 'Found' && !ret)) return false;
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://mock');
    try {
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        const { email, password } = await readJson(req);
        const u = USERS[email];
        if (!u || u.password !== password) return send(res, 401, { success: false, message: 'Invalid credentials' });
        const token = crypto.randomBytes(16).toString('hex');
        tokens.set(token, { email, role: u.role });
        return send(res, 200, { success: true, message: 'Login successful', token, user: { email, role: u.role } });
      }
      if (req.method === 'GET' && url.pathname === '/api/auth/me') {
        const u = authUser(req);
        return u ? send(res, 200, { success: true, user: u }) : send(res, 401, { success: false, message: 'Invalid or expired token' });
      }
      if (req.method === 'GET' && url.pathname === '/api/items') return send(res, 200, { success: true, message: 'Items retrieved successfully', items });

      if (req.method === 'POST' && url.pathname === '/api/reports') {
        if (!authUser(req)) return send(res, 401, { success: false, message: 'Not authenticated' });
        const f = await readForm(req);
        if (!checkFields(f)) return send(res, 400, { success: false, message: 'Missing or invalid parameters' });
        const id = String(++counter).padStart(3, '0');
        items.push({ report_id: id, type: f.get('type'), description: f.get('description'), photo: f.get('photo') ? 'uploads/' + id : '', date: f.get('date'), location: f.get('location'), retrieval_location: f.get('retrieval_location'), status: f.get('type') });
        return send(res, 201, { success: true, message: 'Item report created successfully', report_id: id });
      }

      if (req.method === 'POST' && url.pathname === '/api/sync/offline-reports') {
        const u = authUser(req);
        if (!u) return send(res, 401, { success: false, message: 'Invalid authentication' });
        if (state.failNextSync > 0) { state.failNextSync--; await readForm(req); return send(res, 500, { success: false, message: 'Synchronization failure' }); }
        const f = await readForm(req);
        const device = f.get('device_id'), rid = f.get('report_id');
        if (!device || !rid || !checkFields(f)) return send(res, 400, { success: false, message: 'Invalid report data' });
        const key = device + '|' + rid;
        if (synced.has(key)) return send(res, 409, { success: false, message: 'Duplicate report', server_report_id: synced.get(key) });
        const id = String(++counter).padStart(3, '0');
        synced.set(key, id);
        items.push({ report_id: id, type: f.get('type'), description: f.get('description'), photo: f.get('photo') ? 'uploads/' + id : '', date: f.get('date'), location: f.get('location'), retrieval_location: f.get('retrieval_location'), status: f.get('type'), device_id: device });
        return send(res, 201, { success: true, message: 'Offline report synchronized successfully', device_id: device, report_id: rid, server_report_id: id });
      }
      send(res, 404, { success: false, message: 'Not found' });
    } catch (e) {
      send(res, 500, { success: false, message: String(e.message) });
    }
  });

  return { server, items, synced, state, tokens };
}

module.exports = { createMockServer };

if (require.main === module) {
  const port = Number(process.argv[2]) || 3000;
  createMockServer().server.listen(port, () => console.log(`Mock Lost & Found server on http://localhost:${port}`));
}
