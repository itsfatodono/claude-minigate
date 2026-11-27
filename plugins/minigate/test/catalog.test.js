'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readCatalog, CatalogUnavailableError } = require('../lib/catalog.js');
const { createOpenCodeCatalog } = require('../lib/opencode-catalog.js');
const { startFakeUpstream } = require('./support/fake-upstream.js');

async function fakeList(t, data) {
  const server = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data, has_more: false }));
  });
  t.after(server.close);
  return server;
}

function openCodeCatalog(t, server) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return createOpenCodeCatalog({ opencodeBaseUrl: server.url, opencodeCatalogFile: path.join(dir, 'opencode-catalog.json') });
}

const model = (id, provider) => ({ type: 'model', object: 'model', id, display_name: `${id} (${provider})` });
const openCodeModel = (id) => ({ id, object: 'model', capabilities: { tools: { supported: true } }, modalities: { input: ['text'] } });

test('the Catalog takes the Provider from display_name, drops Claude-family entries and marks unseen models as new', async (t) => {
  const proxy = await fakeList(t, [
    model('gpt-6-astra', 'codex'),
    model('gpt-6.1-sol', 'codex'),
    model('sonnet', 'codex'),
    model('claude-opus-5-5', 'codex'),
    model('cursor-agent', 'cursor'),
    model('opencode-go/glm-5', 'opencode'),
    model('mystery-1', 'openrouter'),
    { id: 'no-display-name' },
  ]);
  const opencode = await fakeList(t, [openCodeModel('kimi-k3')]);
  const state = { providers: { codex: { enabled: true, selected: [], seen: ['gpt-6.1-sol'] } } };

  const catalog = await readCatalog({ runningProxyUrl: async () => proxy.url, opencodeCatalog: openCodeCatalog(t, opencode), state });

  assert.deepEqual(catalog.degraded, {});
  assert.deepEqual(catalog.models, [
    { provider: 'codex', nativeModel: 'gpt-6-astra', id: 'claude-mg-codex-gpt-6-astra[1m]', isNew: true },
    { provider: 'codex', nativeModel: 'gpt-6.1-sol', id: 'claude-mg-codex-gpt-6.1-sol[1m]', isNew: false },
    { provider: 'cursor', nativeModel: 'cursor-agent', id: 'claude-mg-cursor-cursor-agent[1m]', isNew: true },
    { provider: 'opencode', nativeModel: 'kimi-k3', id: 'claude-mg-opencode-kimi-k3[1m]', isNew: true },
  ]);
  assert.deepEqual(proxy.requests.map((req) => `${req.method} ${req.url}`), ['GET /v1/models']);
  assert.deepEqual(opencode.requests.map((req) => `${req.method} ${req.url}`), ['GET /v1/models']);
});

test('a proxy that does not answer is reported, not read as an empty Catalog', async (t) => {
  const opencode = await fakeList(t, [openCodeModel('kimi-k3')]);

  await assert.rejects(readCatalog({ runningProxyUrl: async () => 'http://127.0.0.1:9', opencodeCatalog: openCodeCatalog(t, opencode), state: { providers: {} } }), CatalogUnavailableError);
});

test('the Catalog is read from the proxy only once it runs, not from a port that is not yet listening', async (t) => {
  const proxy = await fakeList(t, [model('gpt-6-astra', 'codex')]);
  const opencode = await fakeList(t, []);
  let started;
  const starting = new Promise((resolve) => { started = resolve; });

  const reading = readCatalog({ runningProxyUrl: () => starting, opencodeCatalog: openCodeCatalog(t, opencode), state: { providers: {} } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(proxy.requests, []);
  started(proxy.url);

  assert.deepEqual((await reading).models.map((m) => m.nativeModel), ['gpt-6-astra']);
});

test('a proxy the gateway cannot give is reported with the gateway\'s reason', async (t) => {
  const opencode = await fakeList(t, []);

  await assert.rejects(
    readCatalog({ runningProxyUrl: async () => { throw new Error('minigate is turned off, so it runs no proxy'); }, opencodeCatalog: openCodeCatalog(t, opencode), state: { providers: {} } }),
    (error) => error instanceof CatalogUnavailableError && /turned off/.test(error.message),
  );
});
