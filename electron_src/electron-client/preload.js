'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The renderer gets only these named functions; it never sees Node, fs or the raw ipcRenderer.
const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const subscribe = (channel) => (cb) => {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('lostfound', {
  // auth + settings
  login: invoke('auth:login'),
  logout: invoke('auth:logout'),
  getState: invoke('app:getState'),
  setServerUrl: invoke('settings:setServerUrl'),
  getDeviceId: invoke('device:getId'),
  // reports
  submitReport: invoke('reports:submit'),
  saveOffline: invoke('reports:saveOffline'),
  listPending: invoke('reports:listPending'),
  discardPending: invoke('reports:discard'),
  listItems: invoke('items:list'),
  setStatus: invoke('reports:setStatus'),
  deleteReport: invoke('reports:delete'),
  pickPhoto: invoke('photo:pick'),
  // sync + status
  runSync: invoke('sync:run'),
  checkNow: invoke('network:check'),
  onSyncProgress: subscribe('sync:progress'),
  onNetworkStatus: subscribe('network:status'),
  // logging
  log: invoke('log:write'),
  revealLog: invoke('log:reveal'),
});
