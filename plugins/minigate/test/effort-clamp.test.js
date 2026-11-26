'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startHarness } = require('./support/router.js');

const body = (model, extra = {}) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], ...extra });

const GLM = { providers: { opencode: { enabled: true, selected: ['glm-5.2'] } } };

function catalog(models) {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: models }));
  };
}

const glmEntry = (effort) => ({ id: 'glm-5.2', name: 'GLM 5.2', capabilities: { tools: { supported: true }, reasoning: { supported: true, effort } }, limit: { context: 200000 } });

const SOL = { providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } };

async function codexHarness(t, options) {
  const h = await startHarness(options);
  t.after(h.close);
  h.writeState(SOL);
  h.setAuth({ codex: 0 });
  return h;
}

const sentEffort = (request) => JSON.parse(request.body.toString('utf8')).output_config?.effort;

// An upstream's answer to an effort it will not take: a plain JSON 400,
// even for a streamed request.
function rejecting(isRejected, message) {
  return (req, res) => {
    const effort = sentEffort(req);
    if (effort !== undefined && isRejected(effort)) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: message(effort) } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ effort: effort ?? null }));
  };
}

const stateBytes = (h) => fs.readFileSync(h.stateFile, 'utf8');

async function openCodeHarness(t, options) {
  const h = await startHarness(options);
  t.after(h.close);
  h.writeState(GLM);
  h.writeKey('opencode', 'oc_sk_test-key');
  return h;
}

test('with a table from the provider, an unsupported effort goes out at the next supported level above on the first request', async (t) => {
  const h = await openCodeHarness(t, { opencodeModels: catalog([glmEntry(['high', 'xhigh', 'max'])]) });

  const res = await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'low' } }) });

  assert.equal(res.status, 200);
  assert.equal(h.opencodeMessages().length, 1);
  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), body('glm-5.2', { output_config: { effort: 'high' } }));
  const [entry] = h.routeLog();
  assert.equal(entry.requestedEffort, 'low');
  assert.equal(entry.effort, 'high');
});

test('with a table, an effort above every supported level goes out at the highest one', async (t) => {
  const h = await openCodeHarness(t, { opencodeModels: catalog([glmEntry(['none', 'low', 'medium', 'high'])]) });

  await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'max' } }) });

  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), body('glm-5.2', { output_config: { effort: 'high' } }));
});

test('a supported effort is kept, and a model whose table lists no level gets no effort at all', async (t) => {
  const h = await openCodeHarness(t, { opencodeModels: catalog([glmEntry(['low', 'high']), { id: 'kimi-k3', capabilities: { reasoning: { supported: false } } }]) });
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5.2', 'kimi-k3'] } } });

  await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'low' } }) });
  await h.send({ body: body('claude-mg-opencode-kimi-k3', { output_config: { effort: 'low', format: { type: 'text' } } }) });
  await h.send({ body: body('claude-mg-opencode-kimi-k3', { output_config: { effort: 'low' } }) });

  assert.deepEqual(h.opencodeMessages().map((r) => r.body.toString('utf8')), [
    body('glm-5.2', { output_config: { effort: 'low' } }),
    body('kimi-k3', { output_config: { format: { type: 'text' } } }),
    body('kimi-k3'),
  ]);
  assert.equal(h.opencodeCatalogReads(), 1);
  assert.equal(h.routeLog()[2].effort, undefined);
});

test('with OpenCode Go\'s list unreadable, the levels come from the last good copy', async (t) => {
  const unavailable = (_req, res) => { res.writeHead(503); res.end(); };
  const h = await openCodeHarness(t, { opencodeModels: unavailable });
  h.writeOpenCodeCatalogCopy([glmEntry(['high', 'xhigh', 'max'])], { ageMs: 2 * 60 * 60 * 1000 });

  await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'low' } }) });

  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), body('glm-5.2', { output_config: { effort: 'high' } }));
  assert.equal(h.opencodeCatalogReads(), 1);
});

test('a request that names no effort gets none added', async (t) => {
  const h = await openCodeHarness(t, { opencodeModels: catalog([glmEntry(['high'])]) });

  await h.send({ body: body('claude-mg-opencode-glm-5.2') });

  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), body('glm-5.2'));
  assert.equal(h.routeLog()[0].effort, undefined);
});

test('without a table, an effort the proxy rejects with no levels named is tried one level lower until accepted, and the next request goes out right first time', async (t) => {
  const h = await codexHarness(t, { proxy: rejecting((e) => e === 'max' || e === 'xhigh', (e) => `Invalid output_config.effort: ${e}`) });

  const first = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { stream: true, output_config: { effort: 'max' } }) });

  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(first.body.toString('utf8')), { effort: 'high' });
  assert.deepEqual(h.proxy.requests.map(sentEffort), ['max', 'xhigh', 'high']);
  assert.deepEqual(h.readLearned(), { unsupportedEfforts: { codex: { 'gpt-6.1-sol': ['max', 'xhigh'] } } });

  const second = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { stream: true, output_config: { effort: 'max' } }) });

  assert.equal(second.status, 200);
  assert.deepEqual(h.proxy.requests.slice(3).map(sentEffort), ['high']);
  assert.deepEqual(h.routeLog().map(({ requestedEffort, effort, result }) => ({ requestedEffort, effort, result })), [
    { requestedEffort: 'max', effort: 'high', result: 200 },
    { requestedEffort: 'max', effort: 'high', result: 200 },
  ]);
});

test('what the gateway learns goes to learned.json, next to what it learned before; State stays as the mod wrote it', async (t) => {
  const h = await codexHarness(t, {
    proxy: rejecting((e) => e === 'max', (e) => `Invalid output_config.effort: ${e}`),
    learned: { unsupportedEfforts: { codex: { 'gpt-6-astra': ['low'] }, kimi: { 'kimi-k3': ['none'] } } },
  });
  const before = stateBytes(h);

  await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'max' } }) });

  assert.equal(stateBytes(h), before);
  assert.deepEqual(h.readLearned(), { unsupportedEfforts: { codex: { 'gpt-6-astra': ['low'], 'gpt-6.1-sol': ['max'] }, kimi: { 'kimi-k3': ['none'] } } });
});

test('levels learned before the gateway started are clamped on the first request, with nothing resent', async (t) => {
  const h = await codexHarness(t, {
    proxy: rejecting((e) => e === 'max' || e === 'xhigh', (e) => `Invalid output_config.effort: ${e}`),
    learned: { unsupportedEfforts: { codex: { 'gpt-6.1-sol': ['max', 'xhigh'] } } },
  });

  await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'max' } }) });

  assert.deepEqual(h.proxy.requests.map(sentEffort), ['high']);
});

test('levels learned for an OpenCode Go model under its opencode-go/ name apply to it, and are kept under its bare name', async (t) => {
  const h = await openCodeHarness(t, {
    opencodeModels: catalog([]),
    opencode: rejecting((e) => ['max', 'xhigh', 'high'].includes(e), (e) => `Invalid output_config.effort: ${e}`),
    learned: { unsupportedEfforts: { opencode: { 'opencode-go/glm-5.2': ['max', 'xhigh'], 'glm-5.2': ['max'] } } },
  });

  await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'max' } }) });

  assert.deepEqual(h.opencodeMessages().map(sentEffort), ['high', 'medium']);
  assert.deepEqual(h.readLearned(), { unsupportedEfforts: { opencode: { 'glm-5.2': ['max', 'xhigh', 'high'] } } });
});

test('a learned.json that cannot be read counts as nothing learned and is replaced by what is learned next', async (t) => {
  const h = await codexHarness(t, { proxy: rejecting((e) => e === 'max', (e) => `Invalid output_config.effort: ${e}`), learned: '{not json' });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'max' } }) });

  assert.equal(res.status, 200);
  assert.deepEqual(h.proxy.requests.map(sentEffort), ['max', 'xhigh']);
  assert.deepEqual(h.readLearned(), { unsupportedEfforts: { codex: { 'gpt-6.1-sol': ['max'] } } });
});

test('an error that names the supported levels leads straight to the clamped level with one resend', async (t) => {
  const glmMessage = (e) => `OpenCode Go model glm-5.2 does not support reasoning effort ${e}; use high, xhigh, or max`;
  const h = await openCodeHarness(t, { opencode: rejecting((e) => !['high', 'xhigh', 'max'].includes(e), glmMessage) });

  const res = await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'low' } }) });

  assert.equal(res.status, 200);
  assert.deepEqual(h.opencodeMessages().map(sentEffort), ['low', 'high']);
  assert.deepEqual(new Set(h.readLearned().unsupportedEfforts.opencode['glm-5.2']), new Set(['none', 'minimal', 'low', 'medium']));

  await h.send({ body: body('claude-mg-opencode-glm-5.2', { output_config: { effort: 'medium' } }) });

  assert.deepEqual(h.opencodeMessages().slice(2).map(sentEffort), ['high']);
});

test('without a table, a rejected effort moves up before it moves down, as the clamp does', async (t) => {
  const h = await codexHarness(t, { proxy: rejecting((e) => e === 'medium', (e) => `Invalid output_config.effort: ${e}`) });

  await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'medium' } }) });

  assert.deepEqual(h.proxy.requests.map(sentEffort), ['medium', 'high']);
});

test('when the proxy rejects every level, the request goes out without an effort instead of failing', async (t) => {
  const h = await codexHarness(t, { proxy: rejecting(() => true, (e) => `Invalid output_config.effort: ${e}`) });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'high' } }) });

  assert.equal(res.status, 200);
  assert.deepEqual(h.proxy.requests.map(sentEffort), ['high', 'xhigh', 'max', 'medium', 'low', 'minimal', 'none', undefined]);
  assert.equal(h.routeLog()[0].effort, undefined);
});

test('with the clamp turned off for the Provider, a rejected effort reaches the client as the proxy answered it', async (t) => {
  const h = await codexHarness(t, { proxy: rejecting((e) => e === 'max', (e) => `Invalid output_config.effort: ${e}`) });
  h.writeState({ providers: { codex: { ...SOL.providers.codex, transforms: { clampEffort: false } } } });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'max' } }) });

  assert.equal(res.status, 400);
  assert.deepEqual(h.proxy.requests.map(sentEffort), ['max']);
});

test('any other error from the proxy reaches the client as it came, with nothing resent or learned', async (t) => {
  const error = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON: expected value' } });
  const h = await codexHarness(t, {
    proxy: (_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json', 'request-id': 'req-1' });
      res.end(error);
    },
  });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', { output_config: { effort: 'high' } }) });

  assert.equal(res.status, 400);
  assert.equal(res.body.toString('utf8'), error);
  assert.equal(res.headers['request-id'], 'req-1');
  assert.equal(h.proxy.requests.length, 1);
  assert.deepEqual(JSON.parse(stateBytes(h)), SOL);
  assert.equal(fs.existsSync(h.learnedFile), false);
  assert.deepEqual(h.routeLog().map(({ effort, result }) => ({ effort, result })), [{ effort: 'high', result: 400 }]);
});
