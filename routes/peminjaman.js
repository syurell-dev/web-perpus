// ================================================================
// routes/peminjaman.js — Peminjaman & Pengembalian + Denda
// ================================================================
const express = require('express');
const router = express.Router();
const db = require('../db');
const eks = require('../utils/eksemplar');

// ================================================================
// Helper
// ================================================================

function getSetting(key, def = null) {
  const row = db.prepare('SELECT value FROM pengaturan WHERE key = ?').get(key);
  return row ? row.value : def;
}

function generateKodePinjam(tglPinjam) {
  const d = new Date(tglPinjam + 'T00:00:00');
  const ymd = d.getFullYear().toString() +
              String(d.getMonth() + 1).padStart(2, '0') +
              String(d.getDate()).padStart(2, '0');
  const prefix = `PJ-${ymd}-`;

  const row = db.prepare(`
    SELECT kode_pinjam FROM peminjaman
    WHERE kode_pinjam LIKE ?
    ORDER BY id DESC LIMIT 1
  `).get(prefix + '%');

  let seq = 1;
  if (row) {
    seq = parseInt(row.kode_pinjam.replace(prefix, ''), 10) + 1;
  }
  return prefix + String(seq).padStart(3, '0');
}

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' +
         String(d.getMonth() + 1).padStart(2, '0') + '-' +
         String(d.getDate()).padStart(2, '0');
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' +
         String(d.getMonth() + 1).padStart(2, '0') + '-' +
         String(d.getDate()).padStart(2, '0');
}

// ================================================================
// GET /api/peminjaman — List
// ================================================================
router.get('/', (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = Math.min(5000, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;
    const search = (req.query.search || '').trim();
    const status = (req.query.status || '').trim();

    const where = [];
    const params = {};

    if (search) {
      where.push('(p.kode_pinjam LIKE @search OR a.nis LIKE @search OR a.nama LIKE @search)');
      params.search = `%${search}%`;
    }

    if (status === 'terlambat') {
      where.push(`p.status IN ('dipinjam','sebagian') AND p.tanggal_jatuh < @today`);
      params.today = todayStr();
    } else if (status) {
      where.push('p.status = @status');
      params.status = status;
    }

    const whereSQL = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const total = db.prepare(`
      SELECT COUNT(*) as n FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      ${whereSQL}
    `).get(params).n;

    const rows = db.prepare(`
      SELECT
        p.*,
        a.nis AS anggota_nis,
        a.nama AS anggota_nama,
        a.kelas AS anggota_kelas,
        a.jenis AS anggota_jenis,
        (SELECT COUNT(*) FROM peminjaman_detail WHERE peminjaman_id = p.id) AS total_buku,
        (SELECT COUNT(*) FROM peminjaman_detail WHERE peminjaman_id = p.id AND status = 'dipinjam') AS buku_belum_kembali
      FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      ${whereSQL}
      ORDER BY p.id DESC
      LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const today = todayStr();
    const enriched = rows.map(r => ({
      ...r,
      is_terlambat: (r.status === 'dipinjam' || r.status === 'sebagian') && r.tanggal_jatuh < today
    }));

    res.json({
      status: 'ok',
      data: enriched,
      pagination: { page, limit, total, total_page: Math.ceil(total / limit) }
    });
  } catch (err) {
    console.error('[GET /peminjaman error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// GET /api/peminjaman/:id — Detail
// ================================================================
router.get('/:id', (req, res) => {
  try {
    const p = db.prepare(`
      SELECT p.*, a.nis AS anggota_nis, a.nama AS anggota_nama,
             a.kelas AS anggota_kelas, a.jenis AS anggota_jenis
      FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      WHERE p.id = ?
    `).get(req.params.id);

    if (!p) return res.status(404).json({ status: 'error', message: 'Peminjaman tidak ditemukan' });

    const detail = db.prepare(`
      SELECT pd.*, b.kode_buku, b.judul, b.penulis, b.kategori,
             e.kode_eksemplar, e.nomor_urut
      FROM peminjaman_detail pd
      LEFT JOIN buku b ON b.id = pd.buku_id
      LEFT JOIN buku_eksemplar e ON e.id = pd.eksemplar_id
      WHERE pd.peminjaman_id = ?
      ORDER BY pd.id ASC
    `).all(req.params.id);

    const today = todayStr();
    p.is_terlambat = (p.status === 'dipinjam' || p.status === 'sebagian') && p.tanggal_jatuh < today;

    if (p.is_terlambat) {
      p.hari_terlambat = Math.floor(
        (new Date(today + 'T00:00:00') - new Date(p.tanggal_jatuh + 'T00:00:00')) / (1000 * 60 * 60 * 24)
      );
    } else {
      p.hari_terlambat = 0;
    }

    res.json({ status: 'ok', data: { ...p, detail } });
  } catch (err) {
    console.error('[GET /peminjaman/:id error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/peminjaman — Buat peminjaman baru
// ================================================================
router.post('/', (req, res) => {
  try {
    const { anggota_id, tanggal_pinjam, catatan, buku_list } = req.body;

    if (!anggota_id) return res.status(400).json({ status: 'error', message: 'Anggota wajib dipilih' });
    if (!Array.isArray(buku_list) || !buku_list.length) {
      return res.status(400).json({ status: 'error', message: 'Minimal 1 buku harus dipilih' });
    }

    const anggota = db.prepare('SELECT * FROM anggota WHERE id = ?').get(anggota_id);
    if (!anggota) return res.status(400).json({ status: 'error', message: 'Anggota tidak ditemukan' });
    if (anggota.status !== 'aktif') {
      return res.status(400).json({ status: 'error', message: 'Anggota tidak aktif, tidak bisa meminjam' });
    }
        // CEK SANKSI
    const today = todayStr();
    if (anggota.banned_until && anggota.banned_until >= today) {
      return res.status(400).json({ status: 'error', message: `Anggota sedang dalam masa sanksi hingga ${anggota.banned_until} dan tidak bisa meminjam buku.` });
    }

    const maxBuku = parseInt(getSetting('max_buku_per_pinjam', '3'), 10);

    const tglPinjam = tanggal_pinjam || todayStr();
    const lamaPinjam = parseInt(getSetting('lama_pinjam_default', '7'), 10);
    const tglJatuh = addDays(tglPinjam, lamaPinjam);

    // SECURITY/INTEGRITAS: validasi jumlah & buku dari client
    const rencana = [];
    const seen = new Set();
    const usedCopies = new Set();
    let totalBuku = 0;

    for (const item of buku_list) {
      const bukuId = Number(item.buku_id);
      const jml = Number(item.jumlah) || 1;
      const eksemplarId = item.eksemplar_id !== undefined && item.eksemplar_id !== null && item.eksemplar_id !== ''
        ? Number(item.eksemplar_id)
        : null;

      if (!Number.isInteger(bukuId) || bukuId < 1) {
        return res.status(400).json({ status: 'error', message: 'Buku tidak valid' });
      }
      if (!Number.isInteger(jml) || jml < 1) {
        return res.status(400).json({ status: 'error', message: 'Jumlah buku tidak valid' });
      }
      if (eksemplarId !== null && (!Number.isInteger(eksemplarId) || eksemplarId < 1)) {
        return res.status(400).json({ status: 'error', message: 'Eksemplar tidak valid' });
      }

      const key = eksemplarId !== null ? `E${eksemplarId}` : `B${bukuId}`;
      if (seen.has(key)) {
        return res.status(400).json({ status: 'error', message: 'Ada buku/eksemplar duplikat dalam daftar' });
      }
      seen.add(key);

      const b = db.prepare('SELECT * FROM buku WHERE id = ?').get(bukuId);
      if (!b) return res.status(400).json({ status: 'error', message: `Buku ID ${bukuId} tidak ditemukan` });
      if (b.stok_tersedia < jml) {
        return res.status(400).json({
          status: 'error',
          message: `Stok "${b.judul}" tidak cukup. Tersedia: ${b.stok_tersedia}, diminta: ${jml}`
        });
      }

      eks.ensureEksemplar(b.id);

      let copies;
      if (eksemplarId !== null) {
        const c = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ? AND buku_id = ?').get(eksemplarId, b.id);
        if (!c) return res.status(400).json({ status: 'error', message: 'Eksemplar tidak ditemukan' });
        if (c.status !== 'tersedia') {
          return res.status(400).json({ status: 'error', message: `Eksemplar ${c.kode_eksemplar} tidak tersedia` });
        }
        if (usedCopies.has(c.id)) {
          return res.status(400).json({ status: 'error', message: 'Eksemplar duplikat dalam daftar' });
        }
        copies = [c];
      } else {
        copies = db.prepare(`
          SELECT * FROM buku_eksemplar
          WHERE buku_id = ? AND status = 'tersedia'
          ORDER BY nomor_urut ASC, id ASC
        `).all(b.id).filter(c => !usedCopies.has(c.id)).slice(0, jml);

        if (copies.length < jml) {
          return res.status(400).json({ status: 'error', message: `Stok "${b.judul}" tidak cukup` });
        }
      }

      for (const c of copies) usedCopies.add(c.id);
      rencana.push({ buku: b, copies });
      totalBuku += copies.length;
    }

    if (totalBuku > maxBuku) {
      return res.status(400).json({ status: 'error', message: `Maksimal ${maxBuku} buku per transaksi` });
    }

    const kodePinjam = generateKodePinjam(tglPinjam);

    const createPeminjaman = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO peminjaman
        (kode_pinjam, anggota_id, tanggal_pinjam, tanggal_jatuh, status, catatan)
        VALUES (?, ?, ?, ?, 'dipinjam', ?)
      `).run(kodePinjam, anggota_id, tglPinjam, tglJatuh, catatan || null);

      const peminjamanId = info.lastInsertRowid;

      const insertDetail = db.prepare(`
        INSERT INTO peminjaman_detail (peminjaman_id, buku_id, jumlah, status, eksemplar_id)
        VALUES (?, ?, 1, 'dipinjam', ?)
      `);

      for (const { buku, copies } of rencana) {
        for (const copy of copies) {
          insertDetail.run(peminjamanId, buku.id, copy.id);
          eks.markDipinjam(copy.id);
        }
        eks.syncStokBuku(buku.id);
      }

      return peminjamanId;
    });

    const newId = createPeminjaman();

    const result = db.prepare('SELECT * FROM peminjaman WHERE id = ?').get(newId);
    res.status(201).json({
      status: 'ok',
      message: `Peminjaman ${result.kode_pinjam} berhasil dibuat`,
      data: result
    });
  } catch (err) {
    console.error('[POST /peminjaman error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/peminjaman/:id/kembalikan
// ================================================================
router.post('/:id/kembalikan', (req, res) => {
  try {
    const id = req.params.id;
    const peminjaman = db.prepare('SELECT * FROM peminjaman WHERE id = ?').get(id);
    if (!peminjaman) return res.status(404).json({ status: 'error', message: 'Peminjaman tidak ditemukan' });

    const tglKembali = req.body.tanggal_kembali || todayStr();

    let details = db.prepare(`
      SELECT * FROM peminjaman_detail
      WHERE peminjaman_id = ? AND status = 'dipinjam'
    `).all(id);

    if (Array.isArray(req.body.detail_ids) && req.body.detail_ids.length) {
      const ids = req.body.detail_ids.map(Number);
      details = details.filter(d => ids.includes(d.id));
    }

    if (!details.length) {
      return res.status(400).json({ status: 'error', message: 'Tidak ada buku yang bisa dikembalikan' });
    }

    const doReturn = db.transaction(() => {
      // Update status buku kembali (denda diset 0 agar tidak error)
      const updateDetail = db.prepare(`
        UPDATE peminjaman_detail
        SET status = 'dikembalikan',
            tanggal_kembali = ?,
            denda = 0
        WHERE id = ?
      `);

      let isTerlambat = false;
      const bukuTersentuh = new Set();

      for (const d of details) {
        updateDetail.run(tglKembali, d.id);

        // Kembalikan salinan fisik ke status tersedia.
        if (d.eksemplar_id) eks.markTersedia(d.eksemplar_id);
        else eks.releaseLegacyCopies(d.buku_id, d.jumlah);
        bukuTersentuh.add(d.buku_id);

        // Cek keterlambatan (jika tgl kembali > tgl jatuh tempo)
        if (tglKembali > peminjaman.tanggal_jatuh) isTerlambat = true;
      }

      for (const bid of bukuTersentuh) eks.syncStokBuku(bid);

      // BERIKAN SANKSI JIKA TERLAMBAT
      let bannedUntil = null;
      if (isTerlambat) {
        bannedUntil = addDays(tglKembali, 7);
        db.prepare('UPDATE anggota SET banned_until = ? WHERE id = ?').run(bannedUntil, peminjaman.anggota_id);
      }

      // Hitung sisa buku yang belum dikembalikan
      const sisa = db.prepare(`
        SELECT COUNT(*) as n FROM peminjaman_detail
        WHERE peminjaman_id = ? AND status = 'dipinjam'
      `).get(id).n;

      let statusBaru, tglKembaliHeader;
      if (sisa === 0) {
        statusBaru = 'dikembalikan';
        tglKembaliHeader = tglKembali;
      } else {
        statusBaru = 'sebagian';
        tglKembaliHeader = null;
      }

      // Update header peminjaman (TANPA DENDA)
      db.prepare(`
        UPDATE peminjaman
        SET status = ?, tanggal_kembali = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(statusBaru, tglKembaliHeader, id);

      return { sisa, bannedUntil };
    });

    const hasil = doReturn();

    let message = `Berhasil mengembalikan ${details.length} buku.`;
    if (hasil.bannedUntil) {
      message += ` (Sanksi aktif sampai ${hasil.bannedUntil})`;
    }

    res.json({
      status: 'ok',
      message: message,
      data: {
        buku_dikembalikan: details.length,
        sisa_belum_kembali: hasil.sisa,
        banned_until: hasil.bannedUntil
      }
    });
  } catch (err) {
    console.error('[POST /peminjaman/:id/kembalikan error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// DELETE /api/peminjaman/:id
// ================================================================
router.delete('/:id', (req, res) => {
  try {
    const id = req.params.id;
    const p = db.prepare('SELECT * FROM peminjaman WHERE id = ?').get(id);
    if (!p) return res.status(404).json({ status: 'error', message: 'Peminjaman tidak ditemukan' });

    const sudahKembali = db.prepare(`
      SELECT COUNT(*) as n FROM peminjaman_detail
      WHERE peminjaman_id = ? AND status = 'dikembalikan'
    `).get(id).n;

    if (sudahKembali > 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Tidak bisa dihapus, sudah ada buku yang dikembalikan.'
      });
    }

    const doDelete = db.transaction(() => {
      const details = db.prepare(`
        SELECT * FROM peminjaman_detail WHERE peminjaman_id = ? AND status = 'dipinjam'
      `).all(id);

      const bukuTersentuh = new Set();
      for (const d of details) {
        if (d.eksemplar_id) eks.markTersedia(d.eksemplar_id);
        else eks.releaseLegacyCopies(d.buku_id, d.jumlah);
        bukuTersentuh.add(d.buku_id);
      }
      for (const bid of bukuTersentuh) eks.syncStokBuku(bid);

      db.prepare('DELETE FROM peminjaman_detail WHERE peminjaman_id = ?').run(id);
      db.prepare('DELETE FROM peminjaman WHERE id = ?').run(id);
    });

    doDelete();

    res.json({ status: 'ok', message: 'Peminjaman berhasil dihapus & stok dikembalikan' });
  } catch (err) {
    console.error('[DELETE /peminjaman error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;