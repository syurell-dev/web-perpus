const express = require('express');
const router = express.Router();
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const pkg = require('../package.json');

const REPO = 'syurell-dev/web-perpus';
const CURRENT_VERSION = pkg.version;

// SECURITY: Hanya boleh download dari host GitHub (bukan URL sembarang).
// Asset rilis GitHub biasanya redirect ke objects.githubusercontent.com.
const ALLOWED_HOSTS = ['github.com', 'api.github.com', 'codeload.github.com', 'objects.githubusercontent.com'];

function isAllowedDownloadUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.includes(u.hostname) || u.hostname.endsWith('.githubusercontent.com');
  } catch (e) {
    return false;
  }
}

// Helper untuk download file (validasi URL di setiap redirect)
function downloadFile(url, destPath, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (!isAllowedDownloadUrl(url)) return reject(new Error('URL download tidak diizinkan'));
    if (redirects > 5) return reject(new Error('Terlalu banyak redirect'));

    https.get(url, { headers: { 'User-Agent': 'Web-Perpus-Updater' } }, (response) => {
      const status = response.statusCode;

      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.resume();
        if (!location) return reject(new Error('Redirect tanpa lokasi'));
        const nextUrl = new URL(location, url).toString();
        return downloadFile(nextUrl, destPath, redirects + 1).then(resolve).catch(reject);
      }

      if (status !== 200) {
        response.resume();
        return reject(new Error(`Gagal download: HTTP ${status}`));
      }

      const file = fs.createWriteStream(destPath);
      response.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
      file.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
    }).on('error', (err) => reject(err));
  });
}

// Ambil rilis terbaru langsung dari GitHub API (sumber tepercaya)
function fetchLatestRelease() {
  return new Promise((resolve, reject) => {
    https.get(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Web-Perpus-Updater', 'Accept': 'application/vnd.github+json' }
    }, (response) => {
      let data = '';
      response.on('data', chunk => data += chunk);
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) {
            return reject(new Error(`GitHub API: HTTP ${response.statusCode}`));
          }
          resolve(JSON.parse(data));
        } catch (err) {
          reject(new Error('Gagal memproses data dari GitHub'));
        }
      });
    }).on('error', () => reject(new Error('Gagal terhubung ke GitHub')));
  });
}

// GET /api/system/check-update
router.get('/check-update', async (req, res) => {
  try {
    const release = await fetchLatestRelease();
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');

    if (latestVersion && latestVersion !== CURRENT_VERSION) {
      const isWindows = process.platform === 'win32';
      const assetName = isWindows ? `app-windows-v${latestVersion}.zip` : `app-linux-v${latestVersion}.zip`;
      const asset = (release.assets || []).find(a => a.name === assetName);

      if (asset) {
        return res.json({
          status: 'ok',
          hasUpdate: true,
          current: CURRENT_VERSION,
          latest: latestVersion,
          downloadUrl: asset.browser_download_url
        });
      }
    }
    res.json({ status: 'ok', hasUpdate: false, current: CURRENT_VERSION });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// POST /api/system/apply-update
router.post('/apply-update', async (req, res) => {
  const isWindows = process.platform === 'win32';
  const rootDir = path.join(__dirname, '..');
  const tempZip = path.join(rootDir, 'update.zip');

  // SECURITY: Jangan pernah pakai downloadUrl dari client.
  // Ambil ulang rilis terbaru dari GitHub API di server.
  let downloadUrl;
  try {
    const release = await fetchLatestRelease();
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');
    const assetName = `app-${isWindows ? 'windows' : 'linux'}-v${latestVersion}.zip`;
    const asset = (release.assets || []).find(a => a.name === assetName);

    if (!asset) {
      return res.status(404).json({ status: 'error', message: 'Aset update tidak ditemukan di rilis GitHub' });
    }
    downloadUrl = asset.browser_download_url;
    if (!isAllowedDownloadUrl(downloadUrl)) {
      return res.status(400).json({ status: 'error', message: 'URL update tidak valid' });
    }
  } catch (err) {
    return res.status(502).json({ status: 'error', message: 'Gagal mengambil info update: ' + err.message });
  }

  try {
    res.json({ status: 'ok', message: 'Update sedang diunduh. Server akan restart otomatis...' });

    // 1. Download ZIP
    await downloadFile(downloadUrl, tempZip);

    // 2. Buat script updater (BAT untuk Windows, SH untuk Linux)
    if (isWindows) {
      const batPath = path.join(rootDir, 'updater.bat');
      const batScript = `
@echo off
timeout /t 3 /nobreak >nul
powershell -command "Expand-Archive -Path 'update.zip' -DestinationPath 'update-temp' -Force"
xcopy /s /y /i "update-temp\\*" ".\\" /EXCLUDE:exclude.txt
rd /s /q update-temp
del update.zip
del exclude.txt
del updater.bat
start "" start.bat
exit
`;
      // Buat file exclude agar folder database tidak tertimpa
      fs.writeFileSync(path.join(rootDir, 'exclude.txt'), '\\database\\\n');
      fs.writeFileSync(batPath, batScript);

      // Jalankan script dan matikan server saat ini
      spawn('cmd.exe', ['/c', 'start', 'updater.bat'], { detached: true, stdio: 'ignore' }).unref();
    } else {
      // Logic untuk Linux
      const shPath = path.join(rootDir, 'updater.sh');
      const shScript = `
#!/bin/bash
sleep 3
unzip -o update.zip -d update-temp
rsync -a --exclude 'database/' update-temp/ ./
rm -rf update-temp update.zip updater.sh
./start.sh
`;
      fs.writeFileSync(shPath, shScript);
      fs.chmodSync(shPath, '755');
      spawn('bash', [shPath], { detached: true, stdio: 'ignore' }).unref();
    }

    // Beri jeda sedikit agar response HTTP terkirim ke frontend
    setTimeout(() => {
      process.exit(0);
    }, 1000);

  } catch (err) {
    if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip);
    console.error('[apply-update]', err.message);
  }
});

module.exports = router;
