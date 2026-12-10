// ================================================================
// routes/eksemplar.js — Daftar & label salinan fisik buku
// ================================================================
const express = require('express');
const router = express.Router();
const db = require('../db');

// GET /api/eksemplar?buku_id=&status=&search=&belum_cetak=1
router.get('/', (req, res) => {
  try {
    const where = [];
    const params = [];

    const bukuId = Number(req.query.buku_id);
    if (Number.isInteger(bukuId) && bukuId > 0) {
      where.push('e.buku_id = ?');
      params.push(bukuId);
    }

    const status = (req.query.status || '').trim();
    if (status) {
      where.push('e.status = ?');
      params.push(status);
    }

    const search = (req.query.search || '').trim();
    if (search) {
      where.push('(b.judul LIKE ? OR b.kode_buku LIKE ? OR e.kode_eksemplar LIKE ?)');
      const q = `%${search}%`;
      params.push(q, q, q);
    }

    if (String(req.query.belum_cetak) === '1') {
      where.push('e.label_cetak = 0');
    }

    const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 5000));
    const whereSQL = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const rows = db.prepare(`
      SELECT e.*, b.judul, b.penulis, b.penerbit, b.isbn, b.kategori,
             b.kode_buku, b.lokasi_rak AS lokasi_buku
      FROM buku_eksemplar e
      JOIN buku b ON b.id = e.buku_id
      ${whereSQL}
      ORDER BY b.judul ASC, e.nomor_urut ASC, e.id ASC
      LIMIT ?
    `).all(...params, limit);

    // Ringkasan status untuk halaman label.
    const rekap = db.prepare(`
      SELECT status, COUNT(*) AS n FROM buku_eksemplar GROUP BY status
    `).all();

    res.json({ status: 'ok', data: rows, rekap });
  } catch (err) {
    console.error('[GET /eksemplar error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// POST /api/eksemplar/tandai-cetak — { ids: [1,2,3] }
router.post('/tandai-cetak', (req, res) => {
  try {
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number) : [];
    const valid = ids.filter(n => Number.isInteger(n) && n > 0);
    if (!valid.length) {
      return res.status(400).json({ status: 'error', message: 'Tidak ada eksemplar yang ditandai' });
    }

    const upd = db.prepare('UPDATE buku_eksemplar SET label_cetak = 1 WHERE id = ?');
    const run = db.transaction(() => {
      let n = 0;
      for (const id of valid) n += upd.run(id).changes;
      return n;
    });
    const updated = run();

    res.json({ status: 'ok', message: `${updated} label ditandai sudah dicetak`, updated });
  } catch (err) {
    console.error('[POST /eksemplar/tandai-cetak error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;
