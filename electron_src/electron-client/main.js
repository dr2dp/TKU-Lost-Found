'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session, safeStorage } = require('electron');
const path = require('path');
const crypto = require('crypto');

const { Store } = require('./lib/store');
const { Logger } = require('./lib/logger');
const api = require('./lib/api');
const { SyncService } = require('./lib/syncService');
const { Controller } = require('./lib/controller');

let win;
let store, logger, sync, ctl;

// Photos the user picked, kept here in the main process. The renderer only ever sees an opaque id,
// so a compromised renderer cannot ask us to read or upload an arbitrary file from disk.
const pickedPhotos = new Map();
const photoPathFor = id => (id ? pickedPhotos.get(String(id)) || null : null);
// Forget the picked photo once the report is saved (online or offline); keep it if validation failed so the user can retry.
async function withPhoto(photoId, run) {
  const r = await run(photoPathFor(photoId));
  if (r && r.ok) pickedPhotos.delete(String(photoId));
  return r;
}

// Only our own renderer page may call IPC handlers.
function trusted(e) {
  try {
    const u = new URL(e.senderFrame.url);
    return u.protocol === 'file:' && decodeURIComponent(u.pathname).endsWith('/renderer/index.html');
  } catch { return false; }
}
function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error('Blocked IPC call from an untrusted page: ' + channel);
    return fn(e, ...args);
  });
}

// Deny every permission request (camera, microphone, notifications, ...) and webview embedding.
function lockDownSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // The page may only load images from the configured server (the CSP alone allows any http/https host).
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    let allowed = false;
    try { allowed = new URL(details.url).origin === new URL(store.getServerUrl()).origin; } catch { /* block */ }
    cb({ cancel: !allowed });
  });
  app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', ev => ev.preventDefault()));
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 900, minHeight: 600,
    title: 'Campus Lost & Found – Staff',
    show: false,                    // shown explicitly below so it always comes to the front
    backgroundColor: '#f5f7f6',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,   // renderer is isolated from Node
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu?.();
  const reveal = () => {
    if (win.isDestroyed() || win.isVisible()) return;
    win.center(); win.show(); win.focus();
    app.focus?.({ steal: true });   // macOS: bring the app in front of VS Code / Terminal
    console.log('Lost & Found window opened');
  };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 3000);         // fallback if ready-to-show never fires
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
}

function registerIpc() {
  handle('app:getState', () => ctl.state());
  handle('device:getId', () => store.deviceId);

  handle('auth:login', async (_e, email, password) => {
    const r = await ctl.login(email, password);
    if (r.ok) autoSyncIfReady('login');
    return r;
  });
  handle('auth:logout', () => ctl.logout());
  handle('settings:setServerUrl', async (_e, url) => {
    const r = ctl.setServerUrl(url);
    if (r.ok) await checkNetwork();
    return r;
  });

  handle('reports:submit', (_e, report, photoId) => withPhoto(photoId, p => ctl.submit(report, p)));
  handle('reports:saveOffline', (_e, report, photoId) => withPhoto(photoId, p => ctl.saveOffline(report, p)));
  handle('reports:listPending', () => store.listPending());
  handle('items:list', (_e, filters) => ctl.listItems(filters || {}));
  handle('reports:setStatus', (_e, id, status) => ctl.setStatus(String(id), String(status)));
  handle('reports:delete', (_e, id) => ctl.deleteReport(String(id)));
  handle('reports:discard', (_e, id) => ctl.discard(String(id)));

  handle('photo:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose an item photo',
      properties: ['openFile'],
      filters: [{ name: 'Images (JPEG/PNG)', extensions: ['jpg', 'jpeg', 'png'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      ctl.preparePhoto(r.filePaths[0]); // reject big / non-image files straight away
    } catch (e) {
      return { error: e.message };
    }
    const id = crypto.randomUUID();
    pickedPhotos.clear();                 // only one photo can be selected at a time
    pickedPhotos.set(id, r.filePaths[0]);
    return { id, name: path.basename(r.filePaths[0]) };
  });

  handle('sync:run', () => sync.run('manual'));
  handle('network:check', () => checkNetwork());

  handle('log:write', (_e, action, details) => {
    logger.log('ui.' + action, details && typeof details === 'object' ? details : {});
    return true;
  });
  handle('log:reveal', () => { shell.showItemInFolder(logger.file); return true; });
}

async function checkNetwork() {
  const { online, changed } = await ctl.checkNetwork();
  if (changed) {
    send('network:status', ctl.state());
    if (online) autoSyncIfReady('reconnected');
  }
  return ctl.state();
}

function autoSyncIfReady(trigger) {
  if (ctl.online && ctl.store.getSession() && ctl.store.pendingCount() > 0) {
    sync.run('auto-' + trigger).then(() => send('network:status', ctl.state()));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.log('Lost & Found is already running - bringing it to the front.');
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  const dir = app.getPath('userData');
  const secrets = safeStorage.isEncryptionAvailable()
    ? {
        encrypt: text => safeStorage.encryptString(text).toString('base64'),
        decrypt: b64 => safeStorage.decryptString(Buffer.from(b64, 'base64')),
      }
    : null; // no OS keychain available: fall back to the old behaviour
  store = new Store(dir, secrets);
  logger = new Logger(dir);
  sync = new SyncService({ store, api, logger, onProgress: p => send('sync:progress', { ...p, state: ctl.state() }) });
  ctl = new Controller({ store, api, logger, sync });

  logger.log('app.start', { deviceId: store.deviceId, version: app.getVersion() });
  lockDownSession();
  registerIpc();
  createWindow();

  checkNetwork();
  setInterval(checkNetwork, 5000); // connectivity monitor

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  logger?.log('app.quit');
  if (process.platform !== 'darwin') app.quit();
});
