// ================================================================
// utils/eksemplar.js — Logika salinan fisik buku (eksemplar)
// ================================================================
// Eksemplar = satu buku fisik. Kode gabungan kode buku + nomor salinan
// membuat satu barcode mewakili buku sekaligus salinan fisiknya.
// ================================================================

const db = require('../db');

const STATUS_VALID = ['tersedia', 'dipinjam', 'hilang', 'rusak'];

// Kode gabungan: <kode_buku>-<nomor_urut 2 digit>, mis. BK-0001-01.
// Satu barcode mewakili buku sekaligus salinan fisiknya.
function formatKode(kodeBuku, nomorUrut) {
  return `${kodeBuku}-${String(nomorUrut).padStart(2, '0')}`;
}

function generateKodeEksemplar(kodeBuku, nomorUrut) {
  return formatKode(kodeBuku, nomorUrut);
}

// Ganti kode semua salinan saat kode buku berubah.
// label_cetak direset karena barcode lama sudah tidak berlaku.
function updateKodeBuku(bukuId, kodeBukuBaru) {
  const copies = db.prepare(
    'SELECT id, nomor_urut FROM buku_eksemplar WHERE buku_id = ?'
  ).all(bukuId);

  const upd = db.prepare(
    'UPDATE buku_eksemplar SET kode_eksemplar = ?, label_cetak = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  );

  for (const c of copies) {
    upd.run(formatKode(kodeBukuBaru, c.nomor_urut), c.id);
  }
  return copies.length;
}

// Sinkronkan counter stok buku dengan tabel eksemplar.
function syncStokBuku(bukuId) {
  const agg = db.prepare(`
    SELECT COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status = 'tersedia' THEN 1 ELSE 0 END), 0) AS tersedia
    FROM buku_eksemplar
    WHERE buku_id = ?
  `).get(bukuId);

  db.prepare(`
    UPDATE buku
    SET stok_total = ?, stok_tersedia = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(agg.total, agg.tersedia, bukuId);

  return agg;
}

// Buat baris eksemplar baru. `seq` & `nomor` dihitung sekali agar
// pembuatan banyak salinan tetap cepat.
function createRows(bukuId, jumlah, status = 'tersedia', lokasiRak = null) {
  if (jumlah <= 0) return [];

  const buku = db.prepare('SELECT kode_buku, lokasi_rak FROM buku WHERE id = ?').get(bukuId);
  if (!buku) return [];

  const startNomor = (db.prepare(`
    SELECT COALESCE(MAX(nomor_urut), 0) AS n FROM buku_eksemplar WHERE buku_id = ?
  `).get(bukuId).n) + 1;

  const insert = db.prepare(`
    INSERT INTO buku_eksemplar (buku_id, kode_eksemplar, nomor_urut, status, lokasi_rak)
    VALUES (?, ?, ?, ?, ?)
  `);

  const ids = [];
  for (let i = 0; i < jumlah; i++) {
    const nomor = startNomor + i;
    const info = insert.run(
      bukuId,
      formatKode(buku.kode_buku, nomor),
      nomor,
      status,
      lokasiRak || buku.lokasi_rak || null
    );
    ids.push(info.lastInsertRowid);
  }
  return ids;
}

// Pastikan setiap stok buku lama punya baris eksemplar.
// Salinan yang sedang dipinjam (stok_total - stok_tersedia) ditandai
// 'dipinjam' agar jumlahnya konsisten dengan counter lama.
function ensureEksemplar(bukuId) {
  const buku = db.prepare('SELECT * FROM buku WHERE id = ?').get(bukuId);
  if (!buku) return false;

  const count = db.prepare('SELECT COUNT(*) AS n FROM buku_eksemplar WHERE buku_id = ?').get(bukuId).n;
  if (count > 0) return false;

  const total = Math.max(0, Number(buku.stok_total) || 0);
  if (total === 0) return false;

  const tersedia = Math.max(0, Math.min(total, Number(buku.stok_tersedia) || 0));
  if (tersedia > 0) createRows(bukuId, tersedia, 'tersedia', buku.lokasi_rak);
  if (total - tersedia > 0) createRows(bukuId, total - tersedia, 'dipinjam', buku.lokasi_rak);
  return true;
}

// Ubah jumlah total eksemplar agar sama dengan target.
// Pengurangan hanya boleh mengambil salinan berstatus 'tersedia'.
function setJumlahEksemplar(bukuId, targetTotal) {
  ensureEksemplar(bukuId);

  const total = db.prepare('SELECT COUNT(*) AS n FROM buku_eksemplar WHERE buku_id = ?').get(bukuId).n;
  let target = Math.max(0, Number(targetTotal) || 0);

  if (target > total) {
    const buku = db.prepare('SELECT lokasi_rak FROM buku WHERE id = ?').get(bukuId);
    createRows(bukuId, target - total, 'tersedia', buku ? buku.lokasi_rak : null);
  } else if (target < total) {
    const harusHapus = total - target;
    const tersedia = db.prepare(`
      SELECT COUNT(*) AS n FROM buku_eksemplar WHERE buku_id = ? AND status = 'tersedia'
    `).get(bukuId).n;

    if (tersedia < harusHapus) {
      const err = new Error(
        `Tidak bisa mengurangi stok menjadi ${target}. Masih ada ${total - tersedia} eksemplar yang dipinjam/hilang/rusak.`
      );
      err.code = 'STOK_TERPAKAI';
      throw err;
    }

    const rows = db.prepare(`
      SELECT id FROM buku_eksemplar
      WHERE buku_id = ? AND status = 'tersedia'
      ORDER BY nomor_urut DESC, id DESC
      LIMIT ?
    `).all(bukuId, harusHapus);

    const del = db.prepare('DELETE FROM buku_eksemplar WHERE id = ?');
    for (const r of rows) del.run(r.id);
  }

  return syncStokBuku(bukuId);
}

function getAvailable(bukuId, limit = 50) {
  ensureEksemplar(bukuId);
  return db.prepare(`
    SELECT * FROM buku_eksemplar
    WHERE buku_id = ? AND status = 'tersedia'
    ORDER BY nomor_urut ASC, id ASC
    LIMIT ?
  `).all(bukuId, limit);
}

function getEksemplar(id) {
  return db.prepare('SELECT * FROM buku_eksemplar WHERE id = ?').get(id);
}

function markDipinjam(eksemplarId) {
  db.prepare(`
    UPDATE buku_eksemplar SET status = 'dipinjam', updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(eksemplarId);
}

function markTersedia(eksemplarId) {
  db.prepare(`
    UPDATE buku_eksemplar SET status = 'tersedia', updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(eksemplarId);
}

// Untuk peminjaman lama (sebelum ada eksemplar) yang dikembalikan:
// bebaskan salinan 'dipinjam' yang tidak terhubung ke detail aktif.
function releaseLegacyCopies(bukuId, jumlah) {
  const rows = db.prepare(`
    SELECT e.id FROM buku_eksemplar e
    WHERE e.buku_id = ? AND e.status = 'dipinjam'
      AND NOT EXISTS (
        SELECT 1 FROM peminjaman_detail pd
        WHERE pd.eksemplar_id = e.id AND pd.status = 'dipinjam'
      )
    ORDER BY e.nomor_urut ASC, e.id ASC
    LIMIT ?
  `).all(bukuId, jumlah);

  const upd = db.prepare(`
    UPDATE buku_eksemplar SET status = 'tersedia', updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `);
  for (const r of rows) upd.run(r.id);
  return rows.length;
}

function listByBuku(bukuId) {
  ensureEksemplar(bukuId);
  return db.prepare(`
    SELECT * FROM buku_eksemplar WHERE buku_id = ?
    ORDER BY nomor_urut ASC, id ASC
  `).all(bukuId);
}

module.exports = {
  STATUS_VALID,
  generateKodeEksemplar,
  formatKode,
  updateKodeBuku,
  ensureEksemplar,
  syncStokBuku,
  createRows,
  setJumlahEksemplar,
  getAvailable,
  getEksemplar,
  markDipinjam,
  markTersedia,
  releaseLegacyCopies,
  listByBuku
};
