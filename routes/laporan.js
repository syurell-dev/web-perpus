const express = require('express');
const router = express.Router();
const db = require('../db');
const { escapeCSV } = require('../utils/csv');

// ================================================================
// DASHBOARD
// ================================================================
router.get('/dashboard', (req, res) => {
  try {
    const today = todayStr();

    // Kartu statistik
    const buku = db.prepare(`
      SELECT COUNT(*) as judul, COALESCE(SUM(stok_total),0) as total_stok,
             COALESCE(SUM(stok_tersedia),0) as stok_tersedia
      FROM buku
    `).get();

    const anggota = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN jenis='siswa' THEN 1 ELSE 0 END) as siswa,
        SUM(CASE WHEN jenis='guru'  THEN 1 ELSE 0 END) as guru
      FROM anggota WHERE status='aktif'
    `).get();

    const pinjam = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status='dipinjam' THEN 1 ELSE 0 END) as aktif,
        SUM(CASE WHEN status='dikembalikan' THEN 1 ELSE 0 END) as selesai
      FROM peminjaman
    `).get();

    const terlambat = db.prepare(`
      SELECT COUNT(*) as n FROM peminjaman
      WHERE status IN ('dipinjam','sebagian') AND tanggal_jatuh < ?
    `).get(today).n;

    // Buku populer (top 5)
    const populer = db.prepare(`
      SELECT b.id, b.kode_buku, b.judul, b.penulis,
             COALESCE(SUM(pd.jumlah), 0) as total_dipinjam
      FROM buku b
      LEFT JOIN peminjaman_detail pd ON pd.buku_id = b.id
      GROUP BY b.id
      ORDER BY total_dipinjam DESC, b.judul ASC
      LIMIT 5
    `).all();

    // Peminjaman terbaru (5)
    const terbaru = db.prepare(`
      SELECT p.id, p.kode_pinjam, p.tanggal_pinjam, p.tanggal_jatuh, p.status,
             a.nama AS anggota_nama, a.nis AS anggota_nis, a.kelas AS anggota_kelas,
             (SELECT COUNT(*) FROM peminjaman_detail WHERE peminjaman_id = p.id) as jumlah_buku
      FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      ORDER BY p.id DESC
      LIMIT 5
    `).all();

    // Peminjaman 7 hari terakhir
    const chart7 = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const ymd = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0');
      const n = db.prepare(`
        SELECT COUNT(*) as n FROM peminjaman WHERE tanggal_pinjam = ?
      `).get(ymd).n;
      chart7.push({ tanggal: ymd, jumlah: n });
    }

    // Buku stok menipis
    const stokMenipis = db.prepare(`
      SELECT id, kode_buku, judul, stok_tersedia, stok_total
      FROM buku
      WHERE stok_tersedia <= 2
      ORDER BY stok_tersedia ASC, judul ASC
      LIMIT 5
    `).all();

    res.json({
      status: 'ok',
      data: {
        buku, anggota, pinjam, terlambat,
        populer, terbaru, chart_7hari: chart7, stok_menipis: stokMenipis
      }
    });
  } catch (err) {
    console.error('GET /laporan/dashboard error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// ================================================================
// 1. LAPORAN PEMINJAMAN
// ================================================================
router.get('/peminjaman', (req, res) => {
  try {
    const dari   = req.query.dari   || todayStr();
    const sampai = req.query.sampai || todayStr();
    const status = (req.query.status || '').trim();

    const where = ['p.tanggal_pinjam BETWEEN @dari AND @sampai'];
    const params = { dari, sampai };

    if (status && ['dipinjam','sebagian','dikembalikan'].includes(status)) {
      where.push('p.status = @status');
      params.status = status;
    }

    const whereSQL = 'WHERE ' + where.join(' AND ');

    const rows = db.prepare(`
      SELECT
        p.id, p.kode_pinjam, p.tanggal_pinjam, p.tanggal_jatuh, p.tanggal_kembali,
        p.status,
        a.nis AS anggota_nis, a.nama AS anggota_nama, a.kelas AS anggota_kelas, a.jenis AS anggota_jenis,
        (SELECT COUNT(*) FROM peminjaman_detail WHERE peminjaman_id = p.id) as jumlah_buku,
        (SELECT GROUP_CONCAT(b.judul, ', ') FROM peminjaman_detail pd
           JOIN buku b ON b.id = pd.buku_id WHERE pd.peminjaman_id = p.id) as judul_buku
      FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      ${whereSQL}
      ORDER BY p.tanggal_pinjam DESC, p.id DESC
    `).all(params);

    const rekap = {
      total_transaksi: rows.length,
      total_buku: rows.reduce((s, r) => s + (r.jumlah_buku || 0), 0),
      dipinjam: rows.filter(r => r.status === 'dipinjam' || r.status === 'sebagian').length,
      dikembalikan: rows.filter(r => r.status === 'dikembalikan').length,
      terlambat: rows.filter(r => {
        const today = todayStr();
        return (r.status === 'dipinjam' || r.status === 'sebagian') && r.tanggal_jatuh < today;
      }).length
    };

    res.json({ status: 'ok', data: rows, rekap, periode: { dari, sampai } });
  } catch (err) {
    console.error('GET /laporan/peminjaman error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

router.get('/export-peminjaman', (req, res) => {
  try {
    const dari   = req.query.dari   || todayStr();
    const sampai = req.query.sampai || todayStr();

    const rows = db.prepare(`
      SELECT
        p.kode_pinjam, p.tanggal_pinjam, p.tanggal_jatuh, p.tanggal_kembali,
        p.status, a.nis AS anggota_nis, a.nama AS anggota_nama, a.kelas AS anggota_kelas,
        (SELECT COUNT(*) FROM peminjaman_detail WHERE peminjaman_id = p.id) as jumlah_buku,
        (SELECT GROUP_CONCAT(b.judul, ' | ') FROM peminjaman_detail pd
           JOIN buku b ON b.id = pd.buku_id WHERE pd.peminjaman_id = p.id) as judul_buku
      FROM peminjaman p
      LEFT JOIN anggota a ON a.id = p.anggota_id
      WHERE p.tanggal_pinjam BETWEEN ? AND ?
      ORDER BY p.tanggal_pinjam DESC, p.id DESC
    `).all(dari, sampai);

    const header = 'kode_pinjam,tanggal_pinjam,tanggal_jatuh,tanggal_kembali,status,nis,nama,kelas,jumlah_buku,judul_buku';
    const lines = [header];

    rows.forEach(r => {
      lines.push([
        r.kode_pinjam, r.tanggal_pinjam, r.tanggal_jatuh, r.tanggal_kembali || '',
        r.status, r.anggota_nis, r.anggota_nama, r.anggota_kelas || '',
        r.jumlah_buku, r.judul_buku || '', 
      ].map(escapeCSV).join(','));
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="laporan_peminjaman_${dari}_${sampai}.csv"`);
    res.send('\uFEFF' + lines.join('\n'));
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Gagal export data' });
  }
});

// ================================================================
// 2. STATISTIK BUKU
// ================================================================
router.get('/buku', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT
        b.id, b.kode_buku, b.judul, b.penulis, b.kategori,
        b.stok_total, b.stok_tersedia,
        COALESCE(SUM(pd.jumlah), 0) as total_dipinjam,
        COALESCE(SUM(CASE WHEN pd.status='dipinjam' THEN pd.jumlah ELSE 0 END), 0) as sedang_dipinjam
      FROM buku b
      LEFT JOIN peminjaman_detail pd ON pd.buku_id = b.id
      GROUP BY b.id
      ORDER BY total_dipinjam DESC, b.judul ASC
    `).all();

    res.json({ status: 'ok', data: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// 3. BUKU TAMU (KUNJUNGAN)
// ================================================================
router.get('/kunjungan', (req, res) => {
  try {
    const dari   = req.query.dari   || todayStr();
    const sampai = req.query.sampai || todayStr();
    const tujuan = req.query.tujuan || '';

    let query = `
      SELECT k.id, k.tanggal, k.jam_masuk, k.tujuan,
             a.nis, a.nama, a.kelas, a.jenis
      FROM kunjungan k
      JOIN anggota a ON a.id = k.anggota_id
      WHERE k.tanggal BETWEEN ? AND ?
    `;
    const params = [dari, sampai];

    if (tujuan) {
      query += ` AND k.tujuan = ?`;
      params.push(tujuan);
    }

    query += ` ORDER BY k.jam_masuk DESC`;

    const rows = db.prepare(query).all(...params);

    const total = rows.length;
    const totalBaca = rows.filter(r => r.tujuan && r.tujuan.toLowerCase() === 'baca').length;
    const totalPinjam = rows.filter(r => r.tujuan && r.tujuan.toLowerCase() === 'pinjam').length;
    const totalNonton = rows.filter(r => r.tujuan && r.tujuan.toLowerCase() === 'nonton').length;

    res.json({
      status: 'ok',
      data: rows,
      rekap: { total, totalBaca, totalPinjam, totalNonton }
    });
    
  } catch (err) {
    console.error('GET /laporan/kunjungan error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

router.get('/export-kunjungan', (req, res) => {
  try {
    const dari   = req.query.dari   || todayStr();
    const sampai = req.query.sampai || todayStr();
    const tujuan = req.query.tujuan || '';

    let query = `
      SELECT k.tanggal, k.jam_masuk, a.nis, a.nama, a.kelas, a.jenis, k.tujuan
      FROM kunjungan k
      JOIN anggota a ON a.id = k.anggota_id
      WHERE k.tanggal BETWEEN ? AND ?
    `;
    const params = [dari, sampai];

    if (tujuan) {
      query += ` AND k.tujuan = ?`;
      params.push(tujuan);
    }
    query += ` ORDER BY k.jam_masuk DESC`;

    const rows = db.prepare(query).all(...params);

    const header = 'tanggal,jam_masuk,nis,nama,kelas,jenis,tujuan';
    const lines = [header];

    rows.forEach(r => {
      lines.push([
        r.tanggal, r.jam_masuk, r.nis, r.nama, r.kelas || '', r.jenis, r.tujuan
      ].map(escapeCSV).join(','));
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="buku_tamu_${dari}_${sampai}.csv"`);
    res.send('\uFEFF' + lines.join('\n'));
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Gagal export data' });
  }
});

// ================================================================
// 4. LAPORAN BUKU PAKET (IJAZAH)
// ================================================================
router.get('/paket', (req, res) => {
  try {
    // Mengambil data siswa yang setidaknya pernah meminjam buku kategori 'Paket'
        const rows = db.prepare(`
      SELECT 
        a.id AS anggota_id, a.nis, a.nama, a.kelas,
        SUM(pd.jumlah) AS total_pinjam,
        SUM(CASE WHEN pd.status = 'dikembalikan' THEN pd.jumlah ELSE 0 END) AS total_kembali,
        GROUP_CONCAT(CASE WHEN pd.status = 'dipinjam' THEN b.judul || ' (' || pd.jumlah || ' bku)' END, ', ') AS buku_belum_kembali
      FROM peminjaman_detail pd
      JOIN peminjaman p ON p.id = pd.peminjaman_id
      JOIN anggota a ON a.id = p.anggota_id
      JOIN buku b ON b.id = pd.buku_id
      WHERE b.kategori = 'Paket'
      GROUP BY a.id
      ORDER BY a.kelas ASC, a.nama ASC
    `).all();

    const data = rows.map(r => {
      const lengkap = (r.total_kembali >= r.total_pinjam) && r.total_pinjam > 0;
      return {
        ...r,
        status_lengkap: lengkap
      };
    });

    res.json({ status: 'ok', data });
  } catch (err) {
    console.error('GET /laporan/paket error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// 5. LAPORAN EKSEMPLAR (PER SALINAN FISIK)
// ================================================================
router.get('/eksemplar', (req, res) => {
  try {
    const where = [];
    const params = [];

    const status = (req.query.status || '').trim();
    if (['tersedia', 'dipinjam', 'hilang', 'rusak'].includes(status)) {
      where.push('e.status = ?');
      params.push(status);
    }

    const search = (req.query.search || '').trim();
    if (search) {
      where.push('(b.judul LIKE ? OR b.kode_buku LIKE ? OR e.kode_eksemplar LIKE ?)');
      const q = `%${search}%`;
      params.push(q, q, q);
    }

    const whereSQL = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const rows = db.prepare(`
      SELECT
        e.id, e.kode_eksemplar, e.nomor_urut, e.status AS status_eksemplar,
        e.lokasi_rak, e.label_cetak,
        b.id AS buku_id, b.kode_buku, b.judul, b.penulis, b.kategori,
        (SELECT COUNT(*) FROM peminjaman_detail pd WHERE pd.eksemplar_id = e.id) AS total_dipinjam,
        (SELECT MAX(p.tanggal_pinjam)
           FROM peminjaman_detail pd JOIN peminjaman p ON p.id = pd.peminjaman_id
          WHERE pd.eksemplar_id = e.id) AS terakhir_pinjam,
        (SELECT a.nama
           FROM peminjaman_detail pd
           JOIN peminjaman p ON p.id = pd.peminjaman_id
           JOIN anggota a ON a.id = p.anggota_id
          WHERE pd.eksemplar_id = e.id AND pd.status = 'dipinjam'
          ORDER BY p.id DESC LIMIT 1) AS peminjam_aktif,
        (SELECT a.nis
           FROM peminjaman_detail pd
           JOIN peminjaman p ON p.id = pd.peminjaman_id
           JOIN anggota a ON a.id = p.anggota_id
          WHERE pd.eksemplar_id = e.id AND pd.status = 'dipinjam'
          ORDER BY p.id DESC LIMIT 1) AS nis_aktif,
        (SELECT p.kode_pinjam
           FROM peminjaman_detail pd JOIN peminjaman p ON p.id = pd.peminjaman_id
          WHERE pd.eksemplar_id = e.id AND pd.status = 'dipinjam'
          ORDER BY p.id DESC LIMIT 1) AS kode_pinjam_aktif
      FROM buku_eksemplar e
      JOIN buku b ON b.id = e.buku_id
      ${whereSQL}
      ORDER BY b.judul ASC, e.nomor_urut ASC, e.id ASC
    `).all(params);

    // Rekap global (tidak terpengaruh filter) agar kartu ringkasan stabil.
    const rekapRows = db.prepare(`
      SELECT status, COUNT(*) AS n FROM buku_eksemplar GROUP BY status
    `).all();
    const statusCount = (s) => (rekapRows.find(r => r.status === s) || {}).n || 0;

    const rekap = {
      total: rekapRows.reduce((s, r) => s + r.n, 0),
      tersedia: statusCount('tersedia'),
      dipinjam: statusCount('dipinjam'),
      hilang: statusCount('hilang'),
      rusak: statusCount('rusak')
    };

    res.json({ status: 'ok', data: rows, rekap });
  } catch (err) {
    console.error('GET /laporan/eksemplar error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

router.get('/export-eksemplar', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT e.kode_eksemplar, e.nomor_urut, e.status AS status_eksemplar,
             b.kode_buku, b.judul, b.penulis, b.kategori, e.lokasi_rak,
             (SELECT COUNT(*) FROM peminjaman_detail pd WHERE pd.eksemplar_id = e.id) AS total_dipinjam,
             (SELECT MAX(p.tanggal_pinjam)
                FROM peminjaman_detail pd JOIN peminjaman p ON p.id = pd.peminjaman_id
               WHERE pd.eksemplar_id = e.id) AS terakhir_pinjam,
             (SELECT a.nama
                FROM peminjaman_detail pd
                JOIN peminjaman p ON p.id = pd.peminjaman_id
                JOIN anggota a ON a.id = p.anggota_id
               WHERE pd.eksemplar_id = e.id AND pd.status = 'dipinjam'
               ORDER BY p.id DESC LIMIT 1) AS peminjam_aktif
      FROM buku_eksemplar e
      JOIN buku b ON b.id = e.buku_id
      ORDER BY b.judul ASC, e.nomor_urut ASC, e.id ASC
    `).all();

    const header = 'kode_eksemplar,salinan_ke,kode_buku,judul,penulis,kategori,lokasi_rak,status,total_dipinjam,terakhir_pinjam,peminjam_aktif';
    const lines = [header];

    rows.forEach(r => {
      lines.push([
        r.kode_eksemplar, r.nomor_urut, r.kode_buku, r.judul, r.penulis || '',
        r.kategori || '', r.lokasi_rak || '', r.status_eksemplar,
        r.total_dipinjam, r.terakhir_pinjam || '', r.peminjam_aktif || ''
      ].map(escapeCSV).join(','));
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="laporan_eksemplar_${todayStr()}.csv"`);
    res.send('\uFEFF' + lines.join('\n'));
  } catch (err) {
    console.error('GET /laporan/export-eksemplar error:', err);
    res.status(500).json({ status: 'error', message: 'Gagal export data' });
  }
});

router.get('/leaderboard', (req, res) => {
  try {
    const leaderboard = db.prepare(`
      SELECT a.nama, a.kelas, a.nis, COUNT(p.id) as total_buku
      FROM peminjaman p
      JOIN anggota a ON a.id = p.anggota_id
      GROUP BY a.id
      ORDER BY total_buku DESC
      LIMIT 10
    `).all();
    res.json({ status: 'ok', data: leaderboard });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Server error' });
  }
});

module.exports = router;