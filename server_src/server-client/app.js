'use strict';
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { verifyPassword } = require('./db');

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const SESSION_HOURS = 8;
const STATUSES = ['Lost', 'Found', 'Returned', 'Cancelled'];
const TYPES = ['Lost', 'Found'];

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function sniffImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  return null;
}

function createApp({ db, uploadDir, publicDir }) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const fail = (res, status, message) => res.status(status).json({ success: false, message });
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------- uploads ----------
  const upload = multer({
    storage: multer.memoryStorage(),               // validated in memory, written to disk only if it is a real image
    limits: { fileSize: MAX_PHOTO_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png'].includes(file.mimetype) ? null : Object.assign(new Error('bad type'), { code: 'BAD_TYPE' }), true),
  });
  const parseForm = (req, res, next) => upload.single('photo')(req, res, err => {
    if (!err) return next();
    return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'Photo must be 5 MB or smaller.' : err.code === 'BAD_TYPE' ? 'Photo must be a JPEG or PNG image.' : 'Invalid upload.');
  });

  // Saves req.file; returns relative path, null (no file) or false (invalid image).
  function savePhoto(req) {
    if (!req.file) return null;
    const ext = sniffImage(req.file.buffer);
    if (!ext) return false;
    const name = crypto.randomBytes(12).toString('hex') + ext;
    fs.writeFileSync(path.join(uploadDir, name), req.file.buffer);
    return 'uploads/' + name;
  }
  function removePhoto(rel) {
    if (!rel) return;
    const f = path.join(uploadDir, path.basename(rel));
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }

  // ---------- auth ----------
  const attempts = new Map(); // simple login throttle: key -> {count, resetAt}
  function throttled(key) {
    const now = Date.now();
    const a = attempts.get(key);
    if (!a || a.resetAt < now) return false;
    return a.count >= 10;
  }
  function noteFailure(key) {
    const now = Date.now();
    const a = attempts.get(key);
    if (!a || a.resetAt < now) attempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    else a.count++;
  }

  function userFromRequest(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const row = db.prepare(`SELECT u.email, u.role, s.expires_at FROM sessions s JOIN users u ON u.email = s.email WHERE s.token = ?`).get(m[1]);
    if (!row) return null;
    if (row.expires_at < Date.now()) { db.prepare('DELETE FROM sessions WHERE token = ?').run(m[1]); return null; }
    return { email: row.email, role: row.role };
  }
  const requireAuth = (req, res, next) => {
    const u = userFromRequest(req);
    if (!u) return fail(res, 401, 'User is not authenticated');
    req.user = u; next();
  };
  const optionalAuth = (req, _res, next) => { req.user = userFromRequest(req); next(); };

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const key = email + '|' + req.ip;
    if (throttled(key)) return fail(res, 429, 'Too many failed attempts. Try again later.');
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!u || !verifyPassword(password, u.password_hash)) { noteFailure(key); return fail(res, 401, 'Invalid credentials'); }
    attempts.delete(key);
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token, email, expires_at) VALUES (?, ?, ?)').run(token, u.email, Date.now() + SESSION_HOURS * 3600 * 1000);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    res.json({ success: true, message: 'Login successful', token, user: { email: u.email, role: u.role } });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ success: true, user: req.user }));

  // ---------- helpers ----------
  const canModify = (user, r) => !!user && (user.role === 'staff' || user.email === r.owner_email);
  const canSetStatus = user => !!user && user.role === 'staff';

  function publicItem(r, user) {
    return {
      report_id: r.report_id, type: r.type, description: r.description, photo: r.photo || '',
      date: r.date, location: r.location, retrieval_location: r.retrieval_location, status: r.status,
      can_edit: canModify(user, r), can_change_status: canSetStatus(user),
    };
  }

  function nextReportId() {
    const row = db.prepare(`SELECT MAX(CAST(report_id AS INTEGER)) AS m FROM reports`).get();
    return String((row.m || 0) + 1).padStart(3, '0');
  }

  function cleanFields(body, { partial }) {
    const out = {}; const errors = [];
    const take = k => (body[k] === undefined ? undefined : String(body[k]).trim());
    const type = take('type'), description = take('description'), date = take('date'), location = take('location'), retrieval = take('retrieval_location');
    if (!partial || type !== undefined) { if (!TYPES.includes(type)) errors.push('type must be Lost or Found'); else out.type = type; }
    if (!partial || description !== undefined) { if (!description || description.length > 500) errors.push('description is required (max 500 characters)'); else out.description = description; }
    if (!partial || date !== undefined) { if (!isRealDate(date || '')) errors.push('date must be a valid YYYY-MM-DD date'); else out.date = date; }
    if (!partial || location !== undefined) { if (!location || location.length > 200) errors.push('location is required (max 200 characters)'); else out.location = location; }
    if (retrieval !== undefined) { if (retrieval.length > 200) errors.push('retrieval_location is too long'); else out.retrieval_location = retrieval; }
    return { out, errors };
  }

  // ---------- GET /api/items ----------
  app.get('/api/items', optionalAuth, (req, res) => {
    const { keyword, date, location, type, status } = req.query;
    for (const [k, v] of Object.entries({ keyword, date, location, type, status })) {
      if (v !== undefined && typeof v !== 'string') return fail(res, 400, `Invalid ${k}`);
    }
    if (date && !isRealDate(date)) return fail(res, 400, 'Invalid date. Use YYYY-MM-DD.');
    if (type && !TYPES.includes(type)) return fail(res, 400, 'Invalid type. Use Lost or Found.');
    if (status && !STATUSES.includes(status)) return fail(res, 400, 'Invalid status.');

    const where = []; const args = [];
    const like = s => '%' + s.replace(/[\\%_]/g, c => '\\' + c) + '%';
    if (keyword) { where.push(`description LIKE ? ESCAPE '\\'`); args.push(like(keyword)); }
    if (date) { where.push('date = ?'); args.push(date); }
    if (location) { where.push(`location LIKE ? ESCAPE '\\'`); args.push(like(location)); }
    if (type) { where.push('type = ?'); args.push(type); }
    if (status) { where.push('status = ?'); args.push(status); }
    const rows = db.prepare(`SELECT * FROM reports ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY date DESC, report_id DESC`).all(...args);
    res.json({ success: true, message: 'Items retrieved successfully', items: rows.map(r => publicItem(r, req.user)) });
  });

  // ---------- POST /api/reports (alias: /api/report) ----------
  const createReport = (req, res) => {
    const { out, errors } = cleanFields(req.body || {}, { partial: false });
    if (out.type === 'Found' && !out.retrieval_location) errors.push('retrieval_location is required for Found reports');
    if (errors.length) return fail(res, 400, 'Missing or invalid parameters: ' + errors.join('; '));
    const photo = savePhoto(req);
    if (photo === false) return fail(res, 400, 'Photo must be a JPEG or PNG image.');
    const id = db.transaction(() => {
      const rid = nextReportId();
      db.prepare(`INSERT INTO reports (report_id, type, description, photo, date, location, retrieval_location, status, owner_email)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(rid, out.type, out.description, photo, out.date, out.location, out.retrieval_location || '', out.type, req.user.email);
      return rid;
    })();
    res.status(201).json({ success: true, message: 'Item report created successfully', report_id: id });
  };
  app.post(['/api/reports', '/api/report'], requireAuth, parseForm, createReport);

  // ---------- single report (used by the edit page) ----------
  app.get('/api/reports/:id', requireAuth, (req, res) => {
    const r = db.prepare('SELECT * FROM reports WHERE report_id = ?').get(req.params.id);
    if (!r) return fail(res, 404, 'Report does not exist');
    res.json({ success: true, item: publicItem(r, req.user) });
  });

  // ---------- PATCH /api/reports/:id ----------
  app.patch('/api/reports/:id', requireAuth, parseForm, (req, res) => {
    const r = db.prepare('SELECT * FROM reports WHERE report_id = ?').get(req.params.id);
    if (!r) return fail(res, 404, 'Report does not exist');
    if (!canModify(req.user, r)) return fail(res, 403, 'You do not have permission to modify this report');
    const { out, errors } = cleanFields(req.body || {}, { partial: true });
    const finalType = out.type ?? r.type;
    const finalRetrieval = out.retrieval_location ?? r.retrieval_location;
    if (finalType === 'Found' && !finalRetrieval) errors.push('retrieval_location is required for Found reports');
    if (errors.length) return fail(res, 400, 'Invalid parameters: ' + errors.join('; '));
    const photo = savePhoto(req);
    if (photo === false) return fail(res, 400, 'Photo must be a JPEG or PNG image.');
    if (photo) { out.photo = photo; removePhoto(r.photo); }
    const keys = Object.keys(out);
    if (keys.length) db.prepare(`UPDATE reports SET ${keys.map(k => k + ' = ?').join(', ')} WHERE report_id = ?`).run(...keys.map(k => out[k]), r.report_id);
    res.json({ success: true, message: 'Item report updated successfully', report_id: r.report_id });
  });

  // ---------- PATCH /api/reports/:id/status ----------
  app.patch('/api/reports/:id/status', requireAuth, (req, res) => {
    const r = db.prepare('SELECT * FROM reports WHERE report_id = ?').get(req.params.id);
    if (!r) return fail(res, 404, 'Report does not exist');
    const status = req.body?.status;
    if (!['Found', 'Returned', 'Cancelled'].includes(status)) return fail(res, 400, 'Invalid status. Use Found, Returned or Cancelled.');
    const ownerCancel = status === 'Cancelled' && req.user.email === r.owner_email;   // owners may cancel their own report
    if (!canSetStatus(req.user) && !ownerCancel) return fail(res, 403, 'You do not have permission to change this status');
    db.prepare('UPDATE reports SET status = ? WHERE report_id = ?').run(status, r.report_id);
    res.json({ success: true, message: 'Item status updated successfully', report_id: r.report_id, new_status: status });
  });

  // ---------- DELETE /api/reports/:id ----------
  app.delete('/api/reports/:id', requireAuth, (req, res) => {
    const r = db.prepare('SELECT * FROM reports WHERE report_id = ?').get(req.params.id);
    if (!r) return fail(res, 404, 'Report does not exist');
    if (!canModify(req.user, r)) return fail(res, 403, 'You do not have permission to delete this report');
    db.prepare('DELETE FROM reports WHERE report_id = ?').run(r.report_id);
    removePhoto(r.photo);
    res.json({ success: true, message: 'Report removed successfully', report_id: r.report_id });
  });

  // ---------- POST /api/sync/offline-reports ----------
  app.post('/api/sync/offline-reports', requireAuth, parseForm, (req, res) => {
    if (req.user.role !== 'staff') return fail(res, 403, 'Only staff can synchronize offline reports');
    const deviceId = String(req.body?.device_id ?? '').trim();
    const clientId = String(req.body?.report_id ?? '').trim();
    const { out, errors } = cleanFields(req.body || {}, { partial: false });
    if (!deviceId || deviceId.length > 100) errors.push('device_id is required');
    if (!clientId || clientId.length > 100) errors.push('report_id is required');
    if (out.type === 'Found' && !out.retrieval_location) errors.push('retrieval_location is required for Found reports');
    if (errors.length) return fail(res, 400, 'Invalid report data: ' + errors.join('; '));

    const existing = db.prepare('SELECT report_id FROM reports WHERE device_id = ? AND client_report_id = ?').get(deviceId, clientId);
    if (existing) return res.status(409).json({ success: false, message: 'Duplicate report', device_id: deviceId, report_id: clientId, server_report_id: existing.report_id });

    const photo = savePhoto(req);
    if (photo === false) return fail(res, 400, 'Photo must be a JPEG or PNG image.');
    try {
      const rid = db.transaction(() => {
        const id = nextReportId();
        db.prepare(`INSERT INTO reports (report_id, type, description, photo, date, location, retrieval_location, status, owner_email, device_id, client_report_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, out.type, out.description, photo, out.date, out.location, out.retrieval_location || '', out.type, req.user.email, deviceId, clientId);
        return id;
      })();
      res.status(201).json({ success: true, message: 'Offline report synchronized successfully', device_id: deviceId, report_id: clientId, server_report_id: rid });
    } catch (e) {
      removePhoto(photo);
      if (/constraint/i.test(String(e.message))) return res.status(409).json({ success: false, message: 'Synchronization conflict' });
      throw e;
    }
  });

  // ---------- static files ----------
  app.use('/uploads', express.static(uploadDir, { setHeaders: res => res.setHeader('X-Content-Type-Options', 'nosniff') }));
  if (publicDir) app.use(express.static(publicDir));

  app.use('/api', (_req, res) => fail(res, 404, 'Not found'));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return fail(res, 400, 'Invalid JSON');
    console.error(err);
    fail(res, 500, 'Internal server error');
  });
  return app;
}

module.exports = { createApp };
