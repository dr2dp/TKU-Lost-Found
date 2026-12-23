'use strict';
// HTTP layer: talks to the central server. Runs in the Electron main process only.

async function http(baseUrl, path, { method = 'GET', token, json, form, timeoutMs = 8000 } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) body = form; // fetch sets the multipart boundary itself
  try {
    const res = await fetch(new URL(path, baseUrl), { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON body */ }
    return { status: res.status, ok: res.ok, data };
  } catch {
    return { status: 0, ok: false, networkError: true, data: { message: 'Cannot reach the server.' } };
  }
}

function buildForm(report, photo, extra = {}) {
  const f = new FormData();
  for (const k of ['report_id', 'type', 'description', 'date', 'location', 'retrieval_location']) {
    if (report[k] !== undefined && report[k] !== null) f.append(k, String(report[k]));
  }
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  if (photo) f.append('photo', new Blob([photo.buffer], { type: photo.mime }), photo.name);
  return f;
}

// "Reachable" means the server answered with any HTTP status.
async function ping(baseUrl) {
  const r = await http(baseUrl, '/api/items?limit=1', { timeoutMs: 3000 });
  return !r.networkError;
}

const login = (baseUrl, email, password) => http(baseUrl, '/api/auth/login', { method: 'POST', json: { email, password } });
const me = (baseUrl, token) => http(baseUrl, '/api/auth/me', { token });
const createReport = (baseUrl, token, report, photo) =>
  http(baseUrl, '/api/reports', { method: 'POST', token, form: buildForm(report, photo), timeoutMs: 20000 });
const syncReport = (baseUrl, token, report, photo, deviceId) =>
  http(baseUrl, '/api/sync/offline-reports', { method: 'POST', token, form: buildForm(report, photo, { device_id: deviceId }), timeoutMs: 30000 });

module.exports = { http, ping, login, me, createReport, syncReport };
