'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createProxySupervisor } = require('../lib/proxy-supervisor.js');

const FAKE_PROXY = path.join(__dirname, 'support', 'fake-proxy.js');

function supervisor(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-supervisor-'));
  const proxy = createProxySupervisor({
    command: async () => [process.execPath, FAKE_PROXY],
    port: 0,
    logFile: path.join(dir, 'proxy.log'),
    pidFile: path.join(dir, 'proxy.pid'),
    ...overrides,
  });
  t.after(async () => {
    await proxy.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return proxy;
}

async function whoAnswers(url) {
  const res = await fetch(`${url}/v1/messages`, { method: 'POST', body: '{}' });
  return res.json();
}

test('ensureRunning starts the proxy as a child serving without its monitor and resolves its URL', async (t) => {
  const proxy = supervisor(t);

  const { url } = await proxy.ensureRunning();

  const answer = await whoAnswers(url);
  assert.deepEqual(answer.argv, ['serve', '--no-monitor']);
  assert.notEqual(answer.pid, process.pid);
});

test('concurrent and later callers share the one running proxy', async (t) => {
  const proxy = supervisor(t);

  const [a, b] = (await Promise.all([proxy.ensureRunning(), proxy.ensureRunning()])).map((run) => run.url);
  const c = (await proxy.ensureRunning()).url;

  assert.equal(a, b);
  assert.equal(a, c);
  assert.equal((await whoAnswers(a)).pid, (await whoAnswers(c)).pid);
});

test('a proxy that died is started again by the next caller, whose request then succeeds', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-died-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pidFile = path.join(dir, 'proxy.pid');
  const proxy = supervisor(t, { pidFile });
  const { url } = await proxy.ensureRunning();
  const { pid } = await whoAnswers(url);
  process.kill(pid, 'SIGKILL');
  // Not the pid: on Windows a killed pid reads as dead while it still holds the
  // port. The supervisor forgets its child once it is gone.
  await waitUntilMissing(pidFile);

  const { url: again } = await proxy.ensureRunning();

  const answer = await whoAnswers(again);
  assert.equal(again, url);
  assert.notEqual(answer.pid, pid);
});

test('the launch env is read at every start, so a restart takes what it says now', async (t) => {
  let tag = 'first';
  const proxy = supervisor(t, { launch: async () => ({ env: { FAKE_PROXY_TAG: tag } }) });
  const first = await whoAnswers((await proxy.ensureRunning()).url);

  tag = 'second';
  const second = await whoAnswers((await proxy.restart()).url);

  assert.equal(first.tag, 'first');
  assert.equal(second.tag, 'second');
  assert.notEqual(second.pid, first.pid);
});

test('a variable the launch env gives as undefined is not passed on from the gateway\'s own environment', async (t) => {
  process.env.FAKE_PROXY_TAG = 'inherited';
  t.after(() => { delete process.env.FAKE_PROXY_TAG; });
  const proxy = supervisor(t, { launch: async () => ({ env: { FAKE_PROXY_TAG: undefined } }) });

  const answer = await whoAnswers((await proxy.ensureRunning()).url);

  assert.equal(answer.tag, null);
});

test('a caller during a restart gets the new proxy, never a second one', async (t) => {
  const proxy = supervisor(t, { launch: async () => ({ env: { FAKE_PROXY_DRAIN_MS: '300' } }) });
  const { pid: oldPid } = await whoAnswers((await proxy.ensureRunning()).url);

  const [restarted, during] = (await Promise.all([proxy.restart(), proxy.ensureRunning()])).map((run) => run.url);

  assert.equal(restarted, during);
  assert.notEqual((await whoAnswers(during)).pid, oldPid);
  assert.equal(isAlive(oldPid), false);
});

test('a proxy that exits before answering fails the call, and the next call tries again', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-broken-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const broken = path.join(dir, 'broken.js');
  fs.writeFileSync(broken, 'console.error("bind failed"); process.exit(3);\n');
  let script = broken;
  const proxy = supervisor(t, { command: async () => [process.execPath, script] });

  await assert.rejects(proxy.ensureRunning(), /the proxy exited with code 3 before answering .*proxy\.log/);
  script = FAKE_PROXY;
  const { url } = await proxy.ensureRunning();

  assert.deepEqual((await whoAnswers(url)).argv, ['serve', '--no-monitor']);
});

test('a failed install fails the call, and the next call installs again', async (t) => {
  let attempts = 0;
  const proxy = supervisor(t, {
    command: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('could not download: ECONNREFUSED');
      return [process.execPath, FAKE_PROXY];
    },
  });

  await assert.rejects(proxy.ensureRunning(), /ECONNREFUSED/);
  await proxy.ensureRunning();

  assert.equal(attempts, 2);
});

test('stop ends the proxy', async (t) => {
  const proxy = supervisor(t);
  const { pid } = await whoAnswers((await proxy.ensureRunning()).url);

  await proxy.stop();

  assert.equal(isAlive(pid), false);
});

test('a proxy port held by anything else fails the start loudly, and that server is never used', async (t) => {
  const port = await freePort();
  const foreign = http.createServer((req, res) => res.end('{"ok":true}'));
  await new Promise((resolve) => foreign.listen(port, '127.0.0.1', resolve));
  t.after(() => foreign.close());
  const proxy = supervisor(t, { port });

  await assert.rejects(proxy.ensureRunning(), new RegExp(`port ${port} is in use by something that is not minigate's proxy`));
});

test('a proxy left running by a gateway that died is stopped and replaced by the next gateway', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-orphan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const shared = { port, pidFile: path.join(dir, 'proxy.pid'), logFile: path.join(dir, 'proxy.log') };
  const { pid: orphan } = await whoAnswers((await supervisor(t, shared).ensureRunning()).url);

  const { url } = await supervisor(t, shared).ensureRunning();

  const answer = await whoAnswers(url);
  assert.notEqual(answer.pid, orphan);
  assert.equal(isAlive(orphan), false);
});

test('a recorded pid that now runs something else is never killed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-reused-pid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const other = spawn(process.execPath, [FAKE_PROXY, 'something-else'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => other.kill());
  await waitForPort(port);
  const pidFile = path.join(dir, 'proxy.pid');
  fs.writeFileSync(pidFile, JSON.stringify({ pid: other.pid, command: [process.execPath, FAKE_PROXY, 'serve', '--no-monitor'], port }));
  const proxy = supervisor(t, { port, pidFile });

  await assert.rejects(proxy.ensureRunning(), /is in use by something that is not minigate's proxy/);
  assert.equal(isAlive(other.pid), true);
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port) {
  for (;;) {
    const open = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilMissing(file) {
  while (fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 10));
}
