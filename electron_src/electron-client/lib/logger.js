'use strict';
const fs = require('fs');
const path = require('path');

// Client-side action log: one line per action, appended to a file in the user-data folder.
// Never pass passwords or tokens in `details`.
class Logger {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'lostfound-client.log');
  }

  log(action, details = {}, level = 'INFO') {
    const safeAction = String(action).replace(/[^\w.:-]/g, '_').slice(0, 60); // no newline injection from the renderer
    const extra = details && Object.keys(details).length ? ' ' + JSON.stringify(details) : '';
    const line = `${new Date().toISOString()} [${level}] ${safeAction}${extra}\n`;
    try { fs.appendFileSync(this.file, line); } catch { /* logging must never crash the app */ }
    return line;
  }
}

module.exports = { Logger };
