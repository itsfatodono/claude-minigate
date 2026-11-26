'use strict';

// Seam 2 harness: a temp Claude config dir, a State file, a key folder, a fake
// proxy answering `GET /v1/models`, a fake proxy CLI for `auth status` and a
// fake `claude` for the Pin detector.
// `reconcile()` runs the Reconciler over them; tests read the result on disk.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { reconcile, reconcileState, EMPTY_TARGET } = require('../../lib/reconciler.js');
const { createProviderAuth } = require('../../lib/provider-auth.js');
const { startFakeUpstream } = require('./fake-upstream.js');

// The proxy lists every Provider's models whether or not it is logged in.
const PROXY_MODELS = [
  ['gpt-6-astra', 'codex'],
  ['gpt-6.1-sol', 'codex'],
  ['opus', 'codex'],
  ['claude-opus-5-5', 'codex'],
  ['grok-4.7', 'grok'],
  ['kimi-k3', 'kimi'],
  ['glm-5', 'opencode'],
  ['opencode-go/glm-5', 'opencode'],
  ['opencode-go/claude-haiku-5-5', 'opencode'],
];

async function startReconcilerHarness({ models = PROXY_MODELS, routerPort = 18764 } = {}) {
  const routerUrl = `http://127.0.0.1:${routerPort}`;
  let catalog = models;
  const proxy = await startFakeUpstream((req, res) => {
    if (req.method !== 'GET' || req.url !== '/v1/models') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"not_found","message":"no route"}}');
      return;
    }
    const data = catalog.map(([id, provider]) => ({ type: 'model', object: 'model', id, display_name: `${id} (${provider})` }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data, has_more: false }));
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-reconciler-'));
  const claudeDir = path.join(home, '.claude');
  const configDir = path.join(home, '.config', 'minigate');
  const stateFile = path.join(configDir, 'state.json');
  const keysDir = path.join(configDir, 'keys');
  const authFile = path.join(home, 'proxy-auth.json');
  const pinsFile = path.join(configDir, 'pins.json');
  const claudeConfig = path.join(home, 'claude-code.json');
  const claudeCommand = [process.execPath, path.join(__dirname, 'fake-claude.js'), claudeConfig];
  const auth = createProviderAuth({
    proxyCommand: async () => [process.execPath, path.join(__dirname, 'fake-proxy-cli.js'), authFile],
    keysDir,
    ttlMs: 0,
  });
  const agentsDir = path.join(claudeDir, 'agents', 'minigate');
  const settingsFile = path.join(claudeDir, 'settings.json');
  const discoveryFile = path.join(claudeDir, 'cache', 'gateway-models.json');

  return {
    home,
    claudeDir,
    agentsDir,
    settingsFile,
    discoveryFile,
    proxy,
    pinsFile,
    // What reconcileState and the pane's actions take.
    inputs: { stateFile, auth, proxyUrl: proxy.url, claudeDir, routerUrl, pinsFile, claudeCommand },
    reconcile: () => reconcileState({ stateFile, auth, proxyUrl: proxy.url, claudeDir, routerUrl, pinsFile, claudeCommand }),
    turnOff: () => reconcile(EMPTY_TARGET, { claudeDir, routerUrl, pinsFile }),
    // The installed Claude Code: { version, models: { opus: 'claude-opus-5-5', ... } }.
    // Without it, `claude --version` fails as if Claude Code were not installed.
    setClaude: (installed) => fs.writeFileSync(claudeConfig, JSON.stringify(installed)),
    claudeCalls: () => (fs.existsSync(`${claudeConfig}.calls`) ? fs.readFileSync(`${claudeConfig}.calls`, 'utf8').split('\n').filter(Boolean) : []),
    setCatalog: (next) => { catalog = next; },
    writeState: (state) => {
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state));
      fs.renameSync(`${stateFile}.tmp`, stateFile);
    },
    // Exit codes of `claude-code-proxy <provider> auth status`, e.g. { codex: 0 }.
    setAuth: (codes) => fs.writeFileSync(authFile, JSON.stringify(codes)),
    // NO_COLOR and TERM as the last login flow saw them.
    loginEnv: () => JSON.parse(fs.readFileSync(`${authFile}.env`, 'utf8')),
    authCalls: () => (fs.existsSync(`${authFile}.calls`) ? fs.readFileSync(`${authFile}.calls`, 'utf8').split('\n').filter(Boolean) : []),
    writeKey: (provider, key) => {
      fs.mkdirSync(keysDir, { recursive: true });
      fs.writeFileSync(path.join(keysDir, provider), key, { mode: 0o600 });
    },
    agentFiles: () => (fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).sort() : []),
    readAgent: (file) => fs.readFileSync(path.join(agentsDir, file), 'utf8'),
    writeAgent: (file, text) => {
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, file), text);
    },
    readStateFile: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
    readJson: (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
    writeJson: (file, value) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
    },
    close: async () => {
      await proxy.close();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

module.exports = { startReconcilerHarness };
