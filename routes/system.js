// ================================================================
// routes/system.js — Cek & pasang update dari GitHub Releases
// ================================================================
const express = require('express');
const router = express.Router();
const fs = require('fs');
const os = require('os');
const path = require('path');
const pkg = require('../package.json');
const {
  fetchLatestRelease,
  findAsset,
  isAllowedDownloadUrl,
  downloadFile,
  verifyZip,
} = require('../utils/github-update');
const { isNodemon, spawnMaintenanceWorker } = require('../utils/maintenance');

const CURRENT_VERSION = pkg.version;

// Bandingkan versi numerik sederhana: 1.10.0 > 1.9.0
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

// GET /api/system/check-update
router.get('/check-update', async (req, res) => {
  try {
    const release = await fetchLatestRelease();
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');
    const asset = findAsset(release);

    if (latestVersion && asset && compareVersions(latestVersion, CURRENT_VERSION) > 0) {
      return res.json({
        status: 'ok',
        hasUpdate: true,
        current: CURRENT_VERSION,
        latest: latestVersion,
        downloadUrl: asset.browser_download_url,
      });
    }

    res.json({
      status: 'ok',
      hasUpdate: false,
      current: CURRENT_VERSION,
      latest: latestVersion || CURRENT_VERSION,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// POST /api/system/apply-update
router.post('/apply-update', async (req, res) => {
  const appDir = path.join(__dirname, '..');
  const installDir = path.dirname(appDir);
  const zipPath = path.join(os.tmpdir(), `web-perpus-update-${Date.now()}.zip`);

  try {
    // SECURITY: Jangan pernah pakai downloadUrl dari client.
    // Ambil ulang rilis terbaru langsung dari GitHub API di server.
    const release = await fetchLatestRelease();
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');
    const asset = findAsset(release);

    if (!asset) {
      return res.status(404).json({
        status: 'error',
        message: 'Aset update tidak ditemukan di rilis GitHub',
      });
    }
    if (compareVersions(latestVersion, CURRENT_VERSION) <= 0) {
      return res.status(400).json({
        status: 'error',
        message: `Aplikasi sudah versi terbaru (v${CURRENT_VERSION})`,
      });
    }
    if (!isAllowedDownloadUrl(asset.browser_download_url)) {
      return res.status(400).json({ status: 'error', message: 'URL update tidak valid' });
    }

    // Unduh dulu. Baru kirim status OK setelah file benar-benar siap,
    // supaya kegagalan unduh tidak lagi hilang diam-diam.
    await downloadFile(asset.browser_download_url, zipPath);
    const size = verifyZip(zipPath);

    // Jalankan worker yang menunggu proses ini berhenti, menyalin file,
    // lalu menyalakan server kembali.
    spawnMaintenanceWorker({
      mode: 'update',
      appDir,
      installDir,
      zipPath,
      isDev: isNodemon(),
      platform: process.platform,
    });

    res.json({
      status: 'ok',
      message: `Update v${latestVersion} berhasil diunduh (${(size / 1024 / 1024).toFixed(1)} MB). Server akan restart otomatis...`,
      version: latestVersion,
    });

    setTimeout(() => process.exit(0), 1200);
  } catch (err) {
    try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (e) {}
    console.error('[apply-update]', err.message);
    if (!res.headersSent) {
      res.status(500).json({ status: 'error', message: 'Gagal update: ' + err.message });
    }
  }
});

module.exports = router;
