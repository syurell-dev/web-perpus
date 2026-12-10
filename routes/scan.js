const express = require('express');
const router = express.Router();
const db = require('../db');
const eks = require('../utils/eksemplar');

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Susun data buku + daftar salinan yang tersedia (untuk auto-pilih di UI).
function bukuPayload(buku) {
  eks.ensureEksemplar(buku.id);
  const tersedia = db.prepare(`
    SELECT id, kode_eksemplar, nomor_urut FROM buku_eksemplar
    WHERE buku_id = ? AND status = 'tersedia'
    ORDER BY nomor_urut ASC, id ASC
    LIMIT 100
  `).all(buku.id);
  return { ...buku, eksemplar_tersedia: tersedia };
}

// GET /api/scan/lookup/:kode
router.get('/lookup/:kode', (req, res) => {
  try {
    const rawKode = (req.params.kode || '').trim();
    const kode = rawKode.toUpperCase();
    if (!kode) return res.status(400).json({ status: 'error', message: 'Kode kosong' });

    // 1. Barcode eksemplar (kode salinan fisik) — prioritas tertinggi.
    const copy = db.prepare(`
      SELECT e.id, e.buku_id, e.kode_eksemplar, e.nomor_urut, e.status AS status_eksemplar,
             b.kode_buku, b.judul, b.penulis, b.isbn, b.kategori, b.lokasi_rak
      FROM buku_eksemplar e
      JOIN buku b ON b.id = e.buku_id
      WHERE UPPER(e.kode_eksemplar) = ?
    `).get(kode);

    if (copy) {
      return res.json({
        status: 'ok',
        tipe: 'eksemplar',
        data: {
          id: copy.buku_id,
          buku_id: copy.buku_id,
          eksemplar_id: copy.id,
          kode_eksemplar: copy.kode_eksemplar,
          nomor_urut: copy.nomor_urut,
          status_eksemplar: copy.status_eksemplar,
          kode_buku: copy.kode_buku,
          judul: copy.judul,
          penulis: copy.penulis,
          isbn: copy.isbn,
          kategori: copy.kategori,
          lokasi_rak: copy.lokasi_rak,
          eksemplar_tersedia: copy.status_eksemplar === 'tersedia'
            ? [{ id: copy.id, kode_eksemplar: copy.kode_eksemplar, nomor_urut: copy.nomor_urut }]
            : []
        }
      });
    }

    // 2. Kode buku (judul) — auto pilih salinan tersedia di sisi UI.
    let buku = db.prepare('SELECT * FROM buku WHERE UPPER(kode_buku) = ?').get(kode);
    if (buku) return res.json({ status: 'ok', tipe: 'buku', data: bukuPayload(buku) });

    // 3. ISBN
    if (/^\d{10,13}$/.test(kode)) {
      buku = db.prepare('SELECT * FROM buku WHERE isbn = ?').get(kode);
      if (buku) return res.json({ status: 'ok', tipe: 'buku', data: bukuPayload(buku) });
    }

    let nisKandidat = kode;
    if (/^200\d{10}$/.test(kode)) {
      nisKandidat = kode.substring(3, 12).replace(/^0+/, '') || '0';
    }

    let anggota = db.prepare('SELECT * FROM anggota WHERE UPPER(nis) = ?').get(nisKandidat);
    if (!anggota) anggota = db.prepare('SELECT * FROM anggota WHERE UPPER(nis) = ?').get(kode);
    if (!anggota) anggota = db.prepare('SELECT * FROM anggota WHERE UPPER(nis) = ?').get(nisKandidat.padStart(7, '0'));
    if (anggota) return res.json({ status: 'ok', tipe: 'anggota', data: anggota });

    res.status(404).json({ status: 'error', message: 'Kode tidak dikenali: ' + rawKode });
  } catch (err) {
    console.error('Scan lookup error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// POST /api/scan/proses — Peminjaman & Perpanjangan
router.post('/proses', (req, res) => {
  try {
    const { anggota_id, buku_list, is_extend, is_paket } = req.body;
    if (!anggota_id || !Array.isArray(buku_list) || !buku_list.length) {
      return res.status(400).json({ status: 'error', message: 'Data tidak lengkap' });
    }

    // SECURITY/INTEGRITAS: normalisasi & validasi item dari client
    const bukuNormal = [];
    const seen = new Set();
    for (const item of buku_list) {
      const bukuId = Number(item && item.buku_id);
      const jml = Number(item && item.jumlah) || 1;
      const eksemplarId = item && item.eksemplar_id !== undefined && item.eksemplar_id !== null && item.eksemplar_id !== ''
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

      // Salinan fisik berbeda boleh discan walau judulnya sama.
      const key = eksemplarId !== null ? `E${eksemplarId}` : `B${bukuId}`;
      if (seen.has(key)) {
        return res.status(400).json({ status: 'error', message: 'Ada buku/eksemplar duplikat dalam daftar' });
      }
      seen.add(key);
      bukuNormal.push({ buku_id: bukuId, jumlah: jml, eksemplar_id: eksemplarId });
    }

    const anggota = db.prepare('SELECT * FROM anggota WHERE id = ?').get(anggota_id);
    if (!anggota) return res.status(400).json({ status: 'error', message: 'Anggota tidak ditemukan' });

    const today = todayStr();
    const lamaPinjam = parseInt((db.prepare('SELECT value FROM pengaturan WHERE key=?').get('lama_pinjam_default') || {}).value || '3', 10);

    if (anggota.banned_until && anggota.banned_until >= today) {
      return res.status(400).json({ status: 'error', message: `Siswa sedang dalam masa sanksi hingga ${anggota.banned_until}.` });
    }

    const items = [];
    for (const item of bukuNormal) {
      let detail;

      if (item.eksemplar_id !== null) {
        // Cari pinjaman aktif untuk salinan fisik ini.
        detail = db.prepare(`
          SELECT pd.id AS detail_id, pd.jumlah, pd.eksemplar_id, p.id AS peminjaman_id, p.tanggal_jatuh
          FROM peminjaman_detail pd
          JOIN peminjaman p ON p.id = pd.peminjaman_id
          WHERE pd.eksemplar_id = ? AND pd.status = 'dipinjam' AND p.anggota_id = ?
          ORDER BY p.id DESC LIMIT 1
        `).get(item.eksemplar_id, anggota_id);

        if (!detail) {
          const copy = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ?').get(item.eksemplar_id);
          if (!copy || Number(copy.buku_id) !== item.buku_id) {
            return res.status(400).json({ status: 'error', message: 'Eksemplar tidak ditemukan untuk buku ini' });
          }
          if (copy.status !== 'tersedia') {
            return res.status(400).json({
              status: 'error',
              message: `Eksemplar ${copy.kode_eksemplar} berstatus ${copy.status} dan tidak bisa dipinjam`
            });
          }
        }
      } else {
        detail = db.prepare(`
          SELECT pd.id AS detail_id, pd.jumlah, pd.eksemplar_id, p.id AS peminjaman_id, p.tanggal_jatuh
          FROM peminjaman_detail pd
          JOIN peminjaman p ON p.id = pd.peminjaman_id
          WHERE pd.buku_id = ? AND pd.status = 'dipinjam' AND p.anggota_id = ?
          ORDER BY p.id DESC LIMIT 1
        `).get(item.buku_id, anggota_id);
      }

      if (detail) {
        if (today === detail.tanggal_jatuh && is_extend) {
          items.push({ action: 'perpanjang', detail_id: detail.detail_id, peminjaman_id: detail.peminjaman_id, buku_id: item.buku_id, eksemplar_id: detail.eksemplar_id, jumlah: detail.jumlah });
        } else {
          items.push({ action: 'kembali', detail_id: detail.detail_id, peminjaman_id: detail.peminjaman_id, buku_id: item.buku_id, eksemplar_id: detail.eksemplar_id, jumlah: Math.min(item.jumlah, detail.jumlah), is_late: today > detail.tanggal_jatuh });
        }
      } else {
        // PINJAM BUKU BARU
        items.push({ action: 'pinjam', buku_id: item.buku_id, jumlah: item.jumlah, eksemplar_id: item.eksemplar_id });
      }
    }

    const perpanjangItems = items.filter(i => i.action === 'perpanjang');
    const kembaliItems = items.filter(i => i.action === 'kembali');
    const pinjamItems  = items.filter(i => i.action === 'pinjam');

    // Samakan aturan batas buku dengan jalur peminjaman manual
    const maxBuku = parseInt((db.prepare('SELECT value FROM pengaturan WHERE key=?').get('max_buku_per_pinjam') || {}).value || '3', 10);
    const totalPinjamBaru = pinjamItems.reduce((s, i) => s + i.jumlah, 0);
    if (totalPinjamBaru > maxBuku) {
      return res.status(400).json({ status: 'error', message: `Maksimal ${maxBuku} buku per transaksi` });
    }

    // Tentukan salinan fisik yang akan dipinjam (sebelum transaksi).
    const pinjamPlan = [];
    const usedCopies = new Set();
    for (const item of pinjamItems) {
      const b = db.prepare('SELECT * FROM buku WHERE id = ?').get(item.buku_id);
      if (!b) return res.status(400).json({ status: 'error', message: `Buku ID ${item.buku_id} tidak ditemukan` });
      eks.ensureEksemplar(b.id);

      let copies;
      if (item.eksemplar_id !== null) {
        const c = db.prepare('SELECT * FROM buku_eksemplar WHERE id = ? AND buku_id = ?').get(item.eksemplar_id, b.id);
        if (!c) return res.status(400).json({ status: 'error', message: 'Eksemplar tidak ditemukan' });
        if (c.status !== 'tersedia') {
          return res.status(400).json({ status: 'error', message: `Eksemplar ${c.kode_eksemplar} tidak tersedia` });
        }
        if (usedCopies.has(c.id)) {
          return res.status(400).json({ status: 'error', message: `Eksemplar ${c.kode_eksemplar} duplikat dalam daftar` });
        }
        copies = [c];
      } else {
        copies = db.prepare(`
          SELECT * FROM buku_eksemplar
          WHERE buku_id = ? AND status = 'tersedia'
          ORDER BY nomor_urut ASC, id ASC
        `).all(b.id).filter(c => !usedCopies.has(c.id)).slice(0, item.jumlah);
        if (copies.length < item.jumlah) {
          return res.status(400).json({ status: 'error', message: `Stok "${b.judul}" tidak cukup` });
        }
      }

      for (const c of copies) usedCopies.add(c.id);
      pinjamPlan.push({ buku: b, copies });
    }

    const doProcess = db.transaction(() => {
      const hasil = { pengembalian: [], peminjaman: null, perpanjangan: [], sanksi: null };

      for (const item of perpanjangItems) {
        const newDueDate = addDays(today, lamaPinjam);
        db.prepare(`UPDATE peminjaman SET tanggal_jatuh = ?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(newDueDate, item.peminjaman_id);
        const buku = db.prepare(`
          SELECT b.judul, b.kode_buku, e.kode_eksemplar
          FROM buku b LEFT JOIN buku_eksemplar e ON e.id = ?
          WHERE b.id = ?
        `).get(item.eksemplar_id, item.buku_id);
        hasil.perpanjangan.push({ ...buku, tanggal_jatuh_baru: newDueDate });
      }

      if (kembaliItems.length) {
        const updDetail = db.prepare(`UPDATE peminjaman_detail SET status='dikembalikan', tanggal_kembali=?, denda=? WHERE id=?`);
        let kenaSanksi = false;
        const bukuTersentuh = new Set();

        for (const item of kembaliItems) {
          const d = db.prepare('SELECT buku_id, jumlah, eksemplar_id FROM peminjaman_detail WHERE id = ?').get(item.detail_id);
          const denda = 0;
          updDetail.run(today, denda, item.detail_id);

          if (d) {
            if (d.eksemplar_id) eks.markTersedia(d.eksemplar_id);
            else eks.releaseLegacyCopies(d.buku_id, d.jumlah);
            bukuTersentuh.add(d.buku_id);
          }

          const buku = db.prepare(`
            SELECT b.judul, b.kode_buku, e.kode_eksemplar
            FROM peminjaman_detail pd
            JOIN buku b ON b.id = pd.buku_id
            LEFT JOIN buku_eksemplar e ON e.id = pd.eksemplar_id
            WHERE pd.id = ?
          `).get(item.detail_id);

          hasil.pengembalian.push({ ...buku, denda, hari_terlambat: 0 });
          if (item.is_late) kenaSanksi = true;
        }

        for (const bid of bukuTersentuh) eks.syncStokBuku(bid);

        if (kenaSanksi) {
          const bannedUntil = addDays(today, 7);
          db.prepare(`UPDATE anggota SET banned_until = ? WHERE id = ?`).run(bannedUntil, anggota_id);
          hasil.sanksi = bannedUntil;
        }

        const pids = [...new Set(kembaliItems.map(i => i.peminjaman_id))];
        for (const pid of pids) {
          const sisa = db.prepare(`SELECT COUNT(*) as n FROM peminjaman_detail WHERE peminjaman_id=? AND status='dipinjam'`).get(pid).n;
          const totalDenda = db.prepare(`SELECT COALESCE(SUM(denda),0) as t FROM peminjaman_detail WHERE peminjaman_id=?`).get(pid).t;
          if (sisa === 0) {
            db.prepare(`UPDATE peminjaman SET status='dikembalikan', tanggal_kembali=?, denda=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(today, totalDenda, pid);
          } else {
            db.prepare(`UPDATE peminjaman SET status='sebagian', denda=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(totalDenda, pid);
          }
        }
      }

      if (pinjamItems.length) {
        const ag = db.prepare('SELECT banned_until FROM anggota WHERE id = ?').get(anggota_id);
        if (ag && ag.banned_until && ag.banned_until >= today) {
          throw new Error(`Siswa baru saja mendapat sanksi.`);
        }

        const tglJatuhStr = is_paket ? '2099-12-31' : addDays(today, lamaPinjam);
        const catatan = is_paket ? 'Paket Tahunan' : 'Auto-scan';
        const ymd = today.replace(/-/g, '');
        const prefix = `PJ-${ymd}-`;
        const last = db.prepare(`SELECT kode_pinjam FROM peminjaman WHERE kode_pinjam LIKE ? ORDER BY id DESC LIMIT 1`).get(prefix + '%');
        const seq = last ? parseInt(last.kode_pinjam.replace(prefix, ''), 10) + 1 : 1;
        const kodePinjam = prefix + String(seq).padStart(3, '0');

        const info = db.prepare(`INSERT INTO peminjaman (kode_pinjam, anggota_id, tanggal_pinjam, tanggal_jatuh, status, catatan) VALUES (?, ?, ?, ?, 'dipinjam', ?)`).run(kodePinjam, anggota_id, today, tglJatuhStr, catatan);
        const pid = info.lastInsertRowid;
        const insDetail = db.prepare(`INSERT INTO peminjaman_detail (peminjaman_id, buku_id, jumlah, status, eksemplar_id) VALUES (?, ?, 1, 'dipinjam', ?)`);

        const bukuInfo = [];
        for (const plan of pinjamPlan) {
          for (const copy of plan.copies) {
            insDetail.run(pid, plan.buku.id, copy.id);
            eks.markDipinjam(copy.id);
          }
          eks.syncStokBuku(plan.buku.id);
          bukuInfo.push({
            judul: plan.buku.judul,
            kode_buku: plan.buku.kode_buku,
            eksemplar: plan.copies.map(c => c.kode_eksemplar)
          });
        }
        hasil.peminjaman = { id: pid, kode_pinjam: kodePinjam, tanggal_pinjam: today, tanggal_jatuh: tglJatuhStr, buku: bukuInfo };
      }
      return hasil;
    });

    const hasil = doProcess();
    res.json({ status: 'ok', message: 'Selesai', anggota, ...hasil });

  } catch (err) {
    console.error('POST /scan/proses error:', err);
    res.status(500).json({ status: 'error', message: err.message || 'Terjadi kesalahan pada server' });
  }
});

// POST /api/scan/tamu — Catat Masuk (Buku Tamu)
router.post('/tamu', (req, res) => {
  try {
    const { anggota_id, tujuan = 'baca' } = req.body;
    if (!anggota_id) return res.status(400).json({ status: 'error', message: 'Anggota tidak valid' });

    const today = new Date().toLocaleDateString('en-CA');
    const now = new Date().toLocaleString('sv').replace('T', ' ');

    const kunjunganHariIni = db.prepare(`SELECT id, tujuan FROM kunjungan WHERE anggota_id = ? AND tanggal = ?`).get(anggota_id, today);
    const anggota = db.prepare('SELECT nama, nis, kelas FROM anggota WHERE id = ?').get(anggota_id);

    if (kunjunganHariIni) {
      // LOGIKA PRIORITAS UPDATE: PINJAM > NONTON > BACA
      let newTujuan = kunjunganHariIni.tujuan;
      
      if (tujuan === 'pinjam' && kunjunganHariIni.tujuan !== 'pinjam') {
        newTujuan = 'pinjam';
      } else if (tujuan === 'nonton' && kunjunganHariIni.tujuan === 'baca') {
        newTujuan = 'nonton';
      }

      if (newTujuan !== kunjunganHariIni.tujuan) {
        db.prepare('UPDATE kunjungan SET tujuan = ? WHERE id = ?').run(newTujuan, kunjunganHariIni.id);
      }
      
      res.json({ status: 'ok', tipe: 'sudah', tujuan: newTujuan, anggota, waktu: now.split(' ')[1] });
    } else {
      // SIMPAN DATA BARU
      db.prepare('INSERT INTO kunjungan (anggota_id, tanggal, jam_masuk, tujuan) VALUES (?, ?, ?, ?)').run(anggota_id, today, now, tujuan);
      res.json({ status: 'ok', tipe: 'masuk', tujuan, anggota, waktu: now.split(' ')[1] });
    }
  } catch (err) {
    console.error('[scan/tamu]', err.message);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;