// ================================================================
// db.js — Koneksi & Inisialisasi Database SQLite
// ================================================================
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_DIR = path.join(__dirname, 'database');
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

const DB_PATH = path.join(DB_DIR, 'perpus.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');

console.log(`📦 Database: ${DB_PATH}`);

// ================================================================
// SCHEMA
// ================================================================
db.exec(`
  -- ============ TABEL BUKU ============
  CREATE TABLE IF NOT EXISTS buku (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    kode_buku       TEXT UNIQUE,
    judul           TEXT NOT NULL,
    penulis         TEXT,
    penerbit        TEXT,
    tahun_terbit    INTEGER,
    isbn            TEXT,
    kategori        TEXT,
    stok_total      INTEGER NOT NULL DEFAULT 0,
    stok_tersedia   INTEGER NOT NULL DEFAULT 0,
    lokasi_rak      TEXT,
    cover_url       TEXT,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_buku_judul    ON buku(judul);
  CREATE INDEX IF NOT EXISTS idx_buku_penulis  ON buku(penulis);
  CREATE INDEX IF NOT EXISTS idx_buku_kategori ON buku(kategori);
  CREATE INDEX IF NOT EXISTS idx_buku_kode     ON buku(kode_buku);

  -- ============ TABEL ANGGOTA ============
  CREATE TABLE IF NOT EXISTS anggota (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    nis             TEXT UNIQUE NOT NULL,
    nama            TEXT NOT NULL,
    jenis           TEXT NOT NULL DEFAULT 'siswa',  -- siswa / guru / staf
    kelas           TEXT,
    jenis_kelamin   TEXT,                            -- L / P
    no_hp           TEXT,
    alamat          TEXT,
    status          TEXT NOT NULL DEFAULT 'aktif',   -- aktif / nonaktif
    tanggal_aktif_sampai DATE,                       -- BARU: Masa aktif (opsional)
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_anggota_nis   ON anggota(nis);
  CREATE INDEX IF NOT EXISTS idx_anggota_nama  ON anggota(nama);
  CREATE INDEX IF NOT EXISTS idx_anggota_kelas ON anggota(kelas);

  -- ============ TABEL PEMINJAMAN (header) ============
  CREATE TABLE IF NOT EXISTS peminjaman (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    kode_pinjam       TEXT UNIQUE NOT NULL,
    anggota_id        INTEGER NOT NULL,
    tanggal_pinjam    DATE NOT NULL,
    tanggal_jatuh     DATE NOT NULL,
    tanggal_kembali   DATE,
    status            TEXT NOT NULL DEFAULT 'dipinjam', -- dipinjam / dikembalikan / sebagian
    denda             INTEGER NOT NULL DEFAULT 0,
    catatan           TEXT,
    created_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (anggota_id) REFERENCES anggota(id) ON DELETE RESTRICT
  );

  -- ============ TABEL KUNJUNGAN (BUKU TAMU) ============
  CREATE TABLE IF NOT EXISTS kunjungan (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    anggota_id  INTEGER NOT NULL,
    tanggal     DATE NOT NULL,
    jam_masuk   DATETIME NOT NULL,
    tujuan      TEXT DEFAULT 'baca',
    FOREIGN KEY (anggota_id) REFERENCES anggota(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_kunjungan_tgl ON kunjungan(tanggal);

  CREATE INDEX IF NOT EXISTS idx_pinjam_anggota ON peminjaman(anggota_id);
  CREATE INDEX IF NOT EXISTS idx_pinjam_status  ON peminjaman(status);
  CREATE INDEX IF NOT EXISTS idx_pinjam_tgl     ON peminjaman(tanggal_pinjam);

  -- ============ TABEL PEMINJAMAN DETAIL (per buku) ============
  CREATE TABLE IF NOT EXISTS peminjaman_detail (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    peminjaman_id   INTEGER NOT NULL,
    buku_id         INTEGER NOT NULL,
    jumlah          INTEGER NOT NULL DEFAULT 1,
    status          TEXT NOT NULL DEFAULT 'dipinjam',
    tanggal_kembali DATE,
    denda           INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (peminjaman_id) REFERENCES peminjaman(id) ON DELETE CASCADE,
    FOREIGN KEY (buku_id)      REFERENCES buku(id)      ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_detail_pinjam ON peminjaman_detail(peminjaman_id);
  CREATE INDEX IF NOT EXISTS idx_detail_buku   ON peminjaman_detail(buku_id);

  -- ============ TABEL EKSEMPLAR (SALINAN FISIK BUKU) ============
  -- Setiap buku fisik punya identitas sendiri, walau judulnya sama.
  CREATE TABLE IF NOT EXISTS buku_eksemplar (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    buku_id         INTEGER NOT NULL,
    kode_eksemplar  TEXT UNIQUE NOT NULL,          -- kode gabungan kode_buku + nomor urut
    nomor_urut      INTEGER NOT NULL DEFAULT 1,     -- salinan ke-1, ke-2, ...
    status          TEXT NOT NULL DEFAULT 'tersedia', -- tersedia / dipinjam / hilang / rusak
    lokasi_rak      TEXT,
    catatan         TEXT,
    label_cetak     INTEGER NOT NULL DEFAULT 0,     -- 0 = label belum dicetak
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (buku_id) REFERENCES buku(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_eksemplar_buku   ON buku_eksemplar(buku_id);
  CREATE INDEX IF NOT EXISTS idx_eksemplar_status ON buku_eksemplar(status);
  CREATE INDEX IF NOT EXISTS idx_eksemplar_kode   ON buku_eksemplar(kode_eksemplar);

  -- ============ TABEL PENGATURAN ============
  CREATE TABLE IF NOT EXISTS pengaturan (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    keterangan  TEXT
  );

  -- ============ TABEL USERS ============
  CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT UNIQUE NOT NULL,
    password_hash   TEXT NOT NULL,
    password_salt   TEXT NOT NULL,
    must_change_pw  INTEGER NOT NULL DEFAULT 0,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_login      DATETIME
  );
`);

console.log('✅ Schema database siap');

// ================================================================
// MIGRASI OTOMATIS: Tambah kolom tanggal_aktif_sampai jika belum ada
// ================================================================
try {
  const tableInfo = db.prepare("PRAGMA table_info(anggota)").all();
  const hasColumn = tableInfo.some(c => c.name === 'tanggal_aktif_sampai');
  if (!hasColumn) {
    db.exec("ALTER TABLE anggota ADD COLUMN tanggal_aktif_sampai DATE");
    console.log("✅ Migrasi: Kolom tanggal_aktif_sampai berhasil ditambahkan");
  }
} catch (err) {
  console.error("❌ Gagal migrasi tanggal_aktif_sampai:", err.message);
}

// (Kode sebelumnya: Migrasi tanggal_aktif_sampai...)

// ▼▼▼ TAMBAHKAN BLOK INI ▼▼▼
try {
  const anggotaInfo = db.prepare("PRAGMA table_info(anggota)").all();
  const hasBanned = anggotaInfo.some(c => c.name === 'banned_until');
  if (!hasBanned) {
    db.exec("ALTER TABLE anggota ADD COLUMN banned_until DATE");
    console.log("✅ Migrasi: Kolom banned_until ditambahkan ke tabel anggota");
  }
} catch (err) {
  console.error("❌ Gagal migrasi banned_until:", err.message);
}
// ▲▲▲ SAMPAI SINI ▲▲▲

// ▼▼▼ MIGRASI MULTI-ROLE & BUKU DIGITAL ▼▼▼
try {
  const userInfo = db.prepare("PRAGMA table_info(users)").all();
  const hasRole = userInfo.some(c => c.name === 'role');
  const hasAnggotaId = userInfo.some(c => c.name === 'anggota_id');

  if (!hasRole) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'");
    console.log("✅ Migrasi: Kolom role ditambahkan ke tabel users");
  }
  if (!hasAnggotaId) {
    db.exec("ALTER TABLE users ADD COLUMN anggota_id INTEGER");
    console.log("✅ Migrasi: Kolom anggota_id ditambahkan ke tabel users");
  }

          // 1. Buat tabel jika belum ada
                db.exec(`
          CREATE TABLE IF NOT EXISTS buku_digital (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            judul TEXT NOT NULL,
            penulis TEXT,
            kategori TEXT,
            deskripsi TEXT,
            file_url TEXT NOT NULL,
            cover_url TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );
        `);

        const digitalInfo = db.prepare("PRAGMA table_info(buku_digital)").all();
        const hasFileUrl = digitalInfo.some(c => c.name === 'file_url');
        
        if (!hasFileUrl) {
          db.exec("ALTER TABLE buku_digital ADD COLUMN file_url TEXT");
          console.log("✅ Migrasi: Kolom file_url ditambahkan ke tabel buku_digital");
        }
} catch (err) {
  console.error("❌ Gagal migrasi tabel baru:", err.message);
}
// ▲▲▲ SAMPAI SINI ▲▲▲

// ================================================================
// MIGRASI: Eksemplar (salinan fisik) & relasi ke detail peminjaman
// ================================================================
try {
  const detailInfo = db.prepare("PRAGMA table_info(peminjaman_detail)").all();
  if (!detailInfo.some(c => c.name === 'eksemplar_id')) {
    db.exec("ALTER TABLE peminjaman_detail ADD COLUMN eksemplar_id INTEGER");
    console.log("✅ Migrasi: Kolom eksemplar_id ditambahkan ke peminjaman_detail");
  }
} catch (err) {
  console.error("❌ Gagal migrasi eksemplar_id:", err.message);
}

try {
  const eksInfo = db.prepare("PRAGMA table_info(buku_eksemplar)").all();
  if (!eksInfo.some(c => c.name === 'label_cetak')) {
    db.exec("ALTER TABLE buku_eksemplar ADD COLUMN label_cetak INTEGER NOT NULL DEFAULT 0");
    console.log("✅ Migrasi: Kolom label_cetak ditambahkan ke buku_eksemplar");
  }
} catch (err) {
  console.error("❌ Gagal migrasi label_cetak:", err.message);
}

// ================================================================
// SEED DATA DEFAULT
// ================================================================
const pengaturanDefault = [
  ['denda_per_hari',       '500',  'Denda keterlambatan per hari (Rp)'],
  ['lama_pinjam_default',  '7',    'Lama peminjaman default (hari)'],
  ['max_buku_per_pinjam',  '3',    'Maksimal buku per transaksi'],
  ['nama_perpustakaan',    'Perpustakaan Sekolah', 'Nama perpustakaan'],
  ['domain_expired_at',    '',     'Masa aktif domain/sistem perpustakaan (YYYY-MM-DD, kosong = belum diatur)'],
];

const insertPengaturan = db.prepare(`INSERT OR IGNORE INTO pengaturan (key, value, keterangan) VALUES (?, ?, ?)`);
pengaturanDefault.forEach(p => insertPengaturan.run(...p));

// (Seed buku & anggota biarkan saja seperti aslinya agar tidak kepanjangan, 
// karena kita hanya butuh perubahan pada skema & migrasi)
const countBuku = db.prepare('SELECT COUNT(*) as n FROM buku').get().n;
if (countBuku === 0) {
  const seedBuku = db.prepare(`
    INSERT INTO buku (kode_buku, judul, penulis, penerbit, tahun_terbit, kategori, stok_total, stok_tersedia, lokasi_rak)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const contohBuku = [
    ['BK-001', 'Laskar Pelangi', 'Andrea Hirata', 'Bentang Pustaka', 2005, 'Novel', 5, 5, 'A-01'],
    ['BK-002', 'Bumi Manusia', 'Pramoedya Ananta Toer', 'Hasta Mitra', 1980, 'Novel', 3, 3, 'A-02'],
  ];
  const insertMany = db.transaction((rows) => {
    for (const row of rows) seedBuku.run(...row);
  });
  insertMany(contohBuku);
}

const countAnggota = db.prepare('SELECT COUNT(*) as n FROM anggota').get().n;
if (countAnggota === 0) {
  const insertAnggota = db.prepare(`
    INSERT INTO anggota (nis, nama, jenis, kelas, jenis_kelamin, no_hp)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const contohAnggota = [
    ['2024001', 'Ahmad Fauzi',        'siswa', 'X-IPA-1', 'L', '081234567001'],
    ['2024002', 'Siti Nurhaliza',     'siswa', 'X-IPA-1', 'P', '081234567002'],
    ['G001',    'Pak Bambang, S.Pd',  'guru',  null,      'L', '081234567010'],
  ];
  const insertMany = db.transaction((rows) => {
    for (const row of rows) insertAnggota.run(...row);
  });
  insertMany(contohAnggota);
}

// ================================================================
// BACKFILL: Beri eksemplar fisik untuk buku lama yang belum punya.
// Idempoten: hanya buku dengan 0 eksemplar yang diproses.
// Kode memakai format gabungan <kode_buku>-<nomor urut>, mis. BK-0001-01.
// ================================================================
function formatKodeGabungan(kodeBuku, nomorUrut) {
  return `${kodeBuku}-${String(nomorUrut).padStart(2, '0')}`;
}

try {
  const bukuTanpaEksemplar = db.prepare(`
    SELECT b.id, b.kode_buku, b.stok_total, b.stok_tersedia, b.lokasi_rak
    FROM buku b
    WHERE b.stok_total > 0
      AND NOT EXISTS (SELECT 1 FROM buku_eksemplar e WHERE e.buku_id = b.id)
  `).all();

  if (bukuTanpaEksemplar.length) {
    const insertEks = db.prepare(`
      INSERT INTO buku_eksemplar (buku_id, kode_eksemplar, nomor_urut, status, lokasi_rak)
      VALUES (?, ?, ?, ?, ?)
    `);
    const backfill = db.transaction(() => {
      let totalCopies = 0;
      for (const b of bukuTanpaEksemplar) {
        const total = Math.max(0, Number(b.stok_total) || 0);
        const tersedia = Math.max(0, Math.min(total, Number(b.stok_tersedia) || 0));
        for (let i = 1; i <= total; i++) {
          insertEks.run(
            b.id,
            formatKodeGabungan(b.kode_buku, i),
            i,
            i <= tersedia ? 'tersedia' : 'dipinjam',
            b.lokasi_rak || null
          );
          totalCopies++;
        }
      }
      return totalCopies;
    });
    const created = backfill();
    console.log(`✅ Migrasi: ${created} eksemplar dibuat untuk ${bukuTanpaEksemplar.length} buku lama`);
  }
} catch (err) {
  console.error("❌ Gagal backfill eksemplar:", err.message);
}

// ================================================================
// MIGRASI KODE EKSEMPLAR: selaraskan ke format gabungan.
// Menangani data lama (mis. E0001) dan buku yang kode_bukunya diubah.
// Fase sementara mencegah bentrok UNIQUE saat kode ditukar.
// ================================================================
try {
  const rows = db.prepare(`
    SELECT e.id, e.kode_eksemplar, e.nomor_urut, b.kode_buku
    FROM buku_eksemplar e
    JOIN buku b ON b.id = e.buku_id
  `).all();

  const stale = rows.filter(r => r.kode_eksemplar !== formatKodeGabungan(r.kode_buku, r.nomor_urut));

  if (stale.length) {
    const setTmp = db.prepare('UPDATE buku_eksemplar SET kode_eksemplar = ? WHERE id = ?');
    const setFinal = db.prepare(`
      UPDATE buku_eksemplar
      SET kode_eksemplar = ?, label_cetak = 0, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    const migrate = db.transaction(() => {
      for (const r of stale) setTmp.run(`TMP-${r.id}`, r.id);
      for (const r of stale) setFinal.run(formatKodeGabungan(r.kode_buku, r.nomor_urut), r.id);
    });
    migrate();
    console.log(`✅ Migrasi: ${stale.length} kode eksemplar diselaraskan ke format <kode-buku>-<nomor>`);
  }
} catch (err) {
  console.error("❌ Gagal migrasi kode eksemplar:", err.message);
}

const crypto = require('crypto');
function hashPassword(password, salt = null) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, s, 64).toString('hex');
  return { hash, salt: s };
}

const countUsers = db.prepare('SELECT COUNT(*) as n FROM users').get().n;
if (countUsers === 0) {
  const randomPassword = crypto.randomBytes(9).toString('base64url');
  const { hash, salt } = hashPassword(randomPassword);
  db.prepare(`
    INSERT INTO users (username, password_hash, password_salt, must_change_pw)
    VALUES (?, ?, ?, 1)
  `).run('admin', hash, salt);
  // SECURITY: Write to file instead of console (M8)
  const pwPath = path.join(__dirname, 'database', 'password-admin-first-login.txt');
  fs.writeFileSync(pwPath, randomPassword, { mode: 0o600 });
  console.log(`\n📄 Password admin ditulis ke: ${pwPath}`);
  console.log(`   Buka file tersebut, catat password, lalu HAPUS file tersebut setelah login pertama.\n`);
}

module.exports = Object.assign(db, { hashPassword });
module.exports = db;