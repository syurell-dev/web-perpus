// ================================================================
// routes/pengaturan.js — Pengaturan & Backup
// ================================================================
const express = require('express');
const router = express.Router();
const db = require('../db');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');
const auth = require('../middleware/auth');
const { isNodemon, spawnMaintenanceWorker } = require('../utils/maintenance');
const DB_PATH = path.join(__dirname, '..', 'database', 'perpus.db');

// Regex tanggal YYYY-MM-DD
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ================================================================
// GET /api/pengaturan — semua pengaturan
// ================================================================
router.get('/', (req, res) => {
  try {
    const rows = db.prepare('SELECT key, value, keterangan FROM pengaturan ORDER BY key ASC').all();

    // Info database
    let dbSize = 0, dbMtime = null;
    try {
      const stat = fs.statSync(DB_PATH);
      dbSize = stat.size;
      dbMtime = stat.mtime;
    } catch (e) { /* ignore */ }

    // Info sistem
    const counts = {
      buku:     db.prepare('SELECT COUNT(*) as n FROM buku').get().n,
      anggota:  db.prepare('SELECT COUNT(*) as n FROM anggota').get().n,
      peminjaman: db.prepare('SELECT COUNT(*) as n FROM peminjaman').get().n,
      detail:   db.prepare('SELECT COUNT(*) as n FROM peminjaman_detail').get().n
    };

    res.json({
      status: 'ok',
      data: rows,
      app: {
        version: pkg.version,
        name: pkg.name
      },
      info: {
        db_size: dbSize,
        db_size_human: (dbSize / 1024).toFixed(2) + ' KB',
        db_mtime: dbMtime,
        counts
      }
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});


// ================================================================
// PUT /api/pengaturan — update banyak setting sekaligus
// Body: { denda_per_hari: "1000", domain_expired_at: "2026-12-31", ... }
// ================================================================
router.put('/', (req, res) => {
  try {
    const updates = req.body || {};
    const allowedKeys = [
      'denda_per_hari',
      'lama_pinjam_default',
      'max_buku_per_pinjam',
      'nama_perpustakaan',
      'domain_expired_at' // ← BARU
    ];

    // Validasi
    const errors = [];
    for (const [k, v] of Object.entries(updates)) {
      if (!allowedKeys.includes(k)) continue;

      if (['denda_per_hari', 'lama_pinjam_default', 'max_buku_per_pinjam'].includes(k)) {
        const n = parseInt(v, 10);
        if (isNaN(n) || n < 0) errors.push(`${k} harus angka >= 0`);
      } else if (k === 'domain_expired_at') {
        // Boleh kosong (menghapus tanggal), atau harus format YYYY-MM-DD valid
        const s = String(v == null ? '' : v).trim();
        if (s !== '') {
          if (!DATE_RE.test(s)) {
            errors.push('domain_expired_at harus format YYYY-MM-DD');
            continue;
          }
          const d = new Date(s + 'T00:00:00');
          if (isNaN(d.getTime())) {
            errors.push('domain_expired_at bukan tanggal yang valid');
          }
        }
      }
    }
    if (errors.length) {
      return res.status(400).json({ status: 'error', message: errors.join(', ') });
    }

    const stmt = db.prepare('UPDATE pengaturan SET value = ? WHERE key = ?');
    const updateAll = db.transaction((data) => {
      let count = 0;
      for (const [k, v] of Object.entries(data)) {
        if (!allowedKeys.includes(k)) continue;
        stmt.run(String(v == null ? '' : v), k);
        count++;
      }
      return count;
    });

    const count = updateAll(updates);

    // Kembalikan setting terbaru
    const rows = db.prepare('SELECT key, value, keterangan FROM pengaturan ORDER BY key ASC').all();
    res.json({ status: 'ok', message: `${count} pengaturan berhasil disimpan`, data: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// GET /api/pengaturan/backup — Download database
// ================================================================
router.get('/backup', async (req, res) => {
  try {
    const tmp = path.join(__dirname, '..', 'database', `.backup-${Date.now()}.db`);

    // Gunakan native backup API (aman untuk DB yang sedang aktif)
    await db.backup(tmp);

    const now = new Date();
    const stamp = now.getFullYear() +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0') + '_' +
      String(now.getHours()).padStart(2, '0') +
      String(now.getMinutes()).padStart(2, '0');

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="perpus_backup_${stamp}.db"`);

    const stream = fs.createReadStream(tmp);
    stream.pipe(res);

    // Hapus file temporer setelah selesai dikirim
    stream.on('end', () => fs.unlink(tmp, () => {}));
    stream.on('error', () => fs.unlink(tmp, () => {}));
  } catch (err) {
    console.error('[backup]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Gagal membuat backup' });
  }
});

// ================================================================
// POST /api/pengaturan/reset — Reset data (BERBAHAYA)
// Body: { konfirmasi: "HAPUS" }
// ================================================================
router.post('/reset', (req, res) => {
  try {
    if (req.body.konfirmasi !== 'HAPUS') {
      return res.status(400).json({ status: 'error', message: 'Konfirmasi salah. Ketik "HAPUS" untuk konfirmasi.' });
    }

    const what = req.body.what || 'peminjaman'; // peminjaman | semua

    const doReset = db.transaction(() => {
      if (what === 'peminjaman') {
        db.prepare('DELETE FROM peminjaman_detail').run();
        db.prepare('DELETE FROM peminjaman').run();
        // Kembalikan stok semua buku
        db.prepare('UPDATE buku SET stok_tersedia = stok_total').run();
        return { pesan: 'Semua data peminjaman dihapus, stok buku direset' };
      } else if (what === 'semua') {
        db.prepare('DELETE FROM peminjaman_detail').run();
        db.prepare('DELETE FROM peminjaman').run();
        db.prepare('DELETE FROM buku').run();
        db.prepare('DELETE FROM anggota').run();
        return { pesan: 'Semua data (buku, anggota, peminjaman) dihapus' };
      }
      return { pesan: 'Tidak ada yang direset' };
    });

    const hasil = doReset();
    res.json({ status: 'ok', message: hasil.pesan });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/pengaturan/restore — Upload & Restore Database
// ================================================================
const multer = require('multer');
const os = require('os');

// Simpan file upload sementara di folder tmp
const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: 512 * 1024 * 1024 }, // maksimal 512 MB
});

function hapusBackupLama() {
  try {
    const dir = path.dirname(DB_PATH);
    const lama = fs.readdirSync(dir)
      .filter(n => n.startsWith('perpus.db.old-'))
      .map(n => ({ n, t: parseInt(n.split('.old-')[1], 10) || 0 }))
      .sort((a, b) => b.t - a.t);
    for (const item of lama.slice(3)) {
      try { fs.unlinkSync(path.join(dir, item.n)); } catch (e) {}
    }
  } catch (e) { /* abaikan */ }
}

// ================================================================
// POST /api/pengaturan/restore — Upload & Restore Database
//
// Penting: jangan process.exit tanpa menyalakan server lagi.
// Worker pemeliharaan menunggu proses ini berhenti, lalu menjalankan
// start.bat / start.sh sehingga aplikasi hidup kembali.
// ================================================================
router.post('/restore', upload.single('database_file'), async (req, res) => {
  const appDir = path.join(__dirname, '..');
  const installDir = path.dirname(appDir);
  let dbClosed = false;
  let backupPath = null;
  let copySelesai = false;

  const hapusUpload = () => {
    if (req.file && req.file.path) fs.unlink(req.file.path, () => {});
  };

  // Jika DB sudah ditutup, proses ini tidak bisa melayani request lagi.
  // Pastikan server dinyalakan kembali oleh worker.
  const gagalSetelahTutup = (message) => {
    hapusUpload();
    if (!res.headersSent) {
      res.status(500).json({ status: 'error', message });
    }
    try {
      spawnMaintenanceWorker({
        mode: 'restart',
        appDir,
        installDir,
        isDev: isNodemon(),
        platform: process.platform,
      });
    } catch (e) {
      console.error('[restore/restart]', e.message);
    }
    setTimeout(() => process.exit(1), 1200);
  };

  try {
    if (!req.file) {
      return res.status(400).json({ status: 'error', message: 'File tidak ditemukan' });
    }

    console.log('\n══════════════════════════════════════════');
    console.log('📥 RESTORE DATABASE DIMULAI');
    console.log('══════════════════════════════════════════');
    console.log('File uploaded:', req.file.originalname);
    console.log('Ukuran upload:', req.file.size, 'bytes');
    console.log('Path temp:', req.file.path);

    // Validasi header SQLite
    if (req.file.size < 10000) {
      throw new Error(`File terlalu kecil (${req.file.size} bytes). Minimal 10KB.`);
    }

    const fd = fs.openSync(req.file.path, 'r');
    const headerBuf = Buffer.alloc(16);
    fs.readSync(fd, headerBuf, 0, 16, 0);
    fs.closeSync(fd);
    const header = headerBuf.toString('utf8', 0, 15);

    if (header !== 'SQLite format 3') {
      throw new Error(`Bukan file SQLite valid. Header: "${header}"`);
    }
    console.log('✅ Header SQLite valid');

    // SECURITY: Validasi isi database sebelum menimpa DB lama
    try {
      const Database = require('better-sqlite3');
      const vdb = new Database(req.file.path, { readonly: true });
      try {
        const tables = new Set(
          vdb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name)
        );
        const wajib = ['users', 'anggota', 'buku', 'peminjaman', 'peminjaman_detail', 'pengaturan'];
        const hilang = wajib.filter(t => !tables.has(t));
        if (hilang.length) {
          throw new Error(`tabel ${hilang.join(', ')} tidak ditemukan`);
        }
        const cek = vdb.prepare('PRAGMA integrity_check').get();
        const hasil = cek ? Object.values(cek)[0] : 'unknown';
        if (String(hasil).toLowerCase() !== 'ok') {
          throw new Error('Integritas database tidak valid: ' + hasil);
        }
      } finally {
        vdb.close();
      }
      console.log('✅ Struktur database valid');
    } catch (vErr) {
      hapusUpload();
      return res.status(400).json({ status: 'error', message: 'File database ditolak: ' + vErr.message });
    }

    const dbSizeBefore = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    console.log('Ukuran DB sebelum:', dbSizeBefore, 'bytes');

    // Tutup koneksi agar file DB bisa diganti (khususnya di Windows).
    db.close();
    dbClosed = true;
    console.log('🔒 DB ditutup');

    // Beri jeda agar handle file benar-benar lepas.
    await new Promise(resolve => setTimeout(resolve, 300));

    try {
      // Hapus WAL & SHM lama
      [DB_PATH + '-wal', DB_PATH + '-shm'].forEach(f => {
        if (fs.existsSync(f)) {
          fs.unlinkSync(f);
          console.log('🗑️ Dihapus:', path.basename(f));
        }
      });

      // Simpan file lama sebagai safety
      if (fs.existsSync(DB_PATH)) {
        backupPath = DB_PATH + '.old-' + Date.now();
        fs.copyFileSync(DB_PATH, backupPath);
        console.log('💾 File lama disimpan');
      }

      // COPY FILE BARU
      fs.copyFileSync(req.file.path, DB_PATH);
      const dbSizeAfter = fs.statSync(DB_PATH).size;
      console.log('📁 DB baru:', dbSizeAfter, 'bytes');

      if (dbSizeAfter !== req.file.size) {
        throw new Error(`Copy gagal! Upload: ${req.file.size}, DB: ${dbSizeAfter}`);
      }
      console.log('✅ Ukuran cocok');

      // Verifikasi isi
      const Database = require('better-sqlite3');
      const vdb = new Database(DB_PATH, { readonly: true });
      try {
        const n = vdb.prepare('SELECT COUNT(*) as n FROM anggota').get().n;
        const cekTabel = vdb.prepare("SELECT COUNT(*) as n FROM sqlite_master WHERE type = 'table'").get().n;
        if (cekTabel < 6) throw new Error('Jumlah tabel tidak lengkap');
        console.log(`✅ Verifikasi: ${n} anggota, ${cekTabel} tabel di DB baru`);
      } finally {
        vdb.close();
      }

      copySelesai = true;
      hapusUpload();
      hapusBackupLama();

      // Nyalakan server kembali lewat worker setelah proses ini berhenti.
      spawnMaintenanceWorker({
        mode: 'restart',
        appDir,
        installDir,
        isDev: isNodemon(),
        platform: process.platform,
      });

      if (isNodemon()) {
        // Bantu nodemon mendeteksi perubahan agar restart.
        try {
          const now = new Date();
          fs.utimesSync(path.join(appDir, 'server.js'), now, now);
        } catch (e) {}
      }

      res.json({
        status: 'ok',
        message: `Restore berhasil (${dbSizeBefore} → ${dbSizeAfter} bytes). Server akan menyala kembali otomatis...`,
      });

      setTimeout(() => process.exit(0), 1200);
    } catch (copyErr) {
      console.error('❌ COPY GAGAL:', copyErr.message);

      // Rollback ke database lama hanya jika penyalinan belum selesai.
      if (!copySelesai && backupPath && fs.existsSync(backupPath)) {
        try {
          fs.copyFileSync(backupPath, DB_PATH);
          console.log('↩️ Database lama dikembalikan');
        } catch (rollbackErr) {
          console.error('❌ Rollback gagal:', rollbackErr.message);
        }
      }

      gagalSetelahTutup('Restore gagal: ' + copyErr.message);
    }
  } catch (err) {
    console.error('❌ RESTORE GAGAL:', err.message);

    if (dbClosed) {
      gagalSetelahTutup(err.message);
    } else {
      hapusUpload();
      if (!res.headersSent) {
        res.status(500).json({ status: 'error', message: err.message });
      }
    }
  }
});

// ================================================================
// AKUN MODE KIOSK
// Akun dengan role 'kiosk' dipakai untuk login ke layar kiosk
// (setelah login otomatis diarahkan ke /kiosk.html).
// ================================================================
const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

function getKioskUser() {
  return db.prepare(
    'SELECT id, username, last_login FROM users WHERE role = ? ORDER BY id ASC'
  ).get('kiosk');
}

// GET /api/pengaturan/kiosk — info akun kiosk
router.get('/kiosk', (req, res) => {
  try {
    const user = getKioskUser();
    res.json({
      status: 'ok',
      data: {
        exists: !!user,
        username: user ? user.username : '',
        last_login: user ? user.last_login : null
      }
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// PUT /api/pengaturan/kiosk — ubah nama akun & password kiosk
// Body: { username: "kiosk", password: "opsional (min 8 karakter)" }
router.put('/kiosk', (req, res) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');

    const errors = [];
    if (!USERNAME_RE.test(username)) {
      errors.push('Nama akun kiosk harus 3-32 karakter (huruf, angka, titik, garis bawah, atau strip)');
    }
    if (password && password.length < 8) {
      errors.push('Password kiosk minimal 8 karakter');
    }
    if (errors.length) {
      return res.status(400).json({ status: 'error', message: errors.join(', ') });
    }

    const existing = getKioskUser();
    const bentrok = db.prepare('SELECT id, role FROM users WHERE username = ? AND id != ?')
      .get(username, existing ? existing.id : -1);
    if (bentrok) {
      return res.status(400).json({
        status: 'error',
        message: 'Nama akun sudah dipakai akun lain. Gunakan nama akun yang berbeda.'
      });
    }

    if (!existing && !password) {
      return res.status(400).json({
        status: 'error',
        message: 'Password wajib diisi saat membuat akun kiosk baru'
      });
    }

    if (existing) {
      if (password) {
        const { hash, salt } = db.hashPassword(password);
        db.prepare(`UPDATE users SET username = ?, password_hash = ?, password_salt = ?, must_change_pw = 0 WHERE id = ?`)
          .run(username, hash, salt, existing.id);
        // Paksa login ulang di perangkat kiosk yang masih memakai password lama
        auth.destroySessionsByRole('kiosk');
      } else {
        db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, existing.id);
      }
    } else {
      const { hash, salt } = db.hashPassword(password);
      db.prepare(`INSERT INTO users (username, password_hash, password_salt, must_change_pw, role)
        VALUES (?, ?, ?, 0, 'kiosk')`).run(username, hash, salt);
    }

    res.json({
      status: 'ok',
      message: 'Akun kiosk berhasil disimpan',
      data: { exists: true, username }
    });
  } catch (err) {
    console.error('[pengaturan/kiosk]', err.message);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;