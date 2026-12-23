'use strict';
// Built into Node 22.13+: nothing to compile on Windows.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64);
  const real = Buffer.from(hash, 'hex');
  return real.length === test.length && crypto.timingSafeEqual(real, test);
}

// Adds the one helper the app uses that node:sqlite lacks: transaction(fn) -> function that runs fn atomically.
function openDb(file = 'lostfound.db') {
  const db = new DatabaseSync(file);
  db.transaction = fn => (...args) => {
    db.exec('BEGIN');
    try { const r = fn(...args); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('student','staff'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      report_id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('Lost','Found')),
      description TEXT NOT NULL,
      photo TEXT,
      date TEXT NOT NULL,
      location TEXT NOT NULL,
      retrieval_location TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('Lost','Found','Returned','Cancelled')),
      owner_email TEXT NOT NULL,
      device_id TEXT,
      client_report_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (device_id, client_report_id)
    );
    CREATE INDEX IF NOT EXISTS idx_reports_date ON reports(date);
  `);
  return db;
}

const DEMO_USERS = [
  ['student@tku.edu.tw', 'student123', 'student'],
  ['student@demo.com', 'student123', 'student'],
  ['staff@tku.edu.tw', 'staff123', 'staff'],
];

function seedDemoUsers(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?, ?, ?)');
  for (const [email, pw, role] of DEMO_USERS) ins.run(email, hashPassword(pw), role);
}

module.exports = { openDb, seedDemoUsers, hashPassword, verifyPassword };
