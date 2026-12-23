'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Local persistence for the Electron client:
//   lostfound-data.json  -> device id, settings, session, pending (unsynced) reports
//   pending-photos/      -> copies of photos attached to pending reports
// Plain http:// is only accepted for this computer and private networks (home/campus LAN).
// Any other host must use https:// so the login token is never sent in clear text over the internet.
function isLocalOrPrivateHost(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

class Store {
  // `secrets` is optional: { encrypt(text) -> base64 string, decrypt(base64) -> text }.
  // main.js passes Electron's safeStorage (OS keychain). Without it (unit tests) the token stays plain.
  constructor(dir, secrets = null) {
    this.secrets = secrets;
    this.dir = dir;
    this.photoDir = path.join(dir, 'pending-photos');
    this.file = path.join(dir, 'lostfound-data.json');
    fs.mkdirSync(this.photoDir, { recursive: true });
    this.data = this._load();
  }

  _load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run or corrupt file */ }
    d.deviceId ||= 'device-' + crypto.randomBytes(4).toString('hex');
    d.settings ||= { serverUrl: 'http://127.0.0.1:3000' };
    d.session ||= null;
    d.pending ||= [];
    this.data = d;
    // Upgrade an older plain-text token to the encrypted form.
    if (d.session?.token && this.secrets) this._storeSession(d.session.token, d.session.user);
    this._save();
    return d;
  }

  _save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2)); // write-then-rename so a crash can't corrupt the queue
    fs.renameSync(tmp, this.file);
  }

  get deviceId() { return this.data.deviceId; }

  getServerUrl() { return this.data.settings.serverUrl; }
  setServerUrl(url) {
    const u = new URL(url); // throws on garbage
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Server URL must start with http:// or https://');
    if (u.protocol === 'http:' && !isLocalOrPrivateHost(u.hostname)) {
      throw new Error('Use https:// for servers outside this computer or your local network.');
    }
    this.data.settings.serverUrl = u.origin;
    this._save();
    return u.origin;
  }

  _storeSession(token, user) {
    this.data.session = this.secrets
      ? { tokenEnc: this.secrets.encrypt(token), user }   // token never written to disk in clear text
      : { token, user };
  }

  // Always returns { token, user } or null, whichever way it is stored on disk.
  getSession() {
    const s = this.data.session;
    if (!s) return null;
    if (s.token) return { token: s.token, user: s.user };
    if (s.tokenEnc && this.secrets) {
      try { return { token: this.secrets.decrypt(s.tokenEnc), user: s.user }; } catch { /* key changed or data damaged */ }
    }
    this.data.session = null; this._save();  // unreadable: force a fresh login
    return null;
  }
  setSession(token, user) { this._storeSession(token, user); this._save(); }
  clearSession() { this.data.session = null; this._save(); }

  // ---- pending reports ----
  _newReportId() {
    return `${this.deviceId.slice(-6)}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  }

  addPending(report, photo /* {sourcePath, mime} | null */) {
    const report_id = this._newReportId();
    let photo_file = null;
    let photo_mime = null;
    if (photo) {
      photo_mime = photo.mime;
      photo_file = report_id + (photo.mime === 'image/png' ? '.png' : '.jpg');
      fs.copyFileSync(photo.sourcePath, path.join(this.photoDir, photo_file));
    }
    const entry = {
      report_id, ...report, photo_file, photo_mime,
      created_at: new Date().toISOString(),
      status: 'pending', attempts: 0, last_error: null,
    };
    this.data.pending.push(entry);
    this._save();
    return entry;
  }

  listPending() { return this.data.pending.map(p => ({ ...p })); }
  pendingCount() { return this.data.pending.filter(p => p.status === 'pending').length; }
  getPending(id) { return this.data.pending.find(p => p.report_id === id) || null; }

  readPhoto(entry) {
    if (!entry.photo_file) return null;
    try {
      return { buffer: fs.readFileSync(path.join(this.photoDir, entry.photo_file)), name: entry.photo_file, mime: entry.photo_mime };
    } catch { return null; }
  }

  _removePhoto(entry) {
    if (entry.photo_file) try { fs.unlinkSync(path.join(this.photoDir, entry.photo_file)); } catch { /* already gone */ }
  }

  markSynced(id) {
    const e = this.getPending(id);
    if (!e) return;
    this._removePhoto(e);
    this.data.pending = this.data.pending.filter(p => p.report_id !== id);
    this._save();
  }

  markAttempt(id, message) {
    const e = this.getPending(id);
    if (!e) return;
    e.attempts += 1; e.last_error = message || null;
    this._save();
  }

  markRejected(id, message) {
    const e = this.getPending(id);
    if (!e) return;
    e.status = 'rejected'; e.attempts += 1; e.last_error = message || 'Rejected by server';
    this._save();
  }

  discard(id) { this.markSynced(id); } // same effect: remove entry and its photo
}

module.exports = { Store };
