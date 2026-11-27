'use strict';

const { execFile } = require('node:child_process');

const STOP_WAIT_MS = 5000;
const POLL_MS = 50;

// Resolves true once the process is gone, its port with it; false if it outlived SIGKILL.
function terminate(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) throw new Error(`${pid} is not a pid minigate can stop`);
  return process.platform === 'win32' ? terminateOnWindows(pid) : terminateOnPosix(pid);
}

async function terminateOnPosix(pid) {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (!sendSignal(pid, signal)) return true;
    const deadline = Date.now() + STOP_WAIT_MS;
    while (isAlive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (!isAlive(pid)) return true;
  }
  return false;
}

// A killed Windows process stops counting as alive while it still holds its
// port; only its handle, held from before the kill, signals when it is gone.
function terminateOnWindows(pid) {
  const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { try { $p.Kill() } catch {}; if (-not $p.WaitForExit(${STOP_WAIT_MS})) { exit 1 } }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: STOP_WAIT_MS + 10000 }, (error) => resolve(!error));
  });
}

function sendSignal(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw new Error(`cannot stop process ${pid}: ${error.code}`);
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

module.exports = { terminate };
