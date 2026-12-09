// ================================================================
// utils/update-worker.js — Worker terpisah untuk update & restart
//
// Dijalankan server sebagai proses detached SEBELUM server lama mati.
// Worker menunggu proses lama benar-benar berhenti (supaya file tidak
// terkunci, terutama node_modules/*.node di Windows), lalu:
//   - mode "update"  : extract ZIP rilis, salin file aplikasi, restart.
//   - mode "restart" : restart server (dipakai setelah restore database).
//
// Dipanggil lewat utils/maintenance.js.
// ================================================================
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const taskPath = process.argv[2];
if (!taskPath) process.exit(1);

let task;
try {
  task = JSON.parse(fs.readFileSync(taskPath, 'utf8'));
} catch (err) {
  process.exit(1);
}

const appDir = task.appDir;
const installDir = task.installDir || path.dirname(appDir);
const isWindows = (task.platform || process.platform) === 'win32';
const logPath = path.join(installDir, 'update.log');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    fs.appendFileSync(logPath, line + '\n');
  } catch (e) {
    // Abaikan kegagalan log; jangan sampai menggagalkan update.
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(pid, timeoutMs = 90000) {
  const started = Date.now();
  while (isAlive(pid)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Proses server lama tidak berhenti (timeout)');
    }
    await sleep(250);
  }
  // Beri jeda kecil agar lock file (Windows) benar-benar lepas.
  await sleep(500);
}

// ----------------------------------------------------------------
// Ekstraksi ZIP lintas platform
// ----------------------------------------------------------------
function escapePs(str) {
  return String(str).replace(/'/g, "''");
}

function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });

  if (isWindows) {
    let res = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath '${escapePs(zipPath)}' -DestinationPath '${escapePs(destDir)}' -Force`
    ], { windowsHide: true });

    if (res.status !== 0) {
      log('Expand-Archive gagal, mencoba tar.exe');
      res = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], { windowsHide: true });
    }
    if (res.status !== 0) {
      throw new Error('Gagal mengekstrak ZIP: ' + (res.stderr ? res.stderr.toString() : res.status));
    }
    return;
  }

  // Linux
  let res = spawnSync('unzip', ['-o', zipPath, '-d', destDir]);
  if (res.status !== 0) {
    log('unzip gagal, mencoba tar');
    res = spawnSync('tar', ['-xf', zipPath, '-C', destDir]);
  }
  if (res.status !== 0) {
    throw new Error('Gagal mengekstrak ZIP: ' + (res.stderr ? res.stderr.toString() : res.status));
  }
}

// ----------------------------------------------------------------
// Salin hasil update ke folder aplikasi
// ----------------------------------------------------------------
function copyContents(srcDir, destDir, skipNames) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    fs.cpSync(src, dest, { recursive: true, force: true });
  }
}

function applyZip(zipPath) {
  const workDir = path.join(os.tmpdir(), `web-perpus-extract-${Date.now()}`);
  try {
    log('Mengekstrak ' + zipPath + ' ke ' + workDir);
    extractZip(zipPath, workDir);

    // Struktur rilis: { node.exe, start.bat, get-ip.js, app/... }
    // Struktur alternatif  : langsung berisi server.js di root.
    let sourceAppDir = workDir;
    if (fs.existsSync(path.join(workDir, 'app', 'server.js'))) {
      sourceAppDir = path.join(workDir, 'app');
    }
    if (!fs.existsSync(path.join(sourceAppDir, 'server.js'))) {
      throw new Error('ZIP update tidak berisi server.js');
    }

    // Jangan timpa data pengguna / output runtime.
    const skip = new Set([
      'database',
      'update.zip',
      'update-temp',
      'update.log',
      'updater.bat',
      'updater.sh',
      'exclude.txt',
      '.git',
    ]);

    log('Menyalin file aplikasi ke ' + appDir);
    copyContents(sourceAppDir, appDir, skip);

    // Perbarui file peluncur di folder induk (start.bat / get-ip.js).
    // node.exe sengaja TIDAK ditimpa: file itu sedang dipakai proses lama
    // dan biasanya tidak berubah antar rilis.
    if (sourceAppDir !== workDir) {
      const peluncur = ['start.bat', 'start.sh', 'get-ip.js'];
      for (const nama of peluncur) {
        const src = path.join(workDir, nama);
        if (!fs.existsSync(src)) continue;
        try {
          fs.copyFileSync(src, path.join(installDir, nama));
          log('Diperbarui: ' + nama);
        } catch (err) {
          log('Gagal memperbarui ' + nama + ': ' + err.message);
        }
      }
    }

    // Bersihkan sisa file updater versi lama (tidak dipakai lagi).
    const sisa = [
      path.join(appDir, 'update.zip'),
      path.join(appDir, 'updater.bat'),
      path.join(appDir, 'updater.sh'),
      path.join(appDir, 'exclude.txt'),
      path.join(installDir, 'update.zip'),
      path.join(installDir, 'updater.bat'),
      path.join(installDir, 'exclude.txt'),
    ];
    for (const f of sisa) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {}
    }

    log('Update file selesai');
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) {}
  }
}

// ----------------------------------------------------------------
// Nyalakan server kembali
// ----------------------------------------------------------------
function startServer() {
  if (task.isDev) {
    log('Mode dev (nodemon) terdeteksi: server akan dinyalakan nodemon.');
    return;
  }

  const winStart = path.join(installDir, 'start.bat');
  const linuxStart = path.join(installDir, 'start.sh');

  try {
    if (isWindows && fs.existsSync(winStart)) {
      log('Menjalankan ' + winStart);
      spawn('cmd.exe', ['/c', 'start', '', 'start.bat'], {
        cwd: installDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      }).unref();
      return;
    }

    if (!isWindows && fs.existsSync(linuxStart)) {
      log('Menjalankan ' + linuxStart);
      spawn('bash', [linuxStart], {
        cwd: installDir,
        detached: true,
        stdio: 'ignore',
      }).unref();
      return;
    }

    // Fallback: jalankan node server.js langsung.
    const serverEntry = path.join(appDir, 'server.js');
    log('Menjalankan fallback: ' + process.execPath + ' ' + serverEntry);
    spawn(process.execPath, [serverEntry], {
      cwd: appDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: isWindows,
      env: process.env,
    }).unref();
  } catch (err) {
    log('GAGAL menyalakan server: ' + err.message);
  }
}

// ----------------------------------------------------------------
// Main
// ----------------------------------------------------------------
(async () => {
  try {
    log(`Worker mulai: mode=${task.mode}, pid lama=${task.oldPid}`);
    await waitForExit(task.oldPid);

    if (task.mode === 'update') {
      // Di mode dev, beri nodemon waktu restart dulu agar tidak berebut file.
      if (task.isDev) await sleep(2500);
      applyZip(task.zipPath);
      try { fs.unlinkSync(task.zipPath); } catch (e) {}
      startServer();
    } else if (task.mode === 'restart') {
      startServer();
    } else {
      throw new Error('Mode worker tidak dikenal: ' + task.mode);
    }

    log('Worker selesai');
  } catch (err) {
    log('ERROR: ' + (err && err.stack ? err.stack : err));
    // Tetap coba nyalakan server supaya aplikasi tidak mati total.
    try { startServer(); } catch (e) {}
  } finally {
    try { fs.unlinkSync(taskPath); } catch (e) {}
  }
})();
