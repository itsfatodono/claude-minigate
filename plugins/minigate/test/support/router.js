'use strict';

// Seam 1 harness: a real Router on an ephemeral port facing a fake Anthropic
// upstream and a fake proxy, a fake OpenCode Go model catalog and a fake proxy
// CLI for `auth status`, with its own State file, learned.json, key folder and
// Grok model cache, plus a raw HTTP client that sends exact bytes. The stand-in
// supervisor reads the key files at every ensureRunning, as if it restarted
// the proxy each time; `realProxy` runs the fake proxy under the real
// supervisor instead, and `proxySupervisor` replaces the supervisor.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { startRouter } = require('../../lib/router.js');
const { createProxySupervisor } = require('../../lib/proxy-supervisor.js');
const { readProxyKeys } = require('../../lib/provider-auth.js');
const { startFakeUpstream } = require('./fake-upstream.js');

// `learned` is a learned.json the gateway finds when it starts. `relayIdleMs`
// is how long a turned-off gateway waits for a request; its exit is recorded in `idleExits`.
async function startHarness({ anthropic: respondAnthropic, proxy: respondProxy, opencodeModels: respondOpencodeModels, proxySupervisor: givenSupervisor, realProxy = false, routeLogMaxBytes, authTtlMs, learned, relayIdleMs } = {}) {
  const anthropic = await startFakeUpstream(respondAnthropic);
  const proxy = await startFakeUpstream(respondProxy);
  const opencodeModels = await startFakeUpstream(respondOpencodeModels);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-router-'));
  const routeLogFile = path.join(dir, 'routes.jsonl');
  const stateFile = path.join(dir, 'state.json');
  const learnedFile = path.join(dir, 'learned.json');
  if (learned !== undefined) fs.writeFileSync(learnedFile, typeof learned === 'string' ? learned : JSON.stringify(learned));
  const keysDir = path.join(dir, 'keys');
  const authFile = path.join(dir, 'proxy-auth.json');
  const grokModelsCache = path.join(dir, 'grok', 'models_cache.json');
  // What the Router asked of the stand-in proxy supervisor.
  const proxyCalls = [];
  const idleExits = [];
  const proxySupervisor = givenSupervisor ?? (realProxy ? createProxySupervisor({
    command: async () => [process.execPath, path.join(__dirname, 'fake-proxy.js')],
    port: 0,
    launch: () => readProxyKeys(keysDir),
    logFile: path.join(dir, 'proxy.log'),
    pidFile: path.join(dir, 'proxy.pid'),
  }) : null);
  const router = await startRouter({
    port: 0,
    anthropicUpstream: anthropic.url,
    proxy: proxySupervisor ?? {
      ensureRunning: async () => { proxyCalls.push('ensureRunning'); return { url: proxy.url, launch: await readProxyKeys(keysDir) }; },
      stop: async () => { proxyCalls.push('stop'); },
    },
    relayIdleMs,
    onIdleExit: () => idleExits.push(Date.now()),
    proxyCommand: async () => [process.execPath, path.join(__dirname, 'fake-proxy-cli.js'), authFile],
    authTtlMs,
    providerModels: { opencodeModelsUrl: `${opencodeModels.url}/models`, grokModelsCache },
    stateFile,
    learnedFile,
    routeLog: { file: routeLogFile, ...(routeLogMaxBytes ? { maxBytes: routeLogMaxBytes } : {}) },
  });
  return {
    anthropic,
    proxy,
    proxyCalls,
    idleExits,
    opencodeModels,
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
    // Exit codes of `claude-code-proxy <provider> auth status`, e.g. { codex: 0 }.
    setAuth: (codes) => fs.writeFileSync(authFile, JSON.stringify(codes)),
    authCalls: () => (fs.existsSync(`${authFile}.calls`) ? fs.readFileSync(`${authFile}.calls`, 'utf8').split('\n').filter(Boolean) : []),
    writeKey: (provider, key) => {
      fs.mkdirSync(keysDir, { recursive: true });
      fs.writeFileSync(path.join(keysDir, provider), key, { mode: 0o600 });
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
      await opencodeModels.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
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

// Raw headers as [lowercased name, value] pairs, for comparing what arrived.
function headerPairs(rawHeaders) {
  const pairs = [];
  for (let i = 0; i < rawHeaders.length; i += 2) pairs.push([rawHeaders[i].toLowerCase(), rawHeaders[i + 1]]);
  return pairs;
}

module.exports = { startHarness, headerPairs, readJsonl };
