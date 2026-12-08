// ================================================================
// test/auth.test.js — Tes autentikasi & CSRF tanpa server manual
// Aplikasi Express kecil dijalankan di port acak selama tes.
// ================================================================
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');

const auth = require('../middleware/auth');
const authRouter = require('../routes/auth');

let server;
let base;
let app;

test.before(async () => {
  app = express();
  app.use(express.json());
  app.use(auth.checkCSRF);
  app.use('/api/auth', authRouter);

  // Rute tiruan seperti di server.js
  app.get('/api/buku', auth.requireAuth, (req, res) => res.json({ status: 'ok' }));
  app.get('/buku.html', auth.requireAuth, (req, res) => res.send('halaman buku'));

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      server.unref();
      resolve();
    });
  });
});

test.after(() => {
  if (server) {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close();
  }
});

test('akses /api/buku tanpa login -> 401/302', async () => {
  const res = await fetch(base + '/api/buku', { redirect: 'manual' });
  assert.ok([401, 302].includes(res.status),
    `harusnya 401/302, dapat ${res.status}`);
});

test('akses /buku.html tanpa login -> redirect login', async () => {
  const res = await fetch(base + '/buku.html', { redirect: 'manual' });
  assert.ok([302, 401].includes(res.status),
    `harusnya 302/401, dapat ${res.status}`);
});

test('POST /api/auth/login tanpa Origin -> 403 (CSRF)', async () => {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'x' })
  });
  assert.strictEqual(res.status, 403);
});

test('login salah -> 401', async () => {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': base },
    body: JSON.stringify({ username: 'admin', password: 'salahbanget' })
  });
  assert.strictEqual(res.status, 401);
});
