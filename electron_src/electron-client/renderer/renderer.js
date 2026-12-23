'use strict';
// Renderer: UI only. Files, network and logging go through window.lostfound (IPC, see preload.js).
const $ = s => document.querySelector(s);
const api = window.lostfound;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { state: null, view: 'records', type: '', formType: 'Found', photoId: null, all: [], pending: [], seq: 0 };
const today = () => new Date().toLocaleDateString('en-CA');

function toast(text, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = text;
  $('#toasts').append(t); setTimeout(() => t.remove(), 4000);
}
function activity(text) {
  const li = document.createElement('li');
  const t = document.createElement('time'); t.textContent = new Date().toLocaleTimeString();
  li.append(t, document.createTextNode(text));
  $('#activity').prepend(li);
  while ($('#activity').children.length > 50) $('#activity').lastChild.remove();
}

// ---------- screens ----------
function applyState(s) {
  const was = !!S.state?.user;
  S.state = s;
  const logged = !!s.user;
  $('#loginScreen').hidden = logged;
  $('#app').hidden = !logged;
  if (document.activeElement !== $('#serverUrl')) $('#serverUrl').value = s.serverUrl;
  $('#deviceId').textContent = s.deviceId;
  $('#netPill').className = 'pill ' + (s.online ? 'on' : '');
  $('#netText').textContent = s.online ? 'Online' : 'Offline';
  $('#pendingBadge').textContent = s.pendingCount; $('#pendingBadge').hidden = !s.pendingCount;
  $('#syncBtn').disabled = !s.online || !s.pendingCount;
  if (logged) { $('#userName').textContent = s.user.email.split('@')[0]; $('#avatar').textContent = s.user.email[0].toUpperCase(); }
  if (logged && !was) showView('records');
  if (!logged && was) { $('#loginMsg').className = 'msg'; $('#loginMsg').textContent = 'Please sign in again.'; }
}
async function refresh() { applyState(await api.getState()); if (S.view === 'sync') renderPending(); }
function showView(v) {
  S.view = v;
  $('#view-records').hidden = v !== 'records'; $('#view-sync').hidden = v !== 'sync';
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.view === v));
  if (v === 'records') loadRecords(); else renderPending();
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.view)));

// ---------- login ----------
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#loginMsg'); msg.className = 'msg'; msg.textContent = 'Signing in...';
  $('#loginBtn').disabled = true;
  const r = await api.login($('#email').value, $('#password').value);
  $('#loginBtn').disabled = false; $('#password').value = '';
  if (!r.ok) { msg.textContent = r.message; return; }
  msg.textContent = ''; activity('Signed in as ' + r.user.email);
  applyState(await api.getState());
});
$('#logoutBtn').addEventListener('click', async () => { await api.logout(); activity('Signed out'); $('#loginMsg').textContent = ''; applyState(await api.getState()); });
$('#saveServer').addEventListener('click', async () => {
  const r = await api.setServerUrl($('#serverUrl').value);
  const msg = $('#loginMsg'); msg.className = 'msg' + (r.ok ? ' ok' : ''); msg.textContent = r.ok ? 'Server saved: ' + r.serverUrl : r.message;
  refresh();
});
$('#revealLog').addEventListener('click', () => api.revealLog());

// ---------- records ----------
const isOpen = i => i.status !== 'Returned' && i.status !== 'Cancelled';
async function loadRecords() {
  const seq = ++S.seq;
  const res = await api.listItems({});
  const pending = await api.listPending();
  if (seq !== S.seq) return;
  S.all = res.ok ? res.items : []; S.pending = pending;
  $('#recMsg').className = 'msg ' + (res.ok ? '' : 'warn'); $('#recMsg').textContent = res.ok ? '' : res.message;
  renderStats(); renderGrid();
}
function renderStats() {
  const a = S.all, p = S.pending.filter(x => x.status === 'pending');
  const n = f => a.filter(f).length;
  const rows = [['Open reports', n(isOpen) + p.length], ['Lost', n(i => i.type === 'Lost' && isOpen(i)) + p.filter(x => x.type === 'Lost').length],
    ['Found', n(i => i.type === 'Found' && isOpen(i)) + p.filter(x => x.type === 'Found').length], ['Waiting to sync', p.length]];
  $('#stats').innerHTML = rows.map(([l, v]) => `<div class="stat"><span>${l}</span><b>${v}</b></div>`).join('');
}
function card(i) {
  const opts = ['Found', 'Returned', 'Cancelled']; if (!opts.includes(i.status)) opts.unshift(i.status);
  return `<article class="item">
    <div class="photo${i.photo ? '' : ' none'}">${i.photo ? `<img src="${esc(S.state.serverUrl)}/${esc(i.photo)}" alt="Photo of ${esc(i.description)}" loading="lazy">` : 'No photo'}</div>
    <div class="body">
      <div class="tags"><span class="tag ${esc(i.type)}">${esc(i.type)}</span>${i.status !== i.type ? `<span class="tag ${esc(i.status)}">${esc(i.status)}</span>` : ''}<span class="id">#${esc(i.report_id)}</span></div>
      <h3>${esc(i.description)}</h3>
      <dl><dt>Date</dt><dd>${esc(i.date)}</dd><dt>Where it was</dt><dd>${esc(i.location)}</dd>${i.retrieval_location ? `<dt>Claim at</dt><dd>${esc(i.retrieval_location)}</dd>` : ''}</dl>
    </div>
    ${i.can_change_status || i.can_edit ? `<footer>${i.can_change_status ? `<select data-status="${esc(i.report_id)}" aria-label="Status">${opts.map(o => `<option${o === i.status ? ' selected' : ''}>${o}</option>`).join('')}</select>` : ''}${i.can_edit ? `<button type="button" class="btn small danger push" data-delete="${esc(i.report_id)}">Delete</button>` : ''}</footer>` : ''}
  </article>`;
}
function pendingCard(p) {
  return `<article class="item">
    <div class="photo none">${p.photo_file ? 'Photo saved on this computer' : 'No photo'}</div>
    <div class="body">
      <div class="tags"><span class="tag ${esc(p.type)}">${esc(p.type)}</span><span class="tag ${p.status === 'rejected' ? 'rejected' : 'pending'}">${p.status === 'rejected' ? 'Rejected' : 'Waiting to sync'}</span></div>
      <h3>${esc(p.description)}</h3>
      <dl><dt>Date</dt><dd>${esc(p.date)}</dd><dt>Where it was</dt><dd>${esc(p.location)}</dd>${p.retrieval_location ? `<dt>Claim at</dt><dd>${esc(p.retrieval_location)}</dd>` : ''}</dl>
    </div>
  </article>`;
}
function renderGrid() {
  const kw = $('#fKeyword').value.trim().toLowerCase(), st = $('#fStatus').value;
  const okType = x => !S.type || x.type === S.type, okKw = x => !kw || x.description.toLowerCase().includes(kw);
  const pend = S.pending.filter(p => okType(p) && okKw(p) && !st);
  const items = S.all.filter(i => okType(i) && okKw(i) && (st ? i.status === st : isOpen(i)));
  $('#grid').innerHTML = pend.map(pendingCard).join('') + items.map(card).join('');
  $('#empty').hidden = pend.length + items.length > 0;
}
$('#filters').addEventListener('submit', e => e.preventDefault());
$('#filters').addEventListener('input', renderGrid);
$('#fStatus').addEventListener('change', renderGrid);
$('#refreshBtn').addEventListener('click', loadRecords);
$('#fType').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  S.type = b.dataset.type;
  document.querySelectorAll('#fType button').forEach(x => x.classList.toggle('on', x === b)); renderGrid();
});
$('#grid').addEventListener('change', async e => {
  const sel = e.target.closest('[data-status]'); if (!sel) return;
  const r = await api.setStatus(sel.dataset.status, sel.value);
  if (r.ok) { toast('Status set to ' + sel.value); activity(`Report ${sel.dataset.status} marked ${sel.value}`); }
  else { toast(r.message, 'err'); if (r.loginRequired) refresh(); }
  loadRecords();
});
$('#grid').addEventListener('click', async e => {
  const b = e.target.closest('[data-delete]'); if (!b) return;
  const id = b.dataset.delete;
  if (!confirm(`Delete report ${id} from the server? This cannot be undone.`)) return;
  b.disabled = true;
  const r = await api.deleteReport(id);
  if (r.ok) { toast('Report deleted'); activity(`Report ${id} deleted`); }
  else { toast(r.message, 'err'); b.disabled = false; if (r.loginRequired) refresh(); }
  loadRecords();
});
setInterval(() => { if (S.view === 'records' && S.state?.user && S.state.online && !document.activeElement.matches('select, input')) loadRecords(); }, 15000);

// ---------- new report dialog ----------
function setFormType(t) {
  S.formType = t;
  document.querySelectorAll('#typeSeg button').forEach(b => b.classList.toggle('on', b.dataset.type === t));
  $('#claimLabel').textContent = t === 'Found' ? 'Where to claim it (required)' : 'Where to claim it (optional)';
}
$('#typeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setFormType(b.dataset.type); });
function openForm() {
  $('#reportForm').reset(); S.photoId = null; $('#photoName').textContent = 'No photo (JPEG/PNG, max 5 MB)'; $('#photoClear').hidden = true;
  $('#formMsg').textContent = ''; $('#date').value = today(); setFormType('Found');
  $('#modal').hidden = false; $('#description').focus();
}
const closeForm = () => { $('#modal').hidden = true; };
$('#newBtn').addEventListener('click', openForm);
$('#closeBtn').addEventListener('click', closeForm); $('#cancelBtn').addEventListener('click', closeForm);
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeForm(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeForm(); });
$('#photoBtn').addEventListener('click', async () => {
  const r = await api.pickPhoto(); if (!r) return;
  if (r.error) { $('#formMsg').className = 'msg'; $('#formMsg').textContent = r.error; return; }
  S.photoId = r.id; $('#photoName').textContent = r.name; $('#photoClear').hidden = false; $('#formMsg').textContent = '';
});
$('#photoClear').addEventListener('click', () => { S.photoId = null; $('#photoName').textContent = 'No photo (JPEG/PNG, max 5 MB)'; $('#photoClear').hidden = true; });

$('#reportForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#saveBtn').disabled = true; $('#formMsg').className = 'msg'; $('#formMsg').textContent = 'Saving...';
  const r = await api.submitReport({ type: S.formType, description: $('#description').value, date: $('#date').value, location: $('#location').value, retrieval_location: $('#retrieval').value }, S.photoId);
  $('#saveBtn').disabled = false;
  if (!r.ok) { $('#formMsg').textContent = r.errors.join(' '); return; }
  closeForm();
  if (r.mode === 'online') { toast(`Report ${r.report_id} sent to the server`); activity(`Report ${r.report_id} created on the server`); }
  else { toast(r.note || 'Saved on this computer', 'warn'); activity(`Report ${r.report_id} saved offline`); }
  await refresh(); loadRecords();
});

// ---------- sync ----------
async function renderPending() {
  const list = await api.listPending();
  $('#emptyPending').hidden = list.length > 0; $('#pendingTable').hidden = list.length === 0;
  $('#pendingRows').innerHTML = list.map(p => `<tr>
    <td>${esc(new Date(p.created_at).toLocaleString())}</td><td>${esc(p.type)}</td><td>${esc(p.description)}${p.photo_file ? ' (photo)' : ''}</td>
    <td>${esc(p.location)}${p.retrieval_location ? ' &rarr; ' + esc(p.retrieval_location) : ''}</td>
    <td><span class="tag ${p.status === 'rejected' ? 'rejected' : 'pending'}">${p.status === 'rejected' ? 'Rejected' : 'Waiting'}</span>${p.last_error ? `<div class="hint">${esc(p.last_error)}</div>` : ''}</td>
    <td><button type="button" class="btn ghost small" data-discard="${esc(p.report_id)}">Discard</button></td></tr>`).join('');
}
$('#pendingRows').addEventListener('click', async e => {
  const b = e.target.closest('[data-discard]'); if (!b) return;
  if (!confirm('Discard this report from this computer? It will not be uploaded.')) return;
  await api.discardPending(b.dataset.discard); activity('Discarded report ' + b.dataset.discard); refresh();
});
$('#syncBtn').addEventListener('click', async () => { $('#syncBtn').disabled = true; api.log('sync.clicked'); await api.runSync(); refresh(); });

api.onSyncProgress(p => {
  if (p.state) applyState(p.state);
  if (p.type === 'start') activity(`Sync started (${p.total} report${p.total === 1 ? '' : 's'})`);
  else if (p.type === 'item') {
    const label = { synced: 'uploaded', duplicate: 'already on server', rejected: 'rejected', failed: 'failed, will retry', retry: 'stopped' }[p.result];
    activity(`${p.report_id}: ${label}${p.message ? ' - ' + p.message : ''}`);
  } else if (p.type === 'done') {
    const s = p.summary; activity(`Sync finished: ${s.synced + s.duplicates} done, ${s.rejected} rejected, ${s.failed} to retry`);
    if (s.synced) toast(`${s.synced} report${s.synced === 1 ? '' : 's'} synced`);
    refresh(); if (S.view === 'records') loadRecords();
  }
});
api.onNetworkStatus(s => {
  applyState(s);
  activity(s.online ? 'Back online' : 'Connection lost - new reports will be saved on this computer');
  if (s.online) toast('Back online'); else toast('Offline: reports will be saved on this computer', 'warn');
  if (S.view === 'records') loadRecords(); else renderPending();
});

api.log('window.opened');
api.getState().then(applyState);
