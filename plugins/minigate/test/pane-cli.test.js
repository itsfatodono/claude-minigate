'use strict';

// JSON on stdout is the contract with the mod.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { startFakeUpstream } = require('./support/fake-upstream.js');

const { PINNED_PROXY } = require('../lib/proxy-installer.js');

const ENTRY = path.join(__dirname, '..', 'bin', 'minigate.js');
const FAKE_PROXY_CLI = path.join(__dirname, 'support', 'fake-proxy-cli.js');

// `oauth`: exit codes of the fake proxy's `auth status`, 0 is logged in.
// `proxyStartsOnApply`: no proxy listens until the gateway is asked for it, as on a first install.
async function setup(t, { gatewayOff = false, oauth, proxyStartsOnApply = false } = {}) {
  const startProxy = async () => {
    const proxy = await startFakeUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'opencode-go/glm-5', display_name: 'opencode-go/glm-5 (opencode)' }, { id: 'gpt-6.1-sol', display_name: 'gpt-6.1-sol (codex)' }], has_more: false }));
    });
    t.after(proxy.close);
    return proxy;
  };
  let proxy = proxyStartsOnApply ? null : startProxy();
  // The real gateway names its proxy only once that proxy answers.
  const gateway = await startFakeUpstream(async (_req, res) => {
    const answer = gatewayOff ? { ok: true, turnedOff: true } : { ok: true, turnedOff: false, proxy: (await (proxy ??= startProxy())).url };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer));
  });
  t.after(gateway.close);
  const opencode = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-5', capabilities: { tools: { supported: true } }, modalities: { input: ['text'] } }] }));
  });
  t.after(opencode.close);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-pane-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const configDir = path.join(home, 'minigate');
  const claudeDir = path.join(home, 'claude');
  fs.mkdirSync(path.join(configDir, 'keys'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'keys', 'opencode'), 'oc_sk_test');
  fs.writeFileSync(path.join(configDir, 'state.json'), JSON.stringify({ providers: { opencode: { enabled: true } } }));
  const authFile = path.join(home, 'proxy-auth.json');
  if (oauth) {
    fs.writeFileSync(authFile, JSON.stringify(oauth));
    const binary = path.join(configDir, 'proxy', PINNED_PROXY.version, 'claude-code-proxy');
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_PROXY_CLI)} ${JSON.stringify(authFile)} "$@"\n`, { mode: 0o755 });
  }
  const authCalls = () => fs.readFileSync(`${authFile}.calls`, 'utf8').split('\n').filter(Boolean);
  const env = { ...process.env, MINIGATE_CONFIG_DIR: configDir, CLAUDE_CONFIG_DIR: claudeDir, MINIGATE_ROUTER_PORT: new URL(gateway.url).port, MINIGATE_OPENCODE_BASE_URL: opencode.url };
  const runWith = ({ stdin }, ...args) => new Promise((resolve) => {
    const child = execFile(process.execPath, [ENTRY, 'pane', ...args], { env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.end(stdin ?? '');
  });
  const run = (...args) => runWith({}, ...args);
  const keyFile = path.join(configDir, 'keys', 'opencode');
  const stateFile = path.join(configDir, 'state.json');
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const writeState = (state) => fs.writeFileSync(stateFile, JSON.stringify(state));
  const agents = () => fs.readdirSync(path.join(claudeDir, 'agents', 'minigate')).sort();
  const start = (...args) => spawn(process.execPath, [ENTRY, 'pane', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  return { run, runWith, start, claudeDir, configDir, keyFile, gateway, readState, writeState, agents, authCalls, authFile, proxy: () => proxy };
}

function gatewayCalls(gateway) {
  return gateway.requests.map((r) => `${r.method} ${r.url}`);
}

// The pane reaches the proxy only through the gateway, and asks it only for the one running
// (proxy-supervisor.test.js: later callers share it), so the proxy kept running.
function keptProxyRunning(gateway) {
  return gatewayCalls(gateway).every((call) => call === 'POST /_minigate/apply-state');
}

test('`minigate pane view` prints the pane view as JSON', async (t) => {
  const { run } = await setup(t);

  const { code, stdout } = await run('view');

  assert.equal(code, 0);
  const view = JSON.parse(stdout);
  assert.deepEqual(view.providers.find((p) => p.provider === 'opencode'), {
    provider: 'opencode', auth: 'key', enabled: true, login: { status: 'present' },
    models: [{ nativeModel: 'glm-5', id: 'claude-mg-opencode-glm-5[1m]', selected: false, isNew: true }],
  });
  // No proxy binary can be installed here, so the OAuth Providers cannot answer.
  assert.equal(view.providers.find((p) => p.provider === 'codex').login.status, 'error');
});

test('`minigate pane view` opened while the gateway is still starting its proxy waits for it and lists its models', async (t) => {
  const { run, proxy } = await setup(t, { proxyStartsOnApply: true });

  const { code, stdout, stderr } = await run('view');

  assert.equal(code, 0, stderr);
  const view = JSON.parse(stdout);
  assert.equal(view.proxyCatalogError, undefined);
  assert.notEqual(proxy(), null);
  assert.deepEqual((await proxy()).requests.map((r) => `${r.method} ${r.url}`), ['GET /v1/models']);
});

test('`minigate pane select` and `deselect` print the Provider\'s Selected models and reconcile', async (t) => {
  const { run, claudeDir } = await setup(t);
  const agentsDir = path.join(claudeDir, 'agents', 'minigate');

  const selected = await run('select', 'opencode', 'glm-5');

  assert.equal(selected.code, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout), { selected: ['glm-5'] });
  assert.deepEqual(fs.readdirSync(agentsDir), ['opencode-glm-5.md']);

  const deselected = await run('deselect', 'opencode', 'glm-5');

  assert.deepEqual(JSON.parse(deselected.stdout), { selected: [] });
  assert.deepEqual(fs.readdirSync(agentsDir), []);
});

test('a pane command it cannot carry out exits 1 with the reason on stderr', async (t) => {
  const { run } = await setup(t);

  const { code, stdout, stderr } = await run('select', 'codex', 'opus');

  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /codex opus can have no Minigate model id/);
});

test('`minigate pane key` takes the key on stdin, keeps it in a file only its owner reads and enables the Provider, without restarting the proxy', async (t) => {
  const { runWith, keyFile, gateway, readState, writeState } = await setup(t);
  fs.rmSync(path.dirname(keyFile), { recursive: true });
  writeState({ providers: {} });

  const { code, stdout, stderr } = await runWith({ stdin: '  oc_sk_SENTINEL_42\n' }, 'key', 'opencode');

  assert.equal(code, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), { login: { status: 'present' }, enabled: true });
  assert.doesNotMatch(stdout + stderr, /SENTINEL/);
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'oc_sk_SENTINEL_42');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(keyFile)).mode & 0o777, 0o700);
  }
  assert.equal(readState().providers.opencode.enabled, true);
  assert.ok(keptProxyRunning(gateway), gatewayCalls(gateway).join(', '));
});

test('a new key replaces the old one and brings back the Provider\'s Selected models', async (t) => {
  const { runWith, keyFile, claudeDir, writeState } = await setup(t);
  fs.rmSync(keyFile);
  writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });

  await runWith({ stdin: 'oc_sk_first' }, 'key', 'opencode');
  const { code, stderr } = await runWith({ stdin: 'oc_sk_second' }, 'key', 'opencode');

  assert.equal(code, 0, stderr);
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'oc_sk_second');
  assert.deepEqual(fs.readdirSync(path.join(claudeDir, 'agents', 'minigate')), ['opencode-glm-5.md']);
});

test('an empty key, or a key for an OAuth Provider, is refused and nothing is written', async (t) => {
  const { runWith, configDir, keyFile, gateway } = await setup(t);
  fs.rmSync(keyFile);

  const empty = await runWith({ stdin: ' \n' }, 'key', 'opencode');
  const oauth = await runWith({ stdin: 'oc_sk_SENTINEL' }, 'key', 'codex');

  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /the key is empty/);
  assert.equal(oauth.code, 1);
  assert.match(oauth.stderr, /codex logs in without a key/);
  assert.doesNotMatch(oauth.stderr, /SENTINEL/);
  assert.deepEqual(fs.readdirSync(path.join(configDir, 'keys')), []);
  assert.deepEqual(gatewayCalls(gateway), []);
});

const posixOnly = { skip: process.platform === 'win32' && 'the fake proxy binary is a shell script' };
const BOTH_SELECTED = { providers: { opencode: { enabled: true, selected: ['glm-5'] }, codex: { enabled: true, selected: ['gpt-6.1-sol'] } } };

test('Logout of OpenCode Go deletes the key and its models and agents, leaves other Providers alone and does not restart the proxy', posixOnly, async (t) => {
  const { run, keyFile, gateway, readState, writeState, agents } = await setup(t, { oauth: { codex: 0 } });
  writeState(BOTH_SELECTED);
  await run('select', 'opencode', 'glm-5');
  assert.deepEqual(agents(), ['codex-gpt-6.1-sol.md', 'opencode-glm-5.md']);

  const { code, stdout, stderr } = await run('logout', 'opencode');

  assert.equal(code, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), { login: { status: 'absent' } });
  assert.equal(fs.existsSync(keyFile), false);
  assert.deepEqual(readState().providers.opencode.selected, []);
  assert.deepEqual(readState().providers.codex, { enabled: true, selected: ['gpt-6.1-sol'] });
  assert.deepEqual(agents(), ['codex-gpt-6.1-sol.md']);
  assert.ok(keptProxyRunning(gateway), gatewayCalls(gateway).join(', '));
});

test('Logout of an OAuth Provider runs the proxy\'s `auth logout`, removes only that Provider\'s models and agents and does not restart the proxy', posixOnly, async (t) => {
  const { run, keyFile, gateway, writeState, agents, authCalls } = await setup(t, { oauth: { codex: 0 } });
  writeState(BOTH_SELECTED);
  await run('select', 'codex', 'gpt-6.1-sol');

  const { code, stdout, stderr } = await run('logout', 'codex');

  assert.equal(code, 0, stderr);
  assert.equal(JSON.parse(stdout).login.status, 'absent');
  assert.ok(authCalls().includes('codex auth logout'));
  assert.equal(fs.existsSync(keyFile), true);
  assert.deepEqual(agents(), ['opencode-glm-5.md']);
  assert.deepEqual(JSON.parse(stdout), { login: { status: 'absent' } });
  assert.ok(keptProxyRunning(gateway), gatewayCalls(gateway).join(', '));
});

test('Disable keeps the key and removes the models and agents; Enable brings them back without a new key', async (t) => {
  const { run, keyFile, writeState, agents, readState } = await setup(t);
  writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });
  await run('select', 'opencode', 'glm-5');

  const disabled = await run('disable', 'opencode');

  assert.equal(disabled.code, 0, disabled.stderr);
  assert.deepEqual(JSON.parse(disabled.stdout), { enabled: false });
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'oc_sk_test');
  assert.equal(readState().providers.opencode.enabled, false);
  assert.deepEqual(agents(), []);

  const enabled = await run('enable', 'opencode');

  assert.deepEqual(JSON.parse(enabled.stdout), { enabled: true });
  assert.deepEqual(agents(), ['opencode-glm-5.md']);
});

test('a key saved while minigate is turned off is kept for turning on, and nothing is wired or started', async (t) => {
  const { runWith, keyFile, claudeDir, gateway, readState, writeState } = await setup(t, { gatewayOff: true });
  fs.rmSync(keyFile);
  writeState({ turnedOff: true, providers: { opencode: { selected: ['glm-5'] } } });

  const { code, stdout, stderr } = await runWith({ stdin: 'oc_sk_while_off' }, 'key', 'opencode');

  assert.equal(code, 0, stderr);
  assert.equal(JSON.parse(stdout).login.status, 'present');
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'oc_sk_while_off');
  assert.deepEqual(gatewayCalls(gateway), []);
  assert.equal(readState().turnedOff, true);
  assert.equal(fs.existsSync(path.join(claudeDir, 'agents', 'minigate', 'opencode-glm-5.md')), false);
  assert.equal(fs.existsSync(path.join(claudeDir, 'settings.json')) && /ANTHROPIC_BASE_URL/.test(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8')), false);
});

test('`minigate pane login` passes the device flow\'s URL and code through and exits 0 once logged in', posixOnly, async (t) => {
  const { run } = await setup(t, { oauth: { codex: 1 } });

  const login = await run('login', 'codex');

  assert.equal(login.code, 0, login.stderr);
  assert.match(login.stdout, /Visit: https:\/\/auth\.example\.test\/codex\/device\nEnter code: FAKE-12345/);
  const view = JSON.parse((await run('view')).stdout);
  assert.deepEqual(view.providers.find((p) => p.provider === 'codex').login, { status: 'present' });
});

test('`minigate pane login` prints plain lines: no escape sequences or control characters but the newline', posixOnly, async (t) => {
  const { run } = await setup(t, { oauth: { codex: 1 } });

  const login = await run('login', 'codex');

  assert.equal(login.code, 0, login.stderr);
  assert.match(login.stdout, /^Sign in to codex now\nVisit: /);
  assert.doesNotMatch(login.stdout, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
});

test('a `minigate pane login` that does not log in exits 1 with the proxy\'s reason', posixOnly, async (t) => {
  const { run } = await setup(t, { oauth: { codex: 2 } });

  const login = await run('login', 'codex');

  assert.equal(login.code, 1);
  assert.match(login.stderr, /device authorization expired/);
  assert.match(login.stderr, /codex login did not complete: exit 2/);
});

test('stopping `minigate pane login` stops the proxy\'s login flow with it', posixOnly, async (t) => {
  const { start, authFile } = await setup(t, { oauth: { codex: 3 } });
  const login = start('login', 'codex');
  let stderr = '';
  login.stderr.on('data', (chunk) => { stderr += chunk; });
  await new Promise((resolve) => login.stdout.on('data', (chunk) => { if (String(chunk).includes('Enter code')) resolve(); }));
  while (!fs.existsSync(`${authFile}.waiting`)) await new Promise((resolve) => setTimeout(resolve, 10));
  const flow = Number(fs.readFileSync(`${authFile}.waiting`, 'utf8'));

  login.kill('SIGTERM');
  const code = await new Promise((resolve) => login.once('exit', resolve));

  assert.equal(code, 1);
  assert.match(stderr, /codex login did not complete: stopped/);
  assert.throws(() => process.kill(flow, 0), { code: 'ESRCH' });
});
