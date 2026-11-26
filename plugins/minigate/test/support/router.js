'use strict';

// A stand-in supervisor answers with the fake proxy's URL; `realProxy` uses the real supervisor instead.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { startRouter } = require('../../lib/router.js');
const { createProxySupervisor } = require('../../lib/proxy-supervisor.js');
const { PROXY_ENV } = require('../../lib/providers.js');
const { startFakeUpstream } = require('./fake-upstream.js');

async function startHarness({ anthropic: respondAnthropic, proxy: respondProxy, opencode: respondOpencode, opencodeModels: respondOpencodeModels, proxySupervisor: givenSupervisor, realProxy = false, routeLogMaxBytes, authTtlMs, learned, relayIdleMs } = {}) {
  const anthropic = await startFakeUpstream(respondAnthropic);
  const proxy = await startFakeUpstream(respondProxy);
  // OpenCode Go under one base URL: its model catalog is `<base>/v1/models`,
  // its Messages endpoint everything under `<base>/anthropic/`.
  const opencode = await startFakeUpstream((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') return (respondOpencodeModels ?? noCatalog)(req, res);
    if (req.url.startsWith('/anthropic/')) return (respondOpencode ?? answerOk)(req, res);
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"type":"error","error":{"type":"not_found","message":"no route"}}');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-router-'));
  const routeLogFile = path.join(dir, 'routes.jsonl');
  const stateFile = path.join(dir, 'state.json');
  const learnedFile = path.join(dir, 'learned.json');
  if (learned !== undefined) fs.writeFileSync(learnedFile, typeof learned === 'string' ? learned : JSON.stringify(learned));
  const keysDir = path.join(dir, 'keys');
  const authFile = path.join(dir, 'proxy-auth.json');
  const grokModelsCache = path.join(dir, 'grok', 'models_cache.json');
  const opencodeCatalogFile = path.join(dir, 'opencode-catalog.json');
  const proxyCalls = [];
  const idleExits = [];
  const proxySupervisor = givenSupervisor ?? (realProxy ? createProxySupervisor({
    command: async () => [process.execPath, path.join(__dirname, 'fake-proxy.js')],
    port: 0,
    env: PROXY_ENV,
    logFile: path.join(dir, 'proxy.log'),
    pidFile: path.join(dir, 'proxy.pid'),
  }) : null);
  const router = await startRouter({
    port: 0,
    anthropicUpstream: anthropic.url,
    proxy: proxySupervisor ?? {
      ensureRunning: async () => { proxyCalls.push('ensureRunning'); return { url: proxy.url }; },
      stop: async () => { proxyCalls.push('stop'); },
    },
    relayIdleMs,
    onIdleExit: () => idleExits.push(Date.now()),
    proxyCommand: async () => [process.execPath, path.join(__dirname, 'fake-proxy-cli.js'), authFile],
    authTtlMs,
    providerSettings: { opencodeBaseUrl: opencode.url, opencodeCatalogFile, grokModelsCache },
    keysDir,
    stateFile,
    learnedFile,
    routeLog: { file: routeLogFile, ...(routeLogMaxBytes ? { maxBytes: routeLogMaxBytes } : {}) },
  });
  return {
    anthropic,
    proxy,
    proxyCalls,
    idleExits,
    opencode,
    // Reads of OpenCode Go's model catalog; the rest of `opencode.requests` are Messages requests.
    opencodeCatalogReads: () => opencode.requests.filter((r) => r.url === '/v1/models').length,
    opencodeMessages: () => opencode.requests.filter((r) => r.url !== '/v1/models'),
    router,
    stateFile,
    learnedFile,
    routeLogFile,
    readLearned: () => JSON.parse(fs.readFileSync(learnedFile, 'utf8')),
    routeLog: () => readJsonl(routeLogFile),
    send: (options) => send(router.url, options),
    // Atomic, as the mod writes it.
    writeState: (state) => {
      fs.writeFileSync(`${stateFile}.tmp`, typeof state === 'string' ? state : JSON.stringify(state));
      fs.renameSync(`${stateFile}.tmp`, stateFile);
    },
    // Exit codes of `auth status`: 0 is logged in.
    setAuth: (codes) => fs.writeFileSync(authFile, JSON.stringify(codes)),
    authCalls: () => (fs.existsSync(`${authFile}.calls`) ? fs.readFileSync(`${authFile}.calls`, 'utf8').split('\n').filter(Boolean) : []),
    writeKey: (provider, key) => {
      fs.mkdirSync(keysDir, { recursive: true });
      fs.writeFileSync(path.join(keysDir, provider), key, { mode: 0o600 });
    },
    // The last good copy of OpenCode Go's list, as an earlier read left it `ageMs` ago.
    writeOpenCodeCatalogCopy: (models, { ageMs = 0 } = {}) => {
      fs.writeFileSync(opencodeCatalogFile, JSON.stringify({ readAt: Date.now() - ageMs, models }));
    },
    // The Grok CLI's own model cache, which minigate only ever reads.
    writeGrokModelsCache: (cache) => {
      fs.mkdirSync(path.dirname(grokModelsCache), { recursive: true });
      fs.writeFileSync(grokModelsCache, JSON.stringify(cache));
    },
    close: async () => {
      await router.close();
      await proxySupervisor?.stop();
      await anthropic.close();
      await proxy.close();
      await opencode.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function noCatalog(_req, res) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"object":"list","data":[]}');
}

function answerOk(_req, res) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"ok":true}');
}

// `headers` is a flat raw-headers array so tests control case, order and duplicates.
function send(baseUrl, { method = 'POST', path: urlPath = '/v1/messages', headers = [], body } = {}) {
  const url = new URL(baseUrl);
  const payload = body == null ? null : Buffer.from(body);
  const rawHeaders = ['Host', url.host, ...headers];
  if (payload) rawHeaders.push('Content-Length', String(payload.length));
  return new Promise((resolve, reject) => {
    // The path goes on the wire verbatim, never resolved against the base URL.
    const options = { hostname: url.hostname, port: url.port, path: urlPath, method, headers: rawHeaders, agent: false };
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        rawHeaders: res.rawHeaders,
        body: Buffer.concat(chunks),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function headerPairs(rawHeaders) {
  const pairs = [];
  for (let i = 0; i < rawHeaders.length; i += 2) pairs.push([rawHeaders[i].toLowerCase(), rawHeaders[i + 1]]);
  return pairs;
}

module.exports = { startHarness, headerPairs, readJsonl };
