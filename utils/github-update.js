// ================================================================
// utils/github-update.js — Helper update dari GitHub Releases
// Dipakai oleh routes/system.js dan test.
// ================================================================
const https = require('https');
const fs = require('fs');

const REPO = 'syurell-dev/web-perpus';

// SECURITY: Hanya boleh download dari host GitHub (bukan URL sembarang).
// Asset rilis GitHub biasanya redirect ke objects.githubusercontent.com
// atau release-assets.githubusercontent.com.
const ALLOWED_HOSTS = [
  'github.com',
  'api.github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
];

function isAllowedDownloadUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.includes(u.hostname) || u.hostname.endsWith('.githubusercontent.com');
  } catch (e) {
    return false;
  }
}

// Download file dengan validasi URL di setiap redirect.
function downloadFile(url, destPath, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (!isAllowedDownloadUrl(url)) return reject(new Error('URL download tidak diizinkan'));
    if (redirects > 5) return reject(new Error('Terlalu banyak redirect'));

    const req = https.get(url, {
      headers: { 'User-Agent': 'Web-Perpus-Updater', 'Accept': 'application/octet-stream' },
      timeout: 300000,
    }, (response) => {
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
      let selesai = false;
      const gagal = (err) => {
        if (selesai) return;
        selesai = true;
        file.destroy();
        fs.unlink(destPath, () => {});
        reject(err);
      };

      response.on('aborted', () => gagal(new Error('Koneksi download terputus')));
      response.on('error', gagal);
      file.on('error', gagal);
      file.on('finish', () => {
        if (selesai) return;
        selesai = true;
        file.close(() => resolve());
      });
      response.pipe(file);
    });

    req.on('timeout', () => req.destroy(new Error('Waktu download habis')));
    req.on('error', (err) => reject(err));
  });
}

// Ambil rilis terbaru langsung dari GitHub API (sumber tepercaya).
function fetchLatestRelease() {
  return new Promise((resolve, reject) => {
    const req = https.get(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Web-Perpus-Updater', 'Accept': 'application/vnd.github+json' },
      timeout: 30000,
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
    });
    req.on('timeout', () => req.destroy(new Error('Waktu koneksi ke GitHub habis')));
    req.on('error', () => reject(new Error('Gagal terhubung ke GitHub')));
  });
}

// Cari asset ZIP sesuai platform & versi rilis.
function findAsset(release, platform = process.platform) {
  const latestVersion = String(release.tag_name || '').replace(/^v/, '');
  if (!latestVersion) return null;
  const assetName = `app-${platform === 'win32' ? 'windows' : 'linux'}-v${latestVersion}.zip`;
  const asset = (release.assets || []).find(a => a.name === assetName);
  return asset ? { ...asset, version: latestVersion } : null;
}

// Pastikan file benar-benar ZIP dan ukurannya masuk akal.
function verifyZip(zipPath) {
  const stat = fs.statSync(zipPath);
  if (stat.size < 1024 * 1024) {
    throw new Error(`File update terlalu kecil (${stat.size} bytes)`);
  }
  const fd = fs.openSync(zipPath, 'r');
  const buf = Buffer.alloc(4);
  try {
    fs.readSync(fd, buf, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (buf.toString('latin1') !== 'PK\u0003\u0004') {
    throw new Error('File update bukan ZIP yang valid');
  }
  return stat.size;
}

module.exports = {
  REPO,
  ALLOWED_HOSTS,
  isAllowedDownloadUrl,
  downloadFile,
  fetchLatestRelease,
  findAsset,
  verifyZip,
};
