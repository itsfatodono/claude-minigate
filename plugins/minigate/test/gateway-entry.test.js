'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startFakeUpstream } = require('./support/fake-upstream.js');
const { readJsonl } = require('./support/router.js');

const ENTRY = path.join(__dirname, '..', 'bin', 'minigate.js');

async function startGateway(t, env) {
  const child = spawn(process.execPath, [ENTRY, 'serve'], {
    env: { ...process.env, MINIGATE_ROUTER_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = out.match(/listening on 127\.0\.0\.1:(\d+)/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.once('exit', (code) => reject(new Error(`gateway exited with ${code}: ${out}`)));
  });
}

async function sendClaudeRequest(baseUrl) {
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"model":"claude-sonnet-5","messages":[]}',
  });
  await res.arrayBuffer();
  return res;
}

test('`minigate serve` runs the Router on the port and Anthropic upstream given in the environment', async (t) => {
  const anthropic = await startFakeUpstream();
  t.after(anthropic.close);
  const url = await startGateway(t, { MINIGATE_ANTHROPIC_UPSTREAM: anthropic.url });

  const res = await sendClaudeRequest(url);

  assert.equal(res.status, 200);
  assert.equal(anthropic.requests[0].body.toString('utf8'), '{"model":"claude-sonnet-5","messages":[]}');
  const logFile = path.join(os.homedir(), '.config', 'minigate', 'logs', 'routes.jsonl');
  assert.deepEqual(readJsonl(logFile).map(({ at, ...rest }) => rest), [
    { model: 'claude-sonnet-5', backend: 'anthropic', path: '/v1/messages', result: 200 },
  ]);
});

test('`minigate reconcile` brings CLAUDE_CONFIG_DIR in line with State, the Catalog and the logins', async (t) => {
  const { execFile } = require('node:child_process');
  const proxy = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'opencode-go/glm-5', display_name: 'opencode-go/glm-5 (opencode)' }], has_more: false }));
  });
  t.after(proxy.close);
  const gateway = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, turnedOff: false, proxy: proxy.url }));
  });
  t.after(gateway.close);
  const opencode = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-5', capabilities: { tools: { supported: true } }, modalities: { input: ['text'] } }] }));
  });
  t.after(opencode.close);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-entry-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const configDir = path.join(home, 'minigate');
  const claudeDir = path.join(home, 'claude');
  fs.mkdirSync(path.join(configDir, 'keys'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'keys', 'opencode'), 'oc_sk_test');
  fs.writeFileSync(path.join(configDir, 'state.json'), JSON.stringify({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } }));

  const stdout = await new Promise((resolve, reject) => {
    execFile(process.execPath, [ENTRY, 'reconcile'], {
      env: { ...process.env, MINIGATE_CONFIG_DIR: configDir, CLAUDE_CONFIG_DIR: claudeDir, MINIGATE_ROUTER_PORT: new URL(gateway.url).port, MINIGATE_OPENCODE_BASE_URL: opencode.url },
    }, (error, out, err) => (error ? reject(new Error(`${error.message}\n${err}`)) : resolve(out)));
  });

  assert.match(stdout, /agents 1 written, 0 removed; discovery cache wrote; settings wrote/);
  assert.deepEqual(fs.readdirSync(path.join(claudeDir, 'agents', 'minigate')), ['opencode-glm-5.md']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8')).env.ANTHROPIC_BASE_URL, gateway.url);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(claudeDir, 'cache', 'gateway-models.json'), 'utf8')).models, [
    { id: 'claude-mg-opencode-glm-5[1m]', display_name: 'glm-5 (opencode)' },
  ]);
});

test('MINIGATE_CONFIG_DIR moves minigate\'s files out of ~/.config/minigate', async (t) => {
  const anthropic = await startFakeUpstream();
  t.after(anthropic.close);
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-config-'));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const url = await startGateway(t, { MINIGATE_ANTHROPIC_UPSTREAM: anthropic.url, MINIGATE_CONFIG_DIR: configDir });

  await sendClaudeRequest(url);

  assert.equal(readJsonl(path.join(configDir, 'logs', 'routes.jsonl')).length, 1);
});
