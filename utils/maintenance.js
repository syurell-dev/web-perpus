// ================================================================
// utils/maintenance.js — Menjalankan worker pemeliharaan terpisah
// Worker menyalin file update / mengganti database setelah server
// lama berhenti, lalu menyalakan server kembali.
// ================================================================
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// Nodemon (npm run dev) akan menyalakan ulang server sendiri.
function isNodemon() {
  return process.env.npm_lifecycle_event === 'dev';
}

/**
 * Jalankan worker detached.
 * task = {
 *   mode: 'update' | 'restart',
 *   appDir,        // folder aplikasi (berisi server.js)
 *   installDir,    // folder induk (berisi start.bat/start.sh)
 *   zipPath,       // wajib untuk mode update
 *   oldPid,        // PID server lama yang harus ditunggu berhenti
 *   isDev,         // true saat npm run dev (nodemon menyalakan ulang sendiri)
 *   platform       // process.platform
 * }
 */
function spawnMaintenanceWorker(task) {
  const workerPath = path.join(__dirname, 'update-worker.js');
  if (!fs.existsSync(workerPath)) {
    throw new Error('Worker pemeliharaan tidak ditemukan');
  }

  const appDir = task.appDir;
  const installDir = task.installDir || path.dirname(appDir);
  fs.mkdirSync(installDir, { recursive: true });

  const payload = {
    platform: process.platform,
    oldPid: process.pid,
    ...task,
    appDir,
    installDir,
  };

  const taskPath = path.join(
    os.tmpdir(),
    `web-perpus-${payload.mode}-${process.pid}-${Date.now()}.json`
  );
  fs.writeFileSync(taskPath, JSON.stringify(payload), 'utf8');

  const child = spawn(process.execPath, [workerPath, taskPath], {
    cwd: installDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  return { taskPath, pid: child.pid };
}

module.exports = { isNodemon, spawnMaintenanceWorker };
