'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../lib/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lf-sec-'));
const fake = { encrypt: t => Buffer.from('enc:' + t.split('').reverse().join('')).toString('base64'),
               decrypt: b => Buffer.from(b, 'base64').toString().slice(4).split('').reverse().join('') };

test('server URL: http only for this computer and private networks, https for everything else', () => {
  const s = new Store(tmp());
  for (const ok of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://192.168.1.23:3000', 'http://10.0.0.5:3000',
                    'http://172.16.4.2:3000', 'http://lostfound.local:3000', 'https://lostfound.example.com'])
    assert.doesNotThrow(() => s.setServerUrl(ok), ok);
  for (const bad of ['http://example.com', 'http://8.8.8.8:3000', 'http://172.32.0.1', 'http://192.169.1.1', 'ftp://localhost'])
    assert.throws(() => s.setServerUrl(bad), bad);
});

test('session token is encrypted on disk when a keychain is available', () => {
  const dir = tmp();
  const s = new Store(dir, fake);
  s.setSession('SECRET-TOKEN-123', { email: 'staff@tku.edu.tw', role: 'staff' });
  const raw = fs.readFileSync(path.join(dir, 'lostfound-data.json'), 'utf8');
  assert.ok(!raw.includes('SECRET-TOKEN-123'), 'token must not appear in the file');
  assert.equal(new Store(dir, fake).getSession().token, 'SECRET-TOKEN-123');
});

test('an older plain-text token is upgraded to encrypted form on load', () => {
  const dir = tmp();
  new Store(dir).setSession('OLD-PLAIN-TOKEN', { email: 'staff@tku.edu.tw', role: 'staff' });
  const upgraded = new Store(dir, fake);
  assert.equal(upgraded.getSession().token, 'OLD-PLAIN-TOKEN');
  assert.ok(!fs.readFileSync(path.join(dir, 'lostfound-data.json'), 'utf8').includes('OLD-PLAIN-TOKEN'));
});

test('an undecryptable token forces a fresh login instead of crashing', () => {
  const dir = tmp();
  new Store(dir, fake).setSession('T', { email: 'a@b.c', role: 'staff' });
  const broken = new Store(dir, { encrypt: fake.encrypt, decrypt: () => { throw new Error('bad key'); } });
  assert.equal(broken.getSession(), null);
});
