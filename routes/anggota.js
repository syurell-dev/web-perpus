// ================================================================
// routes/anggota.js — CRUD Anggota + Import CSV
// ================================================================
const express = require('express');
const router = express.Router();
const db = require('../db');
const { generatePassword } = require('../utils/akun');

const roleForJenis = (jenis) => (jenis === 'siswa' ? 'siswa' : 'guru');

// SECURITY: Buat akun login dengan password acak (bukan NIS).
// Kredensial dikembalikan sekali saja untuk dicetak/dibagikan admin.
// Mengembalikan null bila username sudah dipakai akun lain.
function createAkunForAnggota(anggota) {
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(anggota.nis);
  if (existing) return null;

  const password = generatePassword();
  const { hash, salt } = db.hashPassword(password);

  db.prepare(`
    INSERT INTO users (username, password_hash, password_salt, must_change_pw, role, anggota_id)
    VALUES (?, ?, ?, 1, ?, ?)
  `).run(anggota.nis, hash, salt, roleForJenis(anggota.jenis), anggota.id);

  return {
    nis: anggota.nis,
    nama: anggota.nama,
    username: anggota.nis,
    password
  };
}

function hasAkun(anggotaId) {
  return !!db.prepare('SELECT 1 FROM users WHERE anggota_id = ?').get(anggotaId);
}

// ================================================================
// GET /api/anggota — List dengan pagination, search, filter
// ================================================================
router.get('/', (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = Math.min(5000, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const search = (req.query.search || '').trim();
    const jenis  = (req.query.jenis || '').trim();
    const kelas  = (req.query.kelas || '').trim();
    const status = (req.query.status || '').trim();

    const where = [];
    const params = {};

    if (search) {
      where.push('(nis LIKE @search OR nama LIKE @search OR kelas LIKE @search)');
      params.search = `%${search}%`;
    }
    if (jenis) { where.push('jenis = @jenis');   params.jenis = jenis; }
    if (kelas) { where.push('kelas = @kelas');   params.kelas = kelas; }
    if (status){ where.push('status = @status'); params.status = status; }

    const whereSQL = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const total = db.prepare(`SELECT COUNT(*) as n FROM anggota ${whereSQL}`).get(params).n;

    const rows = db.prepare(`
      SELECT * FROM anggota
      ${whereSQL}
      ORDER BY jenis ASC, kelas ASC, nama ASC
      LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const kelasList = db.prepare(`
      SELECT DISTINCT kelas FROM anggota
      WHERE kelas IS NOT NULL AND kelas != ''
      ORDER BY kelas ASC
    `).all().map(r => r.kelas);

    res.json({
      status: 'ok',
      data: rows,
      pagination: { page, limit, total, total_page: Math.ceil(total / limit) },
      kelas_list: kelasList
    });
  } catch (err) {
    console.error('[GET /anggota error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// GET /api/anggota/export — Download CSV semua anggota
// ================================================================
router.get('/export', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT nis, nama, jenis, kelas, jenis_kelamin, no_hp, alamat, status, tanggal_aktif_sampai
      FROM anggota ORDER BY jenis, kelas, nama
    `).all();

    const header = 'nis,nama,jenis,kelas,jenis_kelamin,no_hp,alamat,status,tanggal_aktif_sampai';
    const escapeCSV = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [header];
    for (const r of rows) {
      lines.push([r.nis, r.nama, r.jenis, r.kelas, r.jenis_kelamin, r.no_hp, r.alamat, r.status, r.tanggal_aktif_sampai || '']
        .map(escapeCSV).join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="anggota_${Date.now()}.csv"`);
    res.send('\uFEFF' + lines.join('\n'));
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// GET /api/anggota/:id — Detail
// ================================================================
router.get('/:id', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM anggota WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ status: 'error', message: 'Anggota tidak ditemukan' });
    res.json({ status: 'ok', data: row });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/anggota — Tambah
// ================================================================
router.post('/', (req, res) => {
  try {
    const { nis, nama, jenis, kelas, jenis_kelamin, no_hp, alamat, tanggal_aktif_sampai } = req.body;

    if (!nis || !String(nis).trim()) return res.status(400).json({ status: 'error', message: 'NIS wajib diisi' });
    if (!nama || !String(nama).trim()) return res.status(400).json({ status: 'error', message: 'Nama wajib diisi' });

    const dup = db.prepare('SELECT id FROM anggota WHERE nis = ?').get(String(nis).trim());
    if (dup) return res.status(400).json({ status: 'error', message: `NIS "${nis}" sudah terdaftar` });

    // Buat anggota + akun login (password acak) dalam satu transaksi.
    const createMember = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO anggota (nis, nama, jenis, kelas, jenis_kelamin, no_hp, alamat, tanggal_aktif_sampai)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        String(nis).trim(),
        String(nama).trim(),
        jenis || 'siswa',
        kelas || null,
        jenis_kelamin || null,
        no_hp || null,
        alamat || null,
        tanggal_aktif_sampai || null
      );

      const created = db.prepare('SELECT * FROM anggota WHERE id = ?').get(info.lastInsertRowid);
      const akun = createAkunForAnggota(created);
      return { created, akun };
    });

    const { created, akun } = createMember();
    res.status(201).json({
      status: 'ok',
      message: akun
        ? 'Anggota dan akun login berhasil dibuat'
        : 'Anggota berhasil ditambahkan (akun login belum dibuat karena username sudah dipakai)',
      data: created,
      akun
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// PUT /api/anggota/:id — Update
// ================================================================
router.put('/:id', (req, res) => {
  try {
    const id = req.params.id;
    const existing = db.prepare('SELECT * FROM anggota WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ status: 'error', message: 'Anggota tidak ditemukan' });

    const { nis, nama, jenis, kelas, jenis_kelamin, no_hp, alamat, status, tanggal_aktif_sampai } = req.body;

    const newNis = (nis !== undefined ? String(nis).trim() : existing.nis);
    if (!newNis) return res.status(400).json({ status: 'error', message: 'NIS wajib diisi' });

    const dup = db.prepare('SELECT id FROM anggota WHERE nis = ? AND id != ?').get(newNis, id);
    if (dup) return res.status(400).json({ status: 'error', message: `NIS "${newNis}" sudah dipakai anggota lain` });

    // Sinkronkan username akun login bila anggota sudah punya akun
    const accounts = db.prepare('SELECT id, username, anggota_id FROM users WHERE anggota_id = ? ORDER BY id ASC').all(id);
    const primary = accounts[0] || null;
    let duplicateUserId = null;

    if (primary && primary.username !== newNis) {
      const clash = db.prepare('SELECT id, anggota_id FROM users WHERE username = ? AND id != ?').get(newNis, primary.id);
      if (clash) {
        if (Number(clash.anggota_id) === Number(id)) {
          // Akun ganda hasil auto-register NIS baru untuk anggota yang sama
          duplicateUserId = clash.id;
        } else {
          return res.status(400).json({
            status: 'error',
            message: `NIS "${newNis}" sudah dipakai akun login lain`
          });
        }
      }
    }

    const doUpdate = db.transaction(() => {
      db.prepare(`
        UPDATE anggota SET
          nis = ?, nama = ?, jenis = ?, kelas = ?,
          jenis_kelamin = ?, no_hp = ?, alamat = ?, status = ?,
          tanggal_aktif_sampai = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        newNis,
        (nama !== undefined ? String(nama).trim() : existing.nama),
        jenis ?? existing.jenis,
        kelas ?? existing.kelas,
        jenis_kelamin ?? existing.jenis_kelamin,
        no_hp ?? existing.no_hp,
        alamat ?? existing.alamat,
        status ?? existing.status,
        tanggal_aktif_sampai !== undefined ? (tanggal_aktif_sampai || null) : existing.tanggal_aktif_sampai,
        id
      );

      if (primary && primary.username !== newNis) {
        if (duplicateUserId) db.prepare('DELETE FROM users WHERE id = ?').run(duplicateUserId);
        db.prepare('UPDATE users SET username = ? WHERE id = ?').run(newNis, primary.id);
      }
    });

    doUpdate();

    const updated = db.prepare('SELECT * FROM anggota WHERE id = ?').get(id);
    res.json({ status: 'ok', message: 'Anggota berhasil diupdate', data: updated });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// DELETE /api/anggota/:id
// ================================================================
router.delete('/:id', (req, res) => {
  try {
    const id = req.params.id;
    const existing = db.prepare('SELECT * FROM anggota WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ status: 'error', message: 'Anggota tidak ditemukan' });

    const aktif = db.prepare(`
      SELECT COUNT(*) as n FROM peminjaman
      WHERE anggota_id = ? AND status IN ('dipinjam', 'sebagian')
    `).get(id).n;

    if (aktif > 0) {
      return res.status(400).json({
        status: 'error',
        message: `Tidak bisa dihapus, masih ada ${aktif} peminjaman aktif`
      });
    }

    db.prepare('DELETE FROM anggota WHERE id = ?').run(id);
    res.json({ status: 'ok', message: 'Anggota berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/anggota/import — Smart Merge (INSERT / UPDATE / SKIP)
// ================================================================
router.post('/import', (req, res) => {
  try {
    const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
    if (!rows.length) {
      return res.status(400).json({ status: 'error', message: 'Tidak ada baris untuk di-import' });
    }
    if (rows.length > 20000) {
      return res.status(400).json({ status: 'error', message: 'Maksimal 20.000 baris per import' });
    }

    const check = db.prepare('SELECT * FROM anggota WHERE nis = ?');

    const insert = db.prepare(`
      INSERT INTO anggota (nis, nama, jenis, kelas, jenis_kelamin, no_hp, alamat, tanggal_aktif_sampai)
      VALUES (@nis, @nama, @jenis, @kelas, @jenis_kelamin, @no_hp, @alamat, @tanggal_aktif_sampai)
    `);

    // Update HANYA field yang berasal dari Excel (jangan sentuh no_hp, alamat, status, dll.)
    const update = db.prepare(`
      UPDATE anggota SET
        nama = @nama,
        jenis = @jenis,
        kelas = @kelas,
        jenis_kelamin = @jenis_kelamin,
        updated_at = CURRENT_TIMESTAMP
      WHERE nis = @nis
    `);

    const hasil = { sukses: 0, diperbarui: 0, duplikat: 0, gagal: 0, errors: [], kredensial: [] };
    const perubahan = []; // log detail untuk audit

    const insertMany = db.transaction((data) => {
      data.forEach((r, idx) => {
        const nis  = (r.nis  || '').toString().trim();
        const nama = (r.nama || '').toString().trim();

        if (!nis || !nama) {
          hasil.gagal++;
          hasil.errors.push(`Baris ${idx + 2}: NIS/nama kosong`);
          return;
        }

        const existing = check.get(nis);

        if (existing) {
          // Buat akun bila anggota lama belum punya akun login
          if (!hasAkun(existing.id)) {
            const akun = createAkunForAnggota(existing);
            if (akun) hasil.kredensial.push(akun);
          }

          // Cek field per field
          const beda = [];
          const namaBaru  = nama;
          const jenisBaru = r.jenis || 'siswa';
          const kelasBaru = r.kelas || null;
          const jkBaru    = r.jenis_kelamin || null;

          if ((existing.nama || '') !== namaBaru) beda.push('nama');
          if ((existing.jenis || 'siswa') !== jenisBaru) beda.push('jenis');
          if ((existing.kelas || '') !== (kelasBaru || '')) beda.push('kelas');
          if ((existing.jenis_kelamin || '') !== (jkBaru || '')) beda.push('jenis_kelamin');

          if (beda.length === 0) {
            // Duplikat sejati — semua field sama
            hasil.duplikat++;
            return;
          }

          // Ada field yang berbeda → UPDATE
          try {
            update.run({
              nis,
              nama: namaBaru,
              jenis: jenisBaru,
              kelas: kelasBaru,
              jenis_kelamin: jkBaru
            });
            hasil.diperbarui++;
            perubahan.push({
              nis,
              nama: namaBaru,
              field: beda,
              lama: {
                nama: existing.nama,
                jenis: existing.jenis,
                kelas: existing.kelas,
                jenis_kelamin: existing.jenis_kelamin
              }
            });
          } catch (e) {
            hasil.gagal++;
            hasil.errors.push(`Baris ${idx + 2} (${nis}): ${e.message}`);
          }
        } else {
          // NIS belum ada → INSERT baru
          try {
            const info = insert.run({
              nis,
              nama,
              jenis: r.jenis || 'siswa',
              kelas: r.kelas || null,
              jenis_kelamin: r.jenis_kelamin || null,
              no_hp: r.no_hp || null,
              alamat: r.alamat || null,
              tanggal_aktif_sampai: r.tanggal_aktif_sampai || null
            });
            hasil.sukses++;

            // Langsung buatkan akun login dengan password acak
            const akun = createAkunForAnggota({
              id: info.lastInsertRowid,
              nis,
              nama,
              jenis: r.jenis || 'siswa'
            });
            if (akun) hasil.kredensial.push(akun);
          } catch (e) {
            hasil.gagal++;
            hasil.errors.push(`Baris ${idx + 2} (${nis}): ${e.message}`);
          }
        }
      });
    });

    insertMany(rows);

    res.json({
      status: 'ok',
      message: `Import: ${hasil.sukses} baru, ${hasil.diperbarui || 0} diperbarui, ${hasil.duplikat} sama, ${hasil.gagal} gagal`,
      hasil,
      perubahan_sample: perubahan.slice(0, 10) // kirim 10 contoh perubahan untuk ditampilkan
    });
  } catch (err) {
    console.error('[POST /anggota/import error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/anggota/akun-massal — Buat akun untuk semua anggota aktif
// yang belum punya akun login (password acak, dikembalikan sekali)
// ================================================================
router.post('/akun-massal', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT a.* FROM anggota a
      LEFT JOIN users u ON u.anggota_id = a.id
      WHERE a.status = 'aktif' AND u.id IS NULL
      ORDER BY a.nama ASC
    `).all();

    const kredensial = [];
    const dilewati = [];

    const buatSemua = db.transaction(() => {
      for (const a of rows) {
        const akun = createAkunForAnggota(a);
        if (akun) kredensial.push(akun);
        else dilewati.push(a.nis);
      }
    });
    buatSemua();

    res.json({
      status: 'ok',
      message: `${kredensial.length} akun dibuat` +
        (dilewati.length ? `, ${dilewati.length} dilewati (username sudah dipakai)` : ''),
      total: kredensial.length,
      kredensial,
      dilewati
    });
  } catch (err) {
    console.error('[POST /anggota/akun-massal error]', err.message, err.stack);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

// ================================================================
// POST /api/anggota/:id/reset-password — Buat/reset password acak
// ================================================================
router.post('/:id/reset-password', (req, res) => {
  try {
    const id = req.params.id;

    // Ambil data anggota
    const anggota = db.prepare('SELECT id, nis, nama, jenis FROM anggota WHERE id = ?').get(id);
    if (!anggota) return res.status(404).json({ status: 'error', message: 'Anggota tidak ditemukan' });

    // SECURITY: Password baru berupa acak, bukan NIS yang mudah ditebak.
    const user = db.prepare('SELECT id, username FROM users WHERE anggota_id = ?').get(id);
    if (!user) {
      // Belum punya akun → buatkan sekarang
      const akun = createAkunForAnggota(anggota);
      if (!akun) {
        return res.status(409).json({
          status: 'error',
          message: `Username "${anggota.nis}" sudah dipakai akun lain. Periksa data akun terlebih dahulu.`
        });
      }
      return res.json({
        status: 'ok',
        message: `Akun login untuk ${anggota.nama} berhasil dibuat.`,
        akun
      });
    }

    const password = generatePassword();
    const { hash, salt } = db.hashPassword(password);

    db.prepare(`
      UPDATE users
      SET password_hash = ?, password_salt = ?, must_change_pw = 1
      WHERE id = ?
    `).run(hash, salt, user.id);

    res.json({
      status: 'ok',
      message: `Password ${anggota.nama} berhasil direset.`,
      akun: {
        nis: anggota.nis,
        nama: anggota.nama,
        username: user.username,
        password
      }
    });
  } catch (err) {
    console.error('Reset Password Error:', err);
    res.status(500).json({ status: 'error', message: 'Terjadi kesalahan pada server' });
  }
});

module.exports = router;