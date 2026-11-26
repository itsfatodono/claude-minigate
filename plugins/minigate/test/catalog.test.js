'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readCatalog, CatalogUnavailableError } = require('../lib/catalog.js');
const { startFakeUpstream } = require('./support/fake-upstream.js');

async function fakeProxy(t, data) {
  const proxy = await startFakeUpstream((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data, has_more: false }));
  });
  t.after(proxy.close);
  return proxy;
}

const model = (id, provider) => ({ type: 'model', object: 'model', id, display_name: `${id} (${provider})` });

test('the Catalog takes the Provider from display_name, drops Claude-family entries and marks unseen models as new', async (t) => {
  const proxy = await fakeProxy(t, [
    model('gpt-6-astra', 'codex'),
    model('gpt-6.1-sol', 'codex'),
    model('sonnet', 'codex'),
    model('claude-opus-5-5', 'codex'),
    model('cursor-agent', 'cursor'),
    model('glm-5', 'opencode'),
    model('opencode-go/glm-5', 'opencode'),
    model('opencode-go/claude-haiku-5-5', 'opencode'),
    model('mystery-1', 'openrouter'),
    { id: 'no-display-name' },
  ]);
  const state = { providers: { codex: { enabled: true, selected: [], seen: ['gpt-6.1-sol'] } } };

  const catalog = await readCatalog({ proxyUrl: proxy.url, state });

  assert.deepEqual(catalog, [
    { provider: 'codex', nativeModel: 'gpt-6-astra', id: 'claude-mg-codex-gpt-6-astra[1m]', isNew: true },
    { provider: 'codex', nativeModel: 'gpt-6.1-sol', id: 'claude-mg-codex-gpt-6.1-sol[1m]', isNew: false },
    { provider: 'cursor', nativeModel: 'cursor-agent', id: 'claude-mg-cursor-cursor-agent[1m]', isNew: true },
    { provider: 'opencode', nativeModel: 'opencode-go/glm-5', id: 'claude-mg-opencode-glm-5[1m]', isNew: true },
  ]);
  assert.deepEqual(proxy.requests.map((req) => `${req.method} ${req.url}`), ['GET /v1/models']);
});

test('a proxy that does not answer is reported, not read as an empty Catalog', async () => {
  await assert.rejects(readCatalog({ proxyUrl: 'http://127.0.0.1:9', state: { providers: {} } }), CatalogUnavailableError);
});
