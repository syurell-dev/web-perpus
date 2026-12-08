#!/usr/bin/env node
// ================================================================
// scripts/menu.js — Terminal Manager WEB-PERPUS
// Menu interaktif + ringkasan status server, database, dan data.
// Jalankan: npm run menu
// Non-interaktif: npm run menu -- status | help
// ================================================================
const readline = require('readline');
const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT, 'database', 'perpus.db');
const BACKUP_DIR = path.join(ROOT, 'database', 'backups');
const pkg = require(path.join(ROOT, 'package.json'));
const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const NODE_MIN = 22;

const W = 72;
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const esc = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (t) => esc('1', t);
const dim = (t) => esc('2', t);
const red = (t) => esc('31', t);
const green = (t) => esc('32', t);
const yellow = (t) => esc('33', t);
const cyan = (t) => esc('36', t);

const hr = (ch = '-') => dim(ch.repeat(W));
const pad = (t, n) => String(t).padEnd(n);
const row = (label, value) => '  ' + pad(label, 15) + ': ' + value;

let serverProcess = null;
let serverMode = null;
let busy = false;
let rendering = false;
let exitRequested = false;
let menuAfterStart = false;

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

// ----------------------------------------------------------------
// Helper
// ----------------------------------------------------------------
function getIPv4() {
  const result = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) result.push(net.address);
    }
  }
  return [...new Set(result)];
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatDate(d) {
  if (!d) return '-';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
}

function relative(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

function fileSizeIfExists(p) {
  try { return formatBytes(fs.statSync(p).size); } catch (e) { return null; }
}

async function probeServer() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/version`, {
      signal: AbortSignal.timeout(900)
    });
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      return { running: true, version: body.version || '?' };
    }
  } catch (e) { /* server belum jalan */ }
  return { running: false };
}

function dbStats() {
  const stats = { exists: fs.existsSync(DB_PATH), tableCounts: [] };
  if (!stats.exists) return stats;

  try {
    const st = fs.statSync(DB_PATH);
    stats.size = st.size;
    stats.mtime = st.mtime;
  } catch (e) { /* abaikan */ }

  let db = null;
  try {
    db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    const count = (sql) => {
      try { return db.prepare(sql).get().n; } catch (e) { return null; }
    };

    stats.anggota = count('SELECT COUNT(*) n FROM anggota');
    stats.anggotaAktif = count("SELECT COUNT(*) n FROM anggota WHERE status = 'aktif'");

    try {
      const b = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(stok_tersedia), 0) s FROM buku').get();
      stats.buku = b.n;
      stats.stok = b.s;
    } catch (e) { /* tabel belum ada */ }

    stats.pinjam = count('SELECT COUNT(*) n FROM peminjaman');
    stats.pinjamAktif = count("SELECT COUNT(*) n FROM peminjaman WHERE status IN ('dipinjam', 'sebagian')");
    stats.terlambat = count(`SELECT COUNT(*) n FROM peminjaman
      WHERE status IN ('dipinjam', 'sebagian') AND tanggal_jatuh < date('now', 'localtime')`);
    stats.digital = count('SELECT COUNT(*) n FROM buku_digital');

    try {
      stats.roles = db.prepare('SELECT role, COUNT(*) n FROM users GROUP BY role ORDER BY role').all();
      stats.akun = stats.roles.reduce((total, r) => total + r.n, 0);
    } catch (e) {
      stats.roles = [];
      stats.akun = null;
    }

    try {
      const tables = db.prepare(`SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
      stats.tableCounts = tables.map((t) => {
        let n = null;
        try { n = db.prepare(`SELECT COUNT(*) n FROM "${t.name}"`).get().n; } catch (e) { /* view/fts */ }
        return { name: t.name, n };
      });
    } catch (e) { /* abaikan */ }
  } catch (err) {
    stats.error = err.message;
  } finally {
    if (db) { try { db.close(); } catch (e) { /* abaikan */ } }
  }
  return stats;
}

function roleSummary(roles) {
  if (!roles || !roles.length) return '-';
  return roles.map((r) => `${r.role} ${r.n}`).join(', ');
}

// ----------------------------------------------------------------
// Tampilan utama
// ----------------------------------------------------------------
function printItem(no, aksi, perintah) {
  console.log(`  ${pad('[' + no + ']', 5)}${pad(aksi, 44)}${dim(perintah)}`);
}

async function renderDashboard(withPrompt = true) {
  if (rendering) return;
  rendering = true;

  const probe = await probeServer();
  const stats = dbStats();
  const ips = getIPv4();
  const lan = ips[0] || '127.0.0.1';
  const nodeVersion = process.version;
  const nodeOk = parseInt(nodeVersion.replace(/^v/, ''), 10) >= NODE_MIN;

  if (withPrompt && process.stdout.isTTY) process.stdout.write('\r\x1b[2K');

  console.log('');
  console.log(bold('=' .repeat(W)));
  console.log(bold('  WEB-PERPUS  v' + pkg.version + '  -  Terminal Manager'));
  console.log(bold('=' .repeat(W)));
  console.log(row('Aplikasi', 'Web Perpus v' + pkg.version + ' (' + (pkg.description || '-') + ')'));
  console.log(row('Node.js', nodeVersion + (nodeOk ? green('  OK') : red('  butuh >= v' + NODE_MIN))));
  console.log(row('Sistem', `${os.platform()} ${os.release()} (${os.arch()})`));
  console.log(row('Folder', ROOT));
  console.log(row('Mode', process.env.NODE_ENV || 'development'));

  console.log(hr());
  console.log('  ' + bold('SERVER'));
  if (serverProcess) {
    console.log(row('Status', green(`BERJALAN - dikelola menu (PID ${serverProcess.pid}, mode ${serverMode})`)));
  } else if (probe.running) {
    console.log(row('Status', yellow(`BERJALAN - proses lain di port ${PORT} (versi ${probe.version})`)));
  } else {
    console.log(row('Status', red('BERHENTI')));
  }
  console.log(row('Alamat lokal', `http://localhost:${PORT}`));
  console.log(row('Alamat LAN', `http://${lan}:${PORT}` + (ips.length > 0 ? dim('  (menu 5 untuk semua alamat)') : '')));
  console.log(row('Bind host', `${HOST}:${PORT}`));

  console.log(hr());
  console.log('  ' + bold('DATABASE'));
  if (!stats.exists) {
    console.log(row('File', red('database/perpus.db belum ada')));
  } else {
    console.log(row('File', `database/perpus.db (${formatBytes(stats.size)})`));
    const wal = fileSizeIfExists(DB_PATH + '-wal');
    const shm = fileSizeIfExists(DB_PATH + '-shm');
    const extras = [];
    if (wal && wal !== '0 B') extras.push('WAL ' + wal);
    if (shm && shm !== '0 B') extras.push('SHM ' + shm);
    if (extras.length) console.log(row('WAL / SHM', extras.join('  ')));
    console.log(row('Terakhir ubah', formatDate(stats.mtime)));
    if (stats.error) console.log(row('Catatan', red(stats.error)));
  }

  console.log(hr());
  console.log('  ' + bold('RINGKASAN DATA'));
  if (!stats.exists) {
    console.log(row('Data', dim('belum tersedia')));
  } else {
    console.log(row('Anggota', `${stats.anggota} total, ${stats.anggotaAktif} aktif`));
    console.log(row('Buku', `${stats.buku} judul, ${stats.stok} stok tersedia`));
    console.log(row('Peminjaman', `${stats.pinjam} total, ${stats.pinjamAktif} aktif, ${stats.terlambat} terlambat`));
    console.log(row('Buku digital', String(stats.digital)));
    console.log(row('Akun login', `${stats.akun} (${roleSummary(stats.roles)})`));
  }

  console.log(hr());
  console.log('  ' + bold('MENU'));
  printItem('1', 'Jalankan server (dev, auto-reload)', 'npm run dev');
  printItem('2', 'Jalankan server (production, tanpa reload)', 'npm start');
  printItem('3', 'Hentikan server yang dijalankan menu ini', '');
  printItem('4', 'Buka aplikasi di browser', `http://localhost:${PORT}`);
  printItem('5', 'Tampilkan semua alamat akses HP / LAN', '');
  printItem('6', 'Backup database (aman saat server jalan)', 'database/backups/');
  printItem('7', 'Detail tabel & ukuran database', '');
  printItem('8', 'Jalankan semua tes (security + auth)', 'npm test');
  printItem('9', 'Tes otomatis alur peminjaman', 'npm run test:alur');
  printItem('10', 'Audit keamanan dependensi', 'npm audit');
  printItem('11', 'Buat ulang akun kiosk (password default)', 'scripts/create-kiosk-user.js');
  printItem('12', 'Bantuan, tips, dan perintah manual', '');
  printItem('0', 'Keluar dari menu', '');
  console.log(bold('=' .repeat(W)));

  if (withPrompt) {
    rl.setPrompt(cyan(' Pilih menu (angka + Enter, Enter kosong = refresh): '));
    rl.prompt();
  }
  rendering = false;
}

// ----------------------------------------------------------------
// Aksi server
// ----------------------------------------------------------------
function maybeShowMenuFromLog(text) {
  if (!menuAfterStart) return;
  if (/Server berjalan di|\[nodemon\] starting|Server jalan di/i.test(text)) {
    menuAfterStart = false;
    setTimeout(() => {
      if (!busy && !rendering && !exitRequested) renderDashboard();
    }, 400);
  }
}

async function startServer(mode) {
  const probe = await probeServer();
  if (serverProcess || probe.running) {
    console.log(yellow('\nServer sudah berjalan. Hentikan dulu dengan menu [3].'));
    return;
  }

  const env = {
    ...process.env,
    HOST,
    PORT: String(PORT),
    NODE_ENV: mode === 'production' ? 'production' : 'development'
  };

  console.log('');
  console.log(bold(`Menjalankan server (${mode})...`));
  console.log(`  Lokal : http://localhost:${PORT}`);
  for (const ip of getIPv4()) console.log(`  LAN   : http://${ip}:${PORT}`);
  console.log(dim('  Log server tampil di bawah. Tekan Enter untuk memunculkan menu kembali.\n'));

  if (mode === 'production') {
    serverProcess = spawn(process.execPath, ['server.js'], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe']
    });
  } else {
    serverProcess = spawn(npmCmd, ['run', 'dev'], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32'
    });
  }
  serverMode = mode;
  menuAfterStart = true;

  serverProcess.stdout.on('data', (data) => {
    process.stdout.write(data);
    maybeShowMenuFromLog(data.toString());
  });
  serverProcess.stderr.on('data', (data) => process.stderr.write(data));

  serverProcess.on('close', (code) => {
    if (!serverProcess) return;
    serverProcess = null;
    serverMode = null;
    console.log(`\n${yellow('Server berhenti')} (kode ${code}).`);
    setTimeout(() => {
      if (!busy && !rendering && !exitRequested) renderDashboard();
    }, 300);
  });
}

function stopServer() {
  return new Promise((resolve) => {
    if (!serverProcess) {
      console.log(yellow('\nTidak ada server yang dikelola menu ini.'));
      probeServer().then((probe) => {
        if (probe.running) {
          console.log(yellow(`Port ${PORT} masih dipakai proses lain. Hentikan dari terminal tempat server itu dijalankan.`));
        } else {
          console.log(dim('Server memang sedang berhenti.'));
        }
        resolve();
      });
      return;
    }

    const pid = serverProcess.pid;
    const proc = serverProcess;
    serverProcess = null;
    serverMode = null;
    menuAfterStart = false;
    proc.removeAllListeners('close');

    console.log(`\nMenghentikan server (PID ${pid})...`);
    if (process.platform === 'win32') {
      exec(`taskkill /pid ${pid} /T /F`, () => {
        setTimeout(resolve, 500);
      });
    } else {
      try { proc.kill('SIGINT'); } catch (e) { /* abaikan */ }
      setTimeout(resolve, 700);
    }
  });
}

function openBrowser() {
  const url = `http://localhost:${PORT}`;
  console.log(`\nMembuka ${url} ...`);
  if (process.platform === 'win32') exec(`start "" "${url}"`);
  else if (process.platform === 'darwin') exec(`open "${url}"`);
  else exec(`xdg-open "${url}"`);
}

function showAddresses() {
  const ips = getIPv4();
  console.log('');
  console.log(bold('ALAMAT AKSES'));
  console.log(`  Komputer ini : http://localhost:${PORT}`);
  console.log(`  Nama host    : http://${os.hostname()}:${PORT}`);
  if (!ips.length) {
    console.log(yellow('  Tidak ada alamat LAN terdeteksi.'));
  } else {
    console.log('  Jaringan     :');
    for (const ip of ips) console.log(`                 http://${ip}:${PORT}`);
  }
  console.log('');
  console.log(dim('  Tips: HP dan komputer harus di Wi-Fi/jaringan yang sama.'));
  console.log(dim('  Jika tidak bisa dibuka, izinkan Node.js di Windows Firewall.'));
  console.log(dim('  Alamat LAN bisa berubah jika IP dari router berganti (DHCP).'));
}

// ----------------------------------------------------------------
// Aksi database
// ----------------------------------------------------------------
async function backupDB() {
  if (!fs.existsSync(DB_PATH)) {
    console.log(red('\nDatabase belum ada. Jalankan server sekali agar database dibuat.'));
    return;
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const now = new Date();
  const stamp = now.getFullYear() +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0') + '-' +
    String(now.getHours()).padStart(2, '0') +
    String(now.getMinutes()).padStart(2, '0') +
    String(now.getSeconds()).padStart(2, '0');
  const dest = path.join(BACKUP_DIR, `perpus-${stamp}.db`);

  console.log('\nMembuat backup online (aman walau server berjalan)...');
  let db = null;
  try {
    db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    await db.backup(dest);
    console.log(green('Backup berhasil: ') + relative(dest) + `  (${formatBytes(fs.statSync(dest).size)})`);
  } catch (err) {
    console.log(red('Backup gagal: ') + err.message);
  } finally {
    if (db) { try { db.close(); } catch (e) { /* abaikan */ } }
  }

  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.db'))
      .map((f) => ({ f, m: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, 5);
    if (files.length) {
      console.log(dim('\nBackup terbaru:'));
      for (const file of files) {
        const full = path.join(BACKUP_DIR, file.f);
        console.log(dim(`  - ${file.f}  (${formatBytes(fs.statSync(full).size)}, ${formatDate(new Date(file.m))})`));
      }
    }
  } catch (e) { /* abaikan */ }
}

async function showDbDetail() {
  const stats = dbStats();
  console.log('');
  console.log(bold('DETAIL DATABASE'));
  if (!stats.exists) {
    console.log(red('  database/perpus.db belum ada.'));
    return;
  }
  console.log(row('Path', relative(DB_PATH)));
  console.log(row('Ukuran', formatBytes(stats.size)));
  console.log(row('Terakhir ubah', formatDate(stats.mtime)));
  console.log(row('WAL', fileSizeIfExists(DB_PATH + '-wal') || '-'));
  console.log(row('SHM', fileSizeIfExists(DB_PATH + '-shm') || '-'));
  console.log(row('Backup', relative(BACKUP_DIR)));

  console.log('');
  console.log('  ' + bold(pad('Tabel', 26) + pad('Baris', 12) + 'Keterangan'));
  console.log('  ' + dim(pad('-'.repeat(24), 26) + pad('-'.repeat(8), 12) + '-'.repeat(20)));
  for (const t of stats.tableCounts) {
    const note = t.n === null ? 'tidak bisa dihitung' : '';
    console.log('  ' + pad(t.name, 26) + pad(t.n === null ? '-' : String(t.n), 12) + note);
  }
  if (!stats.tableCounts.length) console.log(dim('  (tidak ada tabel)'));
}

// ----------------------------------------------------------------
// Aksi tes & perintah
// ----------------------------------------------------------------
function runAndWait(command, args, label) {
  return new Promise((resolve) => {
    console.log(`\n${bold(label)}\n`);
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: process.platform === 'win32' && command.endsWith('.cmd'),
      env: { ...process.env }
    });
    child.on('close', (code) => {
      console.log('');
      console.log(code === 0 ? green('Selesai tanpa error.') : red(`Selesai dengan kode ${code}.`));
      resolve(code);
    });
    child.on('error', (err) => {
      console.log(red('Gagal menjalankan perintah: ') + err.message);
      resolve(1);
    });
  });
}

function runKioskScript() {
  console.log('');
  console.log(yellow('PERHATIAN: akun kiosk akan dibuat ulang.'));
  console.log(yellow('Username: kiosk  |  Password: kiosk123  |  wajib ganti saat login.'));
  console.log(dim('Disarankan mengatur akun kiosk lewat menu Pengaturan di aplikasi.'));
  return runAndWait(process.execPath, ['scripts/create-kiosk-user.js'], 'Membuat ulang akun kiosk...');
}

function showHelp() {
  console.log('');
  console.log(bold('BANTUAN & TIPS'));
  console.log('');
  console.log('  ' + bold('Cara pakai menu'));
  console.log('   - Ketik angka lalu Enter. Tekan Enter kosong untuk refresh status.');
  console.log('   - Menu ini hanya alat bantu lokal; semua aksi bisa dijalankan manual.');
  console.log('   - Saat server berjalan, log tampil di terminal. Tekan Enter untuk');
  console.log('     memunculkan menu lagi tanpa menghentikan server.');
  console.log('');
  console.log('  ' + bold('Perintah manual yang setara'));
  console.log('   npm run dev          Server development + auto-reload (nodemon)');
  console.log('   npm start            Server production (node server.js)');
  console.log('   npm test             Semua tes (node --test)');
  console.log('   npm run test:unit    Tes keamanan saja');
  console.log('   npm run test:auth    Tes autentikasi saja');
  console.log('   npm run test:alur    Tes otomatis alur peminjaman');
  console.log('   npm audit            Cek kerentanan dependensi');
  console.log('   npm run menu -- status   Ringkasan status tanpa mode interaktif');
  console.log('');
  console.log('  ' + bold('Tips server & jaringan'));
  console.log('   - Server bind ke ' + HOST + ':' + PORT + ' agar bisa diakses dari HP.');
  console.log('   - HP dan komputer harus berada di Wi-Fi/jaringan yang sama.');
  console.log('   - Jika alamat LAN tidak bisa dibuka, izinkan Node.js di Windows Firewall.');
  console.log('   - Matikan server lewat menu [3] agar proses anak (nodemon) ikut berhenti.');
  console.log('');
  console.log('  ' + bold('Tips database'));
  console.log('   - Backup aman dilakukan saat server berjalan (SQLite online backup).');
  console.log('   - Hasil backup tersimpan di database/backups/.');
  console.log('   - Restore database bisa dilakukan dari menu Pengaturan aplikasi.');
  console.log('');
  console.log('  ' + bold('Akun & keamanan'));
  console.log('   - Akun siswa/guru dibuat dari menu Anggota (password acak + kartu akun).');
  console.log('   - Akun kiosk sebaiknya diatur lewat menu Pengaturan, bukan script default.');
  console.log('   - Ganti password admin default setelah login pertama.');
  console.log('');
  console.log('  ' + bold('Non-interaktif'));
  console.log('   npm run menu -- status   Cetak ringkasan lalu keluar.');
  console.log('   npm run menu -- help     Cetak bantuan ini lalu keluar.');
}

// ----------------------------------------------------------------
// Keluar
// ----------------------------------------------------------------
async function exitMenu() {
  if (serverProcess) {
    console.log(yellow('\nServer masih berjalan. Hentikan dulu dengan menu [3].'));
    return false;
  }
  exitRequested = true;
  console.log('\nSampai jumpa.');
  rl.close();
  process.exit(0);
}

// ----------------------------------------------------------------
// Input
// ----------------------------------------------------------------
async function handleCommand(input) {
  switch (input) {
    case '1':
      await startServer('development');
      break;
    case '2':
      await startServer('production');
      break;
    case '3':
      await stopServer();
      break;
    case '4':
      openBrowser();
      break;
    case '5':
      showAddresses();
      break;
    case '6':
      await backupDB();
      break;
    case '7':
      await showDbDetail();
      break;
    case '8':
      await runAndWait(npmCmd, ['test'], 'Menjalankan semua tes...');
      break;
    case '9':
      await runAndWait(npmCmd, ['run', 'test:alur'], 'Menjalankan tes otomatis alur peminjaman...');
      break;
    case '10':
      await runAndWait(npmCmd, ['audit'], 'Audit dependensi...');
      break;
    case '11':
      await runKioskScript();
      break;
    case '12':
      showHelp();
      break;
    case '0':
      return exitMenu();
    default:
      console.log(red(`\nPilihan "${input}" tidak dikenal. Ketik 12 untuk bantuan.`));
      break;
  }
  return true;
}

rl.on('line', async (line) => {
  if (busy || exitRequested) return;

  const input = line.trim();
  if (input === '') {
    if (serverProcess || !rendering) renderDashboard();
    return;
  }

  busy = true;
  try {
    const lanjut = await handleCommand(input);
    if (lanjut !== false && !exitRequested) {
      busy = false;
      await renderDashboard();
      return;
    }
  } catch (err) {
    console.log(red('\nTerjadi kesalahan: ') + err.message);
  } finally {
    busy = false;
  }

  if (!exitRequested) await renderDashboard();
});

process.on('SIGINT', async () => {
  if (serverProcess) {
    console.log(yellow('\nMenghentikan server sebelum keluar...'));
    await stopServer();
  }
  exitRequested = true;
  rl.close();
  process.exit(0);
});

// ----------------------------------------------------------------
// Start
// ----------------------------------------------------------------
const arg = (process.argv[2] || '').toLowerCase();

(async () => {
  if (arg === 'status' || arg === '--status') {
    await renderDashboard(false);
    process.exit(0);
  }
  if (arg === 'help' || arg === '--help' || arg === '-h') {
    showHelp();
    process.exit(0);
  }

  if (process.stdout.isTTY) console.clear();
  console.log(dim('Memuat Terminal Manager...'));
  setTimeout(() => renderDashboard(), 300);
})();
