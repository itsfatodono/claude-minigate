'use strict';

// No watchdog: the next ensureRunning starts a proxy that died.
const fs = require('node:fs');
const net = require('node:net');
const { execFile, spawn } = require('node:child_process');
const { writeFileAtomic } = require('./atomic-file.js');
const { openLog } = require('./log-file.js');

const DEFAULT_READY_TIMEOUT_MS = 30000;
const HEALTH_POLL_MS = 50;
const ORPHAN_STOP_MS = 5000;
const LOOPBACK = '127.0.0.1';

// `launch` runs at every start; an undefined env value removes the variable.
// `pidFile` records the child, so the next gateway can stop it after a crash.
function createProxySupervisor({ command, port, launch = async () => ({ env: {} }), logFile, pidFile, readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS }) {
  let portInUse = port === 0 ? null : port;
  let current = null;

  function ensureRunning() {
    if (!current) current = startRun();
    return current.ready;
  }

  // `previous` is a run still shutting down: it holds the port until it is gone.
  function startRun(previous) {
    const run = { child: null, stopped: false };
    run.ready = (async () => {
      if (previous) await stopRun(previous);
      const argv = await command();
      const launched = await launch();
      const childEnv = withEnv(process.env, launched.env);
      if (portInUse == null) portInUse = await freePort();
      await stopOrphan(pidFile);
      if (await isListening(portInUse)) throw new Error(`port ${portInUse} is in use by something that is not minigate's proxy; stop it or set MINIGATE_PROXY_PORT`);
      if (run.stopped) throw new Error('the proxy was stopped while starting');
      const url = `http://${LOOPBACK}:${portInUse}`;
      const fullArgv = [...argv, 'serve', '--no-monitor'];
      const out = openLog(logFile);
      try {
        run.child = spawn(fullArgv[0], fullArgv.slice(1), {
          env: { ...childEnv, PORT: String(portInUse) },
          stdio: ['ignore', out, out],
          windowsHide: true,
        });
      } finally {
        fs.closeSync(out);
      }
      run.gone = new Promise((resolve) => {
        run.child.once('error', (error) => resolve(`could not start: ${error.message}`));
        run.child.once('exit', (code, signal) => resolve(`exited with ${signal || `code ${code}`}`));
      });
      if (run.child.pid) recordChild(pidFile, { pid: run.child.pid, command: fullArgv, port: portInUse });
      run.gone.then(() => {
        if (current === run) current = null;
        forgetChild(pidFile, run.child.pid);
      });
      const failed = run.gone.then((why) => {
        throw new Error(`the proxy ${why} before answering on ${url}; see ${logFile}`);
      });
      await Promise.race([waitHealthy(url, readyTimeoutMs, run), failed]);
      // An answer while our child is already gone came from someone else on the port.
      if (run.child.exitCode != null || run.child.signalCode != null) throw new Error(`the proxy exited before answering on ${url}; see ${logFile}`);
      return { url, launch: launched };
    })();
    run.ready.catch(() => {
      if (current === run) current = null;
      stopRun(run);
    });
    return run;
  }

  async function stop() {
    const run = current;
    current = null;
    if (run) await stopRun(run);
  }

  // Callers that arrive while the old proxy shuts down wait for the new one.
  function restart() {
    current = startRun(current);
    return current.ready;
  }

  return { ensureRunning, restart, stop };
}

function withEnv(base, overrides) {
  const merged = { ...base, ...overrides };
  for (const [name, value] of Object.entries(merged)) if (value === undefined) delete merged[name];
  return merged;
}

async function stopRun(run) {
  run.stopped = true;
  if (!run.child || run.child.exitCode != null || run.child.signalCode != null) return;
  run.child.kill();
  await run.gone;
}

async function waitHealthy(url, timeoutMs, run) {
  const deadline = Date.now() + timeoutMs;
  while (!run.stopped && Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1000) });
      await res.arrayBuffer();
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
  throw new Error(run.stopped ? 'the proxy was stopped while starting' : `the proxy did not answer on ${url} within ${timeoutMs} ms`);
}

function recordChild(file, record) {
  writeFileAtomic(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

function forgetChild(file, pid) {
  if (readRecord(file)?.pid === pid) fs.rmSync(file, { force: true });
}

function readRecord(file) {
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Number.isInteger(record?.pid) && Array.isArray(record.command) ? record : null;
  } catch {
    return null;
  }
}

// Only a process whose command line is still the recorded one is ours; a pid
// the OS has since given to something else is left alone.
async function stopOrphan(file) {
  const record = readRecord(file);
  if (!record) return;
  if (await commandLineOf(record.pid) === record.command.join(' ')) await terminate(record.pid);
  fs.rmSync(file, { force: true });
}

// Resolves once the process is gone, its port with it.
function terminate(pid) {
  return process.platform === 'win32' ? terminateOnWindows(pid) : terminateOnPosix(pid);
}

async function terminateOnPosix(pid) {
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + ORPHAN_STOP_MS;
  while (isAlive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  if (isAlive(pid)) process.kill(pid, 'SIGKILL');
}

// A killed Windows process stops counting as alive while it still holds its
// port; only its handle, held from before the kill, signals when it is gone.
function terminateOnWindows(pid) {
  const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { try { $p.Kill() } catch {}; [void]$p.WaitForExit(${ORPHAN_STOP_MS}) }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: ORPHAN_STOP_MS + 10000 }, () => resolve());
  });
}

// Windows quotes arguments that hold spaces; its quotes are dropped before comparing.
function commandLineOf(pid) {
  const [file, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]]
    : ['ps', ['-o', 'args=', '-p', String(pid)]];
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      const line = error ? '' : stdout.trim();
      resolve(process.platform === 'win32' ? line.replace(/"/g, '') : line);
    });
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, LOOPBACK, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

// Only for port 0 (tests and side-by-side runs): picked once, so a restarted
// proxy comes back on the same port.
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

module.exports = { createProxySupervisor };
