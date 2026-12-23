'use strict';
const path = require('path');
const { openDb, seedDemoUsers } = require('./db');
const { createApp } = require('./app');

const db = openDb(path.join(__dirname, 'lostfound.db'));
seedDemoUsers(db);
const app = createApp({
  db,
  uploadDir: path.join(__dirname, 'uploads'),
  publicDir: path.join(__dirname, 'public'),
});
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`Lost & Found server running at http://127.0.0.1:${port}`);
  console.log('Demo accounts: student@tku.edu.tw / student123, staff@tku.edu.tw / staff123');
});
