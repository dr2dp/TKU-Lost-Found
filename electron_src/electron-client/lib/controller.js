'use strict';
const fs = require('fs');
const { validateReport, sniffImage, MAX_PHOTO_BYTES } = require('./validate');

// Application logic behind the IPC handlers. No Electron imports, so it can be unit-tested.
class Controller {
  constructor({ store, api, logger, sync }) {
    Object.assign(this, { store, api, logger, sync });
    this.online = false;
  }

  state() {
    const s = this.store.getSession();
    const all = this.store.listPending();
    return {
      online: this.online,
      serverUrl: this.store.getServerUrl(),
      deviceId: this.store.deviceId,
      user: s ? s.user : null,
      pendingCount: all.filter(p => p.status === 'pending').length,
      rejectedCount: all.filter(p => p.status === 'rejected').length,
    };
  }

  // Returns { online, changed }.
  async checkNetwork() {
    const now = await this.api.ping(this.store.getServerUrl());
    const changed = now !== this.online;
    this.online = now;
    if (changed) this.logger.log('network.status', { online: now });
    return { online: now, changed };
  }

  async login(email, password) {
    email = String(email || '').trim();
    if (!email || !password) return { ok: false, message: 'Enter your email and password.' };
    const res = await this.api.login(this.store.getServerUrl(), email, password);
    if (res.networkError) { this.logger.log('auth.login.failed', { email, reason: 'offline' }, 'WARN'); return { ok: false, message: 'Cannot reach the server.' }; }
    if (res.status === 401) { this.logger.log('auth.login.failed', { email, reason: 'bad-credentials' }, 'WARN'); return { ok: false, message: 'Wrong email or password.' }; }
    if (!res.ok || !res.data.token) return { ok: false, message: res.data.message || 'Login failed.' };
    if (res.data.user?.role !== 'staff') {
      this.logger.log('auth.login.denied', { email, role: res.data.user?.role }, 'WARN');
      return { ok: false, message: 'This app is for staff accounts only.' };
    }
    this.store.setSession(res.data.token, res.data.user);
    this.logger.log('auth.login', { email, role: res.data.user.role });
    return { ok: true, user: res.data.user };
  }

  logout() {
    const s = this.store.getSession();
    this.store.clearSession();
    this.logger.log('auth.logout', { email: s?.user?.email });
    return { ok: true };
  }

  setServerUrl(url) {
    try {
      const origin = this.store.setServerUrl(url);
      this.logger.log('settings.serverUrl', { serverUrl: origin });
      return { ok: true, serverUrl: origin };
    } catch (e) {
      return { ok: false, message: e.message === 'Invalid URL' ? 'That is not a valid URL.' : e.message };
    }
  }

  // Validates a photo file by size and magic bytes; returns { sourcePath, mime }.
  preparePhoto(photoPath) {
    if (!photoPath) return null;
    const stat = fs.statSync(photoPath);
    if (stat.size > MAX_PHOTO_BYTES) throw new Error('Photo must be 5 MB or smaller.');
    const mime = sniffImage(fs.readFileSync(photoPath));
    if (!mime) throw new Error('Photo must be a JPEG or PNG image.');
    return { sourcePath: photoPath, mime };
  }

  saveOffline(raw, photoPath) {
    const v = validateReport(raw);
    if (!v.ok) return { ok: false, errors: v.errors };
    let photo;
    try { photo = this.preparePhoto(photoPath); } catch (e) { return { ok: false, errors: [e.message] }; }
    const entry = this.store.addPending(v.clean, photo);
    this.logger.log('report.savedOffline', { report_id: entry.report_id, type: entry.type, photo: !!photo });
    return { ok: true, mode: 'offline', report_id: entry.report_id, pendingCount: this.store.pendingCount() };
  }

  // Online-first: try the server, fall back to the local queue when it can't be reached.
  async submit(raw, photoPath) {
    const v = validateReport(raw);
    if (!v.ok) return { ok: false, errors: v.errors };
    let photo;
    try { photo = this.preparePhoto(photoPath); } catch (e) { return { ok: false, errors: [e.message] }; }

    const session = this.store.getSession();
    if (session) {
      const body = { report_id: undefined, ...v.clean };
      const photoPayload = photo && { buffer: fs.readFileSync(photo.sourcePath), name: 'photo' + (photo.mime === 'image/png' ? '.png' : '.jpg'), mime: photo.mime };
      const res = await this.api.createReport(this.store.getServerUrl(), session.token, body, photoPayload);
      if (res.status === 201) {
        this.logger.log('report.created', { report_id: res.data.report_id, type: v.clean.type });
        return { ok: true, mode: 'online', report_id: res.data.report_id };
      }
      if (res.status === 400) return { ok: false, errors: [res.data.message || 'The server rejected this report.'] };
      if (res.status === 401) {
        this.store.clearSession();
        this.logger.log('auth.expired', {}, 'WARN');
        const r = this.saveOffline(raw, photoPath);
        return { ...r, note: 'Session expired. Report saved on this computer; log in again to sync it.' };
      }
      // network error or 5xx -> keep the report locally
      const r = this.saveOffline(raw, photoPath);
      return { ...r, note: res.networkError ? 'Server unreachable. Report saved on this computer and will sync automatically.' : 'Server error. Report saved on this computer and will sync later.' };
    }
    const r = this.saveOffline(raw, photoPath);
    return { ...r, note: 'Not logged in. Report saved on this computer; log in to sync it.' };
  }

  // Records page: list reports from the server (needs a connection).
  async listItems(filters = {}) {
    const q = new URLSearchParams();
    for (const k of ['keyword', 'type', 'status', 'date', 'location']) if (filters[k]) q.set(k, String(filters[k]));
    const s = this.store.getSession();
    const res = await this.api.http(this.store.getServerUrl(), '/api/items?' + q, { token: s?.token });
    if (res.networkError) return { ok: false, offline: true, message: 'Offline: showing only reports waiting to sync.' };
    if (!res.ok) return { ok: false, message: res.data.message || 'Could not load records.' };
    return { ok: true, items: res.data.items };
  }

  async setStatus(id, status) {
    const s = this.store.getSession();
    if (!s) return { ok: false, loginRequired: true, message: 'Please log in again.' };
    const res = await this.api.http(this.store.getServerUrl(), `/api/reports/${encodeURIComponent(id)}/status`, { method: 'PATCH', token: s.token, json: { status } });
    if (res.networkError) return { ok: false, message: 'Cannot reach the server.' };
    if (res.status === 401) { this.store.clearSession(); return { ok: false, loginRequired: true, message: 'Session expired. Please log in again.' }; }
    if (!res.ok) return { ok: false, message: res.data.message || 'Could not change the status.' };
    this.logger.log('report.status', { report_id: id, status });
    return { ok: true };
  }

  // Staff can delete any report on the server (also removes its photo). Needs a connection.
  async deleteReport(id) {
    const s = this.store.getSession();
    if (!s) return { ok: false, loginRequired: true, message: 'Please log in again.' };
    const res = await this.api.http(this.store.getServerUrl(), `/api/reports/${encodeURIComponent(id)}`, { method: 'DELETE', token: s.token });
    if (res.networkError) return { ok: false, message: 'Cannot reach the server. Deleting needs a connection.' };
    if (res.status === 401) { this.store.clearSession(); return { ok: false, loginRequired: true, message: 'Session expired. Please log in again.' }; }
    if (res.status === 404) return { ok: false, message: 'That report no longer exists.' };
    if (!res.ok) return { ok: false, message: res.data.message || 'Could not delete the report.' };
    this.logger.log('report.deleted', { report_id: id });
    return { ok: true };
  }

  discard(id) {
    this.store.discard(id);
    this.logger.log('report.discarded', { report_id: id });
    return { ok: true };
  }
}

module.exports = { Controller };
