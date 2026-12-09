// ================================================================
// test/security.test.js — Unit test tanpa server
// ================================================================
const test = require('node:test');
const assert = require('node:assert');
const { escapeCSV } = require('../utils/csv');
const { isAllowedDownloadUrl, findAsset } = require('../utils/github-update');

test('escapeCSV: netralkan formula injection', () => {
  assert.strictEqual(escapeCSV('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.strictEqual(escapeCSV('+cmd|calc'), "'+cmd|calc");
  assert.strictEqual(escapeCSV('-1+1'), "'-1+1");
  assert.strictEqual(escapeCSV('@admin'), "'@admin");
  assert.strictEqual(escapeCSV('\tDDE'), "'\tDDE");
});

test('escapeCSV: quote koma & petik', () => {
  assert.strictEqual(escapeCSV('a,b'), '"a,b"');
  assert.strictEqual(escapeCSV('ini "petik"'), '"ini ""petik"""');
});

test('escapeCSV: null & undefined jadi kosong', () => {
  assert.strictEqual(escapeCSV(null), '');
  assert.strictEqual(escapeCSV(undefined), '');
});

test('escapeCSV: nama dengan petik tunggal tidak jadi formula', () => {
  const nama = `Test'); alert('XSS`;
  const result = escapeCSV(nama);
  // Tidak diawali karakter formula berbahaya
  assert.ok(!/^[=+\-@\t\r]/.test(result));
  // Output tetap string literal yang aman
  assert.strictEqual(result, `Test'); alert('XSS`);
});

test('escapeCSV: nama dengan petik ganda di-escape', () => {
  const nama = `Test"); alert("XSS`;
  const result = escapeCSV(nama);
  // Harus dibungkus quote dan petik ganda di-double
  assert.ok(result.startsWith('"'));
  assert.ok(result.endsWith('"'));
  assert.ok(result.includes('""'));
});

test('escapeCSV: nama dengan petik + formula di-netralkan', () => {
  const nama = `=Test'); alert('XSS`;
  const result = escapeCSV(nama);
  // Harus diawali petik tunggal (netralisasi formula)
  assert.ok(result.startsWith("'="));
});

test('isAllowedDownloadUrl: hanya host GitHub resmi via HTTPS', () => {
  assert.ok(isAllowedDownloadUrl('https://github.com/a/b.zip'));
  assert.ok(isAllowedDownloadUrl('https://api.github.com/repos/a/b/releases'));
  assert.ok(isAllowedDownloadUrl('https://objects.githubusercontent.com/a.zip'));
  assert.ok(isAllowedDownloadUrl('https://release-assets.githubusercontent.com/a.zip'));
  assert.ok(!isAllowedDownloadUrl('https://evil.example.com/a.zip'));
  assert.ok(!isAllowedDownloadUrl('http://github.com/a.zip'));
  assert.ok(!isAllowedDownloadUrl('bukan url'));
});

test('findAsset: pilih ZIP sesuai platform rilis', () => {
  const release = {
    tag_name: 'v1.6.0',
    assets: [
      { name: 'app-windows-v1.6.0.zip', browser_download_url: 'https://github.com/win.zip' },
      { name: 'app-linux-v1.6.0.zip', browser_download_url: 'https://github.com/linux.zip' }
    ]
  };
  assert.strictEqual(findAsset(release, 'win32').browser_download_url, 'https://github.com/win.zip');
  assert.strictEqual(findAsset(release, 'linux').browser_download_url, 'https://github.com/linux.zip');
  assert.strictEqual(findAsset(release, 'win32').version, '1.6.0');
  assert.strictEqual(findAsset({ tag_name: 'v1.6.0', assets: [] }, 'win32'), null);
});
