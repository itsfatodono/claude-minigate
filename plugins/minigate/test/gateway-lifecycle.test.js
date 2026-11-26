'use strict';

// The gateway as Claude Code's SessionStart hook runs it: `minigate start`
// launches a detached `minigate serve`, which runs the installed proxy as its child.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { PINNED_PROXY } = require('../lib/proxy-installer.js');

const ENTRY = path.join(__dirname, '..', 'bin', 'minigate.js');
const FAKE_PROXY = path.join(__dirname, 'support', 'fake-proxy.js');
const FAKE_CLAUDE = path.join(__dirname, 'support', 'fake-claude.js');

// The fake proxy is a `#!/usr/bin/env node` script standing where the
// installer puts the binary; Windows cannot run it that way (ticket 14).
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX shebang' };

async function environment(t) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-config-'));
  const binary = path.join(configDir, 'proxy', PINNED_PROXY.version, 'claude-code-proxy');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.copyFileSync(FAKE_PROXY, binary);
  fs.chmodSync(binary, 0o755);
  const env = {
    ...process.env,
    MINIGATE_CONFIG_DIR: configDir,
    MINIGATE_ROUTER_PORT: String(await freePort()),
    MINIGATE_PROXY_PORT: String(await freePort()),
  };
  const pids = new Set();
  t.after(async () => {
    for (const pid of pids) await terminate(pid);
    fs.rmSync(configDir, { recursive: true, force: true });
  });
  return { env, configDir, routerUrl: `http://127.0.0.1:${env.MINIGATE_ROUTER_PORT}`, proxyUrl: `http://127.0.0.1:${env.MINIGATE_PROXY_PORT}`, pids };
}

function runStart(env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [ENTRY, 'start'], { env, timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

// The mod's way in: `minigate pane <args>`, as the /minigate pane runs it.
function runPane(env, ...args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [ENTRY, 'pane', ...args], { env: { ...env, CLAUDE_CONFIG_DIR: path.join(env.MINIGATE_CONFIG_DIR, 'claude') }, timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

async function health(routerUrl) {
  const res = await fetch(`${routerUrl}/_minigate/health`);
  return res.json();
}

async function proxyAnswer(proxyUrl) {
  const res = await fetch(`${proxyUrl}/v1/messages`, { method: 'POST', body: '{}' });
  return res.json();
}

test('`minigate start` brings the gateway up detached, and the gateway runs the proxy as its child', posixOnly, async (t) => {
  const { env, routerUrl, proxyUrl, pids } = await environment(t);

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  const gateway = await health(routerUrl);
  pids.add(gateway.pid);
  assert.equal(gateway.ok, true);
  const proxy = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(proxy.pid);
  assert.deepEqual(proxy.argv, ['serve', '--no-monitor']);
});

test('a second `minigate start` leaves the running gateway alone', posixOnly, async (t) => {
  const { env, routerUrl, pids } = await environment(t);
  await runStart(env);
  const first = await health(routerUrl);
  pids.add(first.pid);

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal((await health(routerUrl)).pid, first.pid);
});

test('two sessions starting at once end up with one gateway', posixOnly, async (t) => {
  const { env, routerUrl, pids } = await environment(t);

  const results = await Promise.all([runStart(env), runStart(env)]);

  assert.deepEqual(results.map((r) => r.code), [0, 0], results.map((r) => r.stderr).join('\n'));
  const { pid } = await health(routerUrl);
  pids.add(pid);
  const gatewayLog = fs.readFileSync(path.join(env.MINIGATE_CONFIG_DIR, 'logs', 'gateway.log'), 'utf8');
  assert.equal(gatewayLog.match(/router listening/g).length, 1, gatewayLog);
});

test('stopping the gateway stops its proxy', posixOnly, async (t) => {
  const { env, routerUrl, proxyUrl, pids } = await environment(t);
  await runStart(env);
  const gateway = await health(routerUrl);
  const proxy = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(proxy.pid);

  await terminate(gateway.pid);

  await waitFor(async () => assert.equal(isAlive(proxy.pid), false));
});

test('`minigate pane turn-off` stops the proxy and leaves the gateway relaying', posixOnly, async (t) => {
  const { env, routerUrl, proxyUrl, pids } = await environment(t);
  await runStart(env);
  const gateway = await health(routerUrl);
  pids.add(gateway.pid);
  const proxy = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(proxy.pid);

  const result = await runPane(env, 'turn-off');

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { turnedOff: true });
  assert.equal(isAlive(proxy.pid), false);
  assert.equal((await health(routerUrl)).pid, gateway.pid);
});

test('`minigate pane turn-on` brings the relaying gateway back to full mode', posixOnly, async (t) => {
  const { env, routerUrl, proxyUrl, pids } = await environment(t);
  await runStart(env);
  const gateway = await health(routerUrl);
  pids.add(gateway.pid);
  await runPane(env, 'turn-off');

  const turnOn = await runPane(env, 'turn-on');

  assert.equal(turnOn.code, 0, turnOn.stderr);
  assert.equal(JSON.parse(turnOn.stdout).turnedOff, false);
  assert.equal((await health(routerUrl)).pid, gateway.pid);
  // Up by the time turn-on returns: it reconciles against this proxy's Catalog.
  pids.add((await proxyAnswer(proxyUrl)).pid);
});

test('a relaying gateway exits when idle; session start leaves it off until `minigate pane turn-on`', posixOnly, async (t) => {
  const { env: base, routerUrl, proxyUrl, pids } = await environment(t);
  const env = { ...base, MINIGATE_RELAY_IDLE_MS: '300' };
  await runStart(env);
  const gateway = await health(routerUrl);
  pids.add(gateway.pid);
  await runPane(env, 'turn-off');
  await waitFor(async () => assert.equal(isAlive(gateway.pid), false));

  const start = await runStart(env);

  assert.equal(start.code, 0, start.stderr);
  await assert.rejects(health(routerUrl), (error) => error.cause?.code === 'ECONNREFUSED');

  const turnOn = await runPane(env, 'turn-on');

  assert.equal(turnOn.code, 0, turnOn.stderr);
  pids.add((await health(routerUrl)).pid);
  pids.add((await proxyAnswer(proxyUrl)).pid);
});

test('a Selected model goes to the proxy the gateway runs, by the State and key in its config dir', posixOnly, async (t) => {
  const { env, configDir, routerUrl, pids } = await environment(t);
  fs.writeFileSync(path.join(configDir, 'state.json'), JSON.stringify({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'] } } }));
  fs.mkdirSync(path.join(configDir, 'keys'));
  fs.writeFileSync(path.join(configDir, 'keys', 'opencode'), 'oc_sk_test');
  await runStart(env);
  pids.add((await health(routerUrl)).pid);

  const res = await fetch(`${routerUrl}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"claude-mg-opencode-glm-5[1m]","messages":[]}' });
  const answer = await res.json();
  pids.add(answer.pid);

  assert.equal(res.status, 200);
  assert.deepEqual(answer.argv, ['serve', '--no-monitor']);
});

test('the proxy gets the OpenCode Go key from the key file at every start, and only from there', posixOnly, async (t) => {
  const { env, configDir, routerUrl, proxyUrl, pids } = await environment(t);
  const keyFile = path.join(configDir, 'keys', 'opencode');
  fs.mkdirSync(path.dirname(keyFile));
  fs.writeFileSync(keyFile, 'oc_sk_first\n');
  await runStart({ ...env, CCP_OPENCODE_API_KEY: 'from-the-shell', OPENCODE_API_KEY: 'from-the-shell' });
  pids.add((await health(routerUrl)).pid);
  const first = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(first.pid);

  fs.writeFileSync(keyFile, 'oc_sk_second');
  const restarted = await fetch(`${routerUrl}/_minigate/proxy/restart`, { method: 'POST' });
  const second = await proxyAnswer(proxyUrl);
  pids.add(second.pid);
  fs.rmSync(keyFile);
  await fetch(`${routerUrl}/_minigate/proxy/restart`, { method: 'POST' });
  const third = await proxyAnswer(proxyUrl);
  pids.add(third.pid);

  assert.equal(restarted.status, 200);
  assert.equal(first.opencodeKey, 'oc_sk_first');
  assert.equal(second.opencodeKey, 'oc_sk_second');
  assert.equal(third.opencodeKey, null);
});

test('each session start picks up a Claude Code update: the new version\'s pins reach settings.json', posixOnly, async (t) => {
  const { env: base, configDir, routerUrl, pids } = await environment(t);
  const claudeDir = path.join(configDir, 'claude');
  const installed = path.join(configDir, 'installed-claude.json');
  const claudeBin = path.join(configDir, 'claude-bin');
  fs.writeFileSync(claudeBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CLAUDE)} ${JSON.stringify(installed)} "$@"\n`, { mode: 0o755 });
  const env = { ...base, CLAUDE_CONFIG_DIR: claudeDir, MINIGATE_CLAUDE_BIN: claudeBin };
  const opusPin = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8')).env.ANTHROPIC_DEFAULT_OPUS_MODEL;
    } catch {
      return undefined;
    }
  };
  fs.writeFileSync(installed, JSON.stringify({ version: '3.0.0', models: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5', fable: 'claude-fable-1' } }));
  await runStart(env);
  pids.add((await health(routerUrl)).pid);
  await waitFor(async () => assert.equal(opusPin(), 'claude-opus-5-5[1m]'));

  fs.writeFileSync(installed, JSON.stringify({ version: '3.1.0', models: { opus: 'claude-opus-6', sonnet: 'claude-sonnet-5', fable: 'claude-fable-1' } }));
  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  await waitFor(async () => assert.equal(opusPin(), 'claude-opus-6[1m]'));
});

test('`minigate start` refuses a router port held by something that is not minigate', async (t) => {
  const { env, pids } = await environment(t);
  const squatter = net.createServer((socket) => socket.end('HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n'));
  await new Promise((resolve) => squatter.listen(Number(env.MINIGATE_ROUTER_PORT), '127.0.0.1', resolve));
  t.after(() => squatter.close());

  const result = await runStart(env);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, new RegExp(`port ${env.MINIGATE_ROUTER_PORT} is in use by something that is not minigate`));
  assert.equal(pids.size, 0);
});

test('`minigate serve` keeps routing when the proxy cannot be installed', async (t) => {
  const { env, configDir, routerUrl } = await environment(t);
  fs.rmSync(path.join(configDir, 'proxy'), { recursive: true, force: true });
  const child = spawn(process.execPath, [ENTRY, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  await waitFor(() => health(routerUrl));
  await waitFor(async () => assert.match(stderr, /could not start the proxy: could not download http:\/\/127\.0\.0\.1:9\//));

  assert.equal((await health(routerUrl)).ok, true);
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

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function terminate(pid) {
  if (!isAlive(pid)) return;
  process.kill(pid, 'SIGTERM');
  await waitFor(async () => assert.equal(isAlive(pid), false));
}

async function waitFor(probe, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await probe();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
