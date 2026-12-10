// ================================================================
// routes/buku.js — CRUD Buku
// ================================================================
const express = require('express');
const router = express.Router();
const db = require('../db');
const eks = require('../utils/eksemplar');

// ================================================================
// Helper
// ================================================================

// Generate kode buku otomatis: BK-0001, BK-0002, ...
function generateKodeBuku() {
  const row = db.prepare(`
    SELECT kode_buku FROM buku
    WHERE kode_buku LIKE 'BK-%'
    ORDER BY id DESC LIMIT 1
  `).get();

  if (!row) return 'BK-0001';

  const num = parseInt(row.kode_buku.replace('BK-', ''), 10) + 1;
  return 'BK-' + String(num).padStart(4, '0');
}

// Validasi input buku
function validateBuku(body, isUpdate = false) {
  const errors = [];
  if (!body.judul || String(body.judul).trim() === '') {
    errors.push('Judul wajib diisi');
  }
  if (body.stok_total !== undefined && body.stok_total !== null) {
    const n = Number(body.stok_total);
    if (isNaN(n) || n < 0) errors.push('Stok total harus angka >= 0');
  }
  return errors;
}

// ================================================================
// GET /api/buku — List dengan pagination + search + filter
// Query: ?page=1&limit=10&search=laskar&kategori=Novel&sort=judul&order=asc
// ================================================================
router.get('/', (req, res) => {
  try {
    const page     = Math.max(1, parseInt(req.query.page) || 1);
    const limit    = Math.min(100, Math.max(1, parseInt(req.query.limit) || 10));
    const offset   = (page - 1) * limit;
    const search   = (req.query.search || '').trim();
    const kategori = (req.query.kategori || '').trim();
    const sort     = req.query.sort || 'id';
    const order    = (req.query.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    // Whitelist kolom sort (biar aman dari SQL injection)
    const allowedSort = ['id', 'judul', 'penulis', 'kategori', 'stok_total', 'stok_tersedia', 'created_at'];
    const sortCol = allowedSort.includes(sort) ? sort : 'id';

    // Bangun WHERE
    const where = [];
    const params = {};

    if (search) {
      where.push('(judul LIKE @search OR penulis LIKE @search OR isbn LIKE @search OR kode_buku LIKE @search)');
      params.search = `%${search}%`;
    }
    if (kategori) {
      where.push('kategori = @kategori');
      params.kategori = kategori;
    }

    const whereSQL = where.length ? 'WHERE ' + where.join(' AND ') : '';

    // Count total
    const total = db.prepare(`SELECT COUNT(*) as n FROM buku ${whereSQL}`).get(params).n;

    // Ambil data
    const rows = db.prepare(`
      SELECT * FROM buku
      ${whereSQL}
      ORDER BY ${sortCol} ${order}
      LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    // Ambil daftar kategori unik (untuk dropdown filter)
    const kategoriList = db.prepare(`
      SELECT DISTINCT kategori FROM buku
      WHERE kategori IS NOT NULL AND kategori != ''
      ORDER BY kategori ASC
    `).all().map(r => r.kategori);

    res.json({
      status: 'ok',
      data: rows,
      pagination: {
        page,
        limit,
        total,
        total_page: Math.ceil(total / limit)
      },
      kategori_list: kategoriList
    });
  } catch (err) {
    console.error('[GET /buku error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// GET /api/buku/:id — Detail
// ================================================================
router.get('/:id', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM buku WHERE id = ?').get(req.params.id);
    if (!row) {
      return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });
    }
    res.json({ status: 'ok', data: row });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/buku — Tambah buku
// ================================================================
router.post('/', (req, res) => {
  try {
    const errors = validateBuku(req.body);
    if (errors.length) {
      return res.status(400).json({ status: 'error', message: errors.join(', ') });
    }

    const {
      kode_buku, judul, penulis, penerbit, tahun_terbit,
      isbn, kategori, stok_total, lokasi_rak, cover_url
    } = req.body;

    const kodeBuku = kode_buku && kode_buku.trim() ? kode_buku.trim() : generateKodeBuku();
    const stok = Number(stok_total) || 0;

    // Cek duplikat kode_buku
    const existing = db.prepare('SELECT id FROM buku WHERE kode_buku = ?').get(kodeBuku);
    if (existing) {
      return res.status(400).json({ status: 'error', message: `Kode buku "${kodeBuku}" sudah dipakai` });
    }

    const info = db.prepare(`
      INSERT INTO buku
      (kode_buku, judul, penulis, penerbit, tahun_terbit, isbn, kategori, stok_total, stok_tersedia, lokasi_rak, cover_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      kodeBuku,
      judul.trim(),
      penulis || null,
      penerbit || null,
      tahun_terbit ? Number(tahun_terbit) : null,
      isbn || null,
      kategori || null,
      stok,
      stok, // stok_tersedia = stok_total saat baru
      lokasi_rak || null,
      cover_url || null
    );

    // Buat salinan fisik (eksemplar) sebanyak stok awal.
    // Setiap salinan mendapat kode unik yang bisa dicetak sebagai barcode.
    eks.ensureEksemplar(info.lastInsertRowid);

    const created = db.prepare('SELECT * FROM buku WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ status: 'ok', message: 'Buku berhasil ditambahkan', data: created });
  } catch (err) {
    console.error('[POST /buku error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// PUT /api/buku/:id — Update buku
// ================================================================
router.put('/:id', (req, res) => {
  try {
    const id = req.params.id;
    const existing = db.prepare('SELECT * FROM buku WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });
    }

    const errors = validateBuku(req.body, true);
    if (errors.length) {
      return res.status(400).json({ status: 'error', message: errors.join(', ') });
    }

    const {
      kode_buku, judul, penulis, penerbit, tahun_terbit,
      isbn, kategori, stok_total, lokasi_rak, cover_url
    } = req.body;

    // Cek duplikat kode_buku (selain id ini)
    const newKode = (kode_buku || existing.kode_buku).trim();
    const dup = db.prepare('SELECT id FROM buku WHERE kode_buku = ? AND id != ?').get(newKode, id);
    if (dup) {
      return res.status(400).json({ status: 'error', message: `Kode buku "${newKode}" sudah dipakai` });
    }

    // Sesuaikan jumlah salinan fisik (eksemplar) bila stok berubah.
    if (stok_total !== undefined && stok_total !== null && stok_total !== '') {
      try {
        eks.setJumlahEksemplar(id, Number(stok_total));
      } catch (e) {
        if (e.code === 'STOK_TERPAKAI') {
          return res.status(400).json({ status: 'error', message: e.message });
        }
        throw e;
      }
    } else {
      eks.ensureEksemplar(id);
    }

    db.prepare(`
      UPDATE buku SET
        kode_buku = ?, judul = ?, penulis = ?, penerbit = ?,
        tahun_terbit = ?, isbn = ?, kategori = ?,
        lokasi_rak = ?, cover_url = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      newKode,
      (judul || existing.judul).trim(),
      penulis ?? existing.penulis,
      penerbit ?? existing.penerbit,
      tahun_terbit ? Number(tahun_terbit) : existing.tahun_terbit,
      isbn ?? existing.isbn,
      kategori ?? existing.kategori,
      lokasi_rak ?? existing.lokasi_rak,
      cover_url ?? existing.cover_url,
      id
    );

    // Selaraskan kode eksemplar bila kode buku berubah.
    // format kode = <kode_buku>-<nomor urut>, jadi semua label ikut berubah.
    if (newKode !== existing.kode_buku) {
      eks.updateKodeBuku(id, newKode);
    }

    const updated = db.prepare('SELECT * FROM buku WHERE id = ?').get(id);
    res.json({ status: 'ok', message: 'Buku berhasil diupdate', data: updated });
  } catch (err) {
    console.error('[PUT /buku error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// DELETE /api/buku/:id
// ================================================================
router.delete('/:id', (req, res) => {
  try {
    const id = req.params.id;
    const existing = db.prepare('SELECT * FROM buku WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });
    }

    // Cek apakah buku sedang dipinjam
    const dipinjam = db.prepare(`
      SELECT COUNT(*) as n FROM peminjaman_detail
      WHERE buku_id = ? AND status = 'dipinjam'
    `).get(id).n;

    if (dipinjam > 0) {
      return res.status(400).json({
        status: 'error',
        message: `Tidak bisa dihapus, ada ${dipinjam} buku sedang dipinjam`
      });
    }

    // Eksemplar ikut terhapus lewat ON DELETE CASCADE. Buku dengan riwayat
    // peminjaman tidak bisa dihapus (FK RESTRICT pada peminjaman_detail).
    db.prepare('DELETE FROM buku WHERE id = ?').run(id);
    res.json({ status: 'ok', message: 'Buku berhasil dihapus' });
  } catch (err) {
    console.error('[DELETE /buku error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// EKSEMPLAR (SALINAN FISIK) — sub-resource dari buku
// ================================================================

function ensureBuku(bukuId) {
  return db.prepare('SELECT * FROM buku WHERE id = ?').get(bukuId);
}

// GET /api/buku/:id/eksemplar
router.get('/:id/eksemplar', (req, res) => {
  try {
    if (!ensureBuku(req.params.id)) {
      return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });
    }
    const data = eks.listByBuku(req.params.id);
    res.json({ status: 'ok', data });
  } catch (err) {
    console.error('[GET /buku/:id/eksemplar error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// POST /api/buku/:id/eksemplar — tambah salinan fisik
router.post('/:id/eksemplar', (req, res) => {
  try {
    const buku = ensureBuku(req.params.id);
    if (!buku) return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });

    const jumlah = Number(req.body && req.body.jumlah);
    if (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > 1000) {
      return res.status(400).json({ status: 'error', message: 'Jumlah salinan harus 1–1000' });
    }

    eks.ensureEksemplar(buku.id);
    const current = db.prepare('SELECT COUNT(*) AS n FROM buku_eksemplar WHERE buku_id = ?').get(buku.id).n;
    eks.setJumlahEksemplar(buku.id, current + jumlah);

    const data = eks.listByBuku(buku.id);
    res.status(201).json({ status: 'ok', message: `${jumlah} eksemplar ditambahkan`, data });
  } catch (err) {
    console.error('[POST /buku/:id/eksemplar error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// PUT /api/buku/:id/eksemplar/:eid — ubah status/lokasi/catatan salinan
router.put('/:id/eksemplar/:eid', (req, res) => {
  try {
    const buku = ensureBuku(req.params.id);
    if (!buku) return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });

    const copy = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ? AND buku_id = ?')
      .get(req.params.eid, buku.id);
    if (!copy) return res.status(404).json({ status: 'error', message: 'Eksemplar tidak ditemukan' });

    const body = req.body || {};
    const status = body.status !== undefined ? String(body.status) : copy.status;
    if (!eks.STATUS_VALID.includes(status)) {
      return res.status(400).json({ status: 'error', message: 'Status eksemplar tidak valid' });
    }

    if (status !== copy.status) {
      const aktif = db.prepare(`
        SELECT COUNT(*) AS n FROM peminjaman_detail
        WHERE eksemplar_id = ? AND status = 'dipinjam'
      `).get(copy.id).n;
      if (aktif > 0) {
        return res.status(400).json({
          status: 'error',
          message: `Eksemplar ${copy.kode_eksemplar} masih dipinjam. Kembalikan dulu sebelum mengubah status.`
        });
      }
    }

    db.prepare(`
      UPDATE buku_eksemplar
      SET status = ?, lokasi_rak = ?, catatan = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      status,
      body.lokasi_rak !== undefined ? (body.lokasi_rak || null) : copy.lokasi_rak,
      body.catatan !== undefined ? (body.catatan || null) : copy.catatan,
      copy.id
    );

    eks.syncStokBuku(buku.id);
    const data = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ?').get(copy.id);
    res.json({ status: 'ok', message: 'Eksemplar berhasil diupdate', data });
  } catch (err) {
    console.error('[PUT /buku/:id/eksemplar/:eid error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// DELETE /api/buku/:id/eksemplar/:eid
router.delete('/:id/eksemplar/:eid', (req, res) => {
  try {
    const buku = ensureBuku(req.params.id);
    if (!buku) return res.status(404).json({ status: 'error', message: 'Buku tidak ditemukan' });

    const copy = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ? AND buku_id = ?')
      .get(req.params.eid, buku.id);
    if (!copy) return res.status(404).json({ status: 'error', message: 'Eksemplar tidak ditemukan' });

    if (copy.status === 'dipinjam') {
      return res.status(400).json({ status: 'error', message: 'Eksemplar sedang dipinjam, tidak bisa dihapus' });
    }

    const aktif = db.prepare(`
      SELECT COUNT(*) AS n FROM peminjaman_detail WHERE eksemplar_id = ? AND status = 'dipinjam'
    `).get(copy.id).n;
    if (aktif > 0) {
      return res.status(400).json({ status: 'error', message: 'Eksemplar masih terkait peminjaman aktif' });
    }

    // Pertahankan riwayat: detail lama kehilangan referensi kode salinan.
    db.prepare('UPDATE peminjaman_detail SET eksemplar_id = NULL WHERE eksemplar_id = ?').run(copy.id);
    db.prepare('DELETE FROM buku_eksemplar WHERE id = ?').run(copy.id);
    eks.syncStokBuku(buku.id);

    res.json({ status: 'ok', message: `Eksemplar ${copy.kode_eksemplar} dihapus` });
  } catch (err) {
    console.error('[DELETE /buku/:id/eksemplar/:eid error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;