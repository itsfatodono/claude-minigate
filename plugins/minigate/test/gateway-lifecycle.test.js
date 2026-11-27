'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { PINNED_PROXY } = require('../lib/proxy-installer.js');
const { CODE_DIRS } = require('../lib/code-identity.js');
const { startFakeUpstream } = require('./support/fake-upstream.js');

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
  // The Reconciler a start spawns reads OpenCode Go's catalog.
  const opencode = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"object":"list","data":[]}');
  });
  t.after(opencode.close);
  const env = {
    ...process.env,
    MINIGATE_CONFIG_DIR: configDir,
    MINIGATE_OPENCODE_BASE_URL: opencode.url,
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

function runStart(env, entry = ENTRY) {
  return new Promise((resolve) => {
    execFile(process.execPath, [entry, 'start'], { env, timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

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

test('a session start replaces a gateway that runs other code, and the new one runs its own proxy', posixOnly, async (t) => {
  const { env, routerUrl, proxyUrl, pids } = await environment(t);
  const otherEntry = pluginCopy(t, (root) => fs.appendFileSync(path.join(root, 'lib', 'router.js'), '\n// changed\n'));
  await runStart(env, otherEntry);
  const old = await health(routerUrl);
  pids.add(old.pid);
  const oldProxy = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(oldProxy.pid);

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /restarted/);
  assert.equal(isAlive(old.pid), false);
  const current = await health(routerUrl);
  pids.add(current.pid);
  assert.notEqual(current.pid, old.pid);
  const proxy = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(proxy.pid);
  assert.notEqual(proxy.pid, oldProxy.pid);

  const again = await runStart(env);

  assert.equal(again.code, 0, again.stderr);
  assert.equal((await health(routerUrl)).pid, current.pid);
});

test('a session still open from before an update leaves the newer gateway alone', posixOnly, async (t) => {
  const { env, routerUrl, pids } = await environment(t);
  const newerEntry = pluginCopy(t, (root) => {
    const manifest = path.join(root, '.claude-plugin', 'plugin.json');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version: '999.0.0' }));
  });
  await runStart(env, newerEntry);
  const newer = await health(routerUrl);
  pids.add(newer.pid);

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal((await health(routerUrl)).pid, newer.pid);
});

test('a session start replaces a gateway from before gateways reported their code', posixOnly, async (t) => {
  const { env, routerUrl, pids } = await environment(t);
  const old = await oldGateway(t, env.MINIGATE_ROUTER_PORT);

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(isAlive(old.pid), false);
  const current = await health(routerUrl);
  pids.add(current.pid);
  assert.notEqual(current.pid, old.pid);
});

test('a gateway running other code that ignores SIGTERM is killed and replaced', posixOnly, async (t) => {
  const { env, routerUrl, pids } = await environment(t);
  const old = await oldGateway(t, env.MINIGATE_ROUTER_PORT, { ignoreSigterm: true });

  const result = await runStart(env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(isAlive(old.pid), false);
  pids.add((await health(routerUrl)).pid);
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

test('an OpenCode Go model goes to the configured OpenCode Go with the key in the gateway\'s config dir', posixOnly, async (t) => {
  const opencode = await startFakeUpstream();
  t.after(opencode.close);
  const { env, configDir, routerUrl, pids } = await environment(t);
  fs.writeFileSync(path.join(configDir, 'state.json'), JSON.stringify({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } }));
  fs.mkdirSync(path.join(configDir, 'keys'));
  fs.writeFileSync(path.join(configDir, 'keys', 'opencode'), 'oc_sk_test');
  await runStart({ ...env, MINIGATE_OPENCODE_BASE_URL: `${opencode.url}/inference/go` });
  pids.add((await health(routerUrl)).pid);

  const res = await fetch(`${routerUrl}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"claude-mg-opencode-glm-5[1m]","messages":[]}' });

  assert.equal(res.status, 200);
  const [got] = opencode.requests.filter((r) => r.url.includes('/anthropic/'));
  assert.equal(got.url, '/inference/go/anthropic/v1/messages');
  assert.equal(got.headers.authorization, 'Bearer oc_sk_test');
  assert.equal(JSON.parse(got.body).model, 'glm-5');
});

test('the proxy never gets an OpenCode Go key, neither from the key file nor from the gateway\'s environment', posixOnly, async (t) => {
  const { env, configDir, routerUrl, proxyUrl, pids } = await environment(t);
  const keyFile = path.join(configDir, 'keys', 'opencode');
  fs.mkdirSync(path.dirname(keyFile));
  fs.writeFileSync(keyFile, 'oc_sk_test\n');
  await runStart({ ...env, CCP_OPENCODE_API_KEY: 'from-the-shell', OPENCODE_API_KEY: 'from-the-shell' });
  pids.add((await health(routerUrl)).pid);
  const answer = await waitFor(() => proxyAnswer(proxyUrl));
  pids.add(answer.pid);

  assert.deepEqual(answer.opencodeKeys, []);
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

// The plugin as another install or an older checkout would have it; returns its entry.
function pluginCopy(t, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-plugin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of CODE_DIRS) fs.cpSync(path.join(__dirname, '..', dir), path.join(root, dir), { recursive: true });
  change(root);
  return path.join(root, 'bin', 'minigate.js');
}

// A gateway as minigate ran it before its health answer carried its code.
async function oldGateway(t, port, { ignoreSigterm = false } = {}) {
  const script = `
    ${ignoreSigterm ? "process.on('SIGTERM', () => {});" : ''}
    require('node:http').createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'minigate', pid: process.pid }));
    }).listen(${Number(port)}, '127.0.0.1', () => console.log('up'));`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', (code) => reject(new Error(`the old gateway exited with ${code}`)));
  });
  return { pid: child.pid };
}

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
