'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startHarness } = require('./support/router.js');

const GROK = { providers: { grok: { enabled: true, selected: ['grok-4.5'] } } };
// Limit 100000, so the sentry's trigger is 60000.
const GROK_CACHE = { models: { 'grok-4.5': { info: { id: 'grok-4.5', context_window: 100000 } } } };

const session = (id, agent) => ['X-Claude-Code-Session-Id', id, ...(agent ? ['X-Claude-Code-Agent-Id', agent] : []), 'Content-Type', 'application/json'];
const turn = (model, extra = {}) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], ...extra });

function answeringUsage(usage) {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { output_tokens: 5, ...usage } }));
  };
}

async function grokHarness(t, options) {
  const h = await startHarness(options);
  t.after(h.close);
  h.writeState(GROK);
  h.setAuth({ grok: 0 });
  h.writeGrokModelsCache(GROK_CACHE);
  return h;
}

function error(res) {
  const parsed = JSON.parse(res.body.toString('utf8'));
  assert.equal(parsed.type, 'error');
  return parsed.error;
}

test('once the previous turn used more than the limit minus 40000 tokens, the next request gets "Prompt is too long" instead of the provider', async (t) => {
  const h = await grokHarness(t, { proxy: answeringUsage({ input_tokens: 50000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 1 }) });

  const first = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });
  const second = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });

  assert.equal(first.status, 200);
  assert.equal(second.status, 413);
  const refused = error(second);
  assert.equal(refused.type, 'request_too_large');
  assert.match(refused.message, /^Prompt is too long\b.*\(60001 tokens > 60000 tokens\)/);
  assert.equal(h.proxy.requests.length, 1);
});

test('a previous turn at exactly the limit minus 40000 tokens lets the next request through', async (t) => {
  const h = await grokHarness(t, { proxy: answeringUsage({ input_tokens: 60000 }) });

  await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });
  const second = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });

  assert.equal(second.status, 200);
  assert.equal(h.proxy.requests.length, 2);
});

test('the sentry fires once per crossing and again only after the session came back down', async (t) => {
  const usage = [70000, 70000, 10000, 70000];
  const h = await grokHarness(t, { proxy: (req, res) => answeringUsage({ input_tokens: usage.shift() })(req, res) });
  const statuses = [];
  for (let i = 0; i < 6; i += 1) statuses.push((await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') })).status);

  // over -> refused -> let through (still over) -> back down -> over -> refused
  assert.deepEqual(statuses, [200, 413, 200, 200, 200, 413]);
  assert.deepEqual(h.routeLog().map((entry) => entry.result), [200, 'context_sentry', 200, 200, 200, 'context_sentry']);
});

const COMPACTION_SYSTEM = [{ type: 'text', text: 'You are a helpful AI assistant tasked with summarizing conversations.' }];

test('the compaction request is always let through, and its own large usage does not refuse the turn after it', async (t) => {
  const usage = [70000, 70000, 10000];
  const h = await grokHarness(t, { proxy: (req, res) => answeringUsage({ input_tokens: usage.shift() })(req, res) });

  await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });
  const compaction = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5', { stream: true, system: COMPACTION_SYSTEM }) });
  const after = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });

  assert.equal(compaction.status, 200);
  assert.equal(after.status, 413);
  assert.equal(h.proxy.requests.length, 2);
});

function streaming(events) {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // Split mid-event, as a real stream may arrive.
    const text = events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
    res.write(text.slice(0, 37));
    res.end(text.slice(37));
  };
}

test('usage is read from a streamed response, and the stream reaches Claude Code byte for byte', async (t) => {
  const events = [
    { type: 'message_start', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'é ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 30000, cache_read_input_tokens: 30001, output_tokens: 9 } },
    { type: 'message_stop' },
  ];
  const h = await grokHarness(t, { proxy: streaming(events) });

  const first = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5', { stream: true }) });
  const second = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5', { stream: true }) });

  assert.equal(first.body.toString('utf8'), events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
  assert.equal(second.status, 413);
  assert.match(error(second).message, /\(60001 tokens > 60000 tokens\)/);
});

test('another session, another agent of the same session and token counting are never refused for a crossing', async (t) => {
  const h = await grokHarness(t, { proxy: answeringUsage({ input_tokens: 70000 }) });

  await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });
  const otherSession = await h.send({ headers: session('s2'), body: turn('claude-mg-grok-grok-4.5') });
  const subagent = await h.send({ headers: session('s1', 'agent-1'), body: turn('claude-mg-grok-grok-4.5') });
  const counting = await h.send({ path: '/v1/messages/count_tokens', headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });

  assert.deepEqual([otherSession.status, subagent.status, counting.status], [200, 200, 200]);
});

function catalog(models) {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: models }));
  };
}

test('an OpenCode Go model takes its limit from the OpenCode Go catalog, fetched once', async (t) => {
  const h = await startHarness({
    opencode: answeringUsage({ input_tokens: 60001 }),
    opencodeModels: catalog([{ id: 'glm-5', limit: { context: 100000 } }, { id: 'kimi-k3', limit: { context: 300000 } }]),
  });
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });
  h.writeKey('opencode', 'oc-key');

  const statuses = [];
  for (let i = 0; i < 3; i += 1) statuses.push((await h.send({ headers: session('s1'), body: turn('claude-mg-opencode-glm-5') })).status);

  assert.deepEqual(statuses, [200, 413, 200]);
  assert.equal(h.opencodeCatalogReads(), 1);
});

function unavailable(_req, res) {
  res.writeHead(503, { 'content-type': 'application/json' });
  res.end('{"type":"error","error":{"type":"unavailable","message":"down"}}');
}

test('with OpenCode Go\'s list unreadable, an OpenCode Go model takes its limit from the last good copy', async (t) => {
  const h = await startHarness({ opencode: answeringUsage({ input_tokens: 60001 }), opencodeModels: unavailable });
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });
  h.writeKey('opencode', 'oc-key');
  h.writeOpenCodeCatalogCopy([{ id: 'glm-5', limit: { context: 100000 } }], { ageMs: 2 * 60 * 60 * 1000 });

  const statuses = [];
  for (let i = 0; i < 3; i += 1) statuses.push((await h.send({ headers: session('s1'), body: turn('claude-mg-opencode-glm-5') })).status);

  assert.deepEqual(statuses, [200, 413, 200]);
  assert.equal(h.opencodeCatalogReads(), 1);
});

test('a copy of OpenCode Go\'s list read within the hour is the one source of the limit; OpenCode Go is not asked', async (t) => {
  const h = await startHarness({
    opencode: answeringUsage({ input_tokens: 60001 }),
    opencodeModels: catalog([{ id: 'glm-5', limit: { context: 1000000 } }]),
  });
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });
  h.writeKey('opencode', 'oc-key');
  h.writeOpenCodeCatalogCopy([{ id: 'glm-5', limit: { context: 100000 } }], { ageMs: 59 * 60 * 1000 });

  const statuses = [];
  for (let i = 0; i < 2; i += 1) statuses.push((await h.send({ headers: session('s1'), body: turn('claude-mg-opencode-glm-5') })).status);

  assert.deepEqual(statuses, [200, 413]);
  assert.equal(h.opencodeCatalogReads(), 0);
});

test('a model whose Provider reports no limit is never refused by the sentry', async (t) => {
  const h = await startHarness({ proxy: answeringUsage({ input_tokens: 5000000 }) });
  t.after(h.close);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, grok: { enabled: true, selected: ['grok-9'] } } });
  h.setAuth({ codex: 0, grok: 0 });
  h.writeGrokModelsCache(GROK_CACHE);

  const statuses = [];
  for (const model of ['claude-mg-codex-gpt-6.1-sol', 'claude-mg-codex-gpt-6.1-sol', 'claude-mg-grok-grok-9', 'claude-mg-grok-grok-9']) {
    statuses.push((await h.send({ headers: session('s1'), body: turn(model) })).status);
  }

  assert.deepEqual(statuses, [200, 200, 200, 200]);
});

function failing(status, type, message) {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  };
}

// Each as the pinned proxy (0.1.49) reports its Provider's overflow, OpenCode Go's as OpenCode Go sends it.
const GENUINE_OVERFLOWS = [
  { provider: 'codex', native: 'gpt-6.1-sol', status: 413, type: 'request_too_large', message: 'Your input exceeds the context window of this model.' },
  { provider: 'kimi', native: 'kimi-k3', status: 502, type: 'api_error', message: 'Invalid request: Your request exceeded model token limit: 262144' },
  { provider: 'grok', native: 'grok-4.5', status: 502, type: 'api_error', message: "This model's maximum prompt length is 100000 but the request contains 100100 tokens." },
  { provider: 'cursor', native: 'composer-3', status: 502, type: 'api_error', message: 'context length exceeded' },
  { provider: 'opencode', native: 'glm-5', status: 400, type: 'invalid_request_error', message: "This model's maximum context length is 202752 tokens." },
];

for (const overflow of GENUINE_OVERFLOWS) {
  test(`a genuine ${overflow.provider} overflow reaches Claude Code as "Prompt is too long"`, async (t) => {
    const answer = failing(overflow.status, overflow.type, overflow.message);
    const h = await startHarness({ proxy: answer, opencode: answer });
    t.after(h.close);
    h.writeState({ providers: { [overflow.provider]: { enabled: true, selected: [overflow.native] } } });
    h.setAuth({ [overflow.provider]: 0 });
    h.writeKey('opencode', 'oc-key');
    const model = `claude-mg-${overflow.provider}-${overflow.native}`;

    const res = await h.send({ headers: session('s1'), body: turn(model) });

    assert.equal(res.status, 413);
    const normalized = error(res);
    assert.equal(normalized.type, 'request_too_large');
    assert.match(normalized.message, /^Prompt is too long\b/);
    assert.ok(normalized.message.includes(overflow.message), normalized.message);
    const [entry] = h.routeLog();
    assert.equal(entry.result, 413);
    assert.equal(entry.upstreamStatus, overflow.status);
    assert.equal(entry.contextOverflow, true);
  });
}

test('a normalized overflow names the limit when the Provider reports one', async (t) => {
  const h = await grokHarness(t, { proxy: failing(502, 'api_error', 'prompt token count exceeds the context window') });

  const res = await h.send({ headers: session('s1'), body: turn('claude-mg-grok-grok-4.5') });

  assert.equal(error(res).message, 'Prompt is too long for the grok context window; compact and retry. (limit 100000 tokens) grok said: prompt token count exceeds the context window');
});

test('a provider error that is not an overflow reaches Claude Code unchanged', async (t) => {
  const cases = [
    { provider: 'kimi', native: 'kimi-k3', status: 502, type: 'api_error', message: 'upstream overloaded' },
    { provider: 'codex', native: 'gpt-6.1-sol', status: 400, type: 'invalid_request_error', message: 'Invalid output_config.effort: extreme' },
    { provider: 'opencode', native: 'glm-5', status: 429, type: 'rate_limit_error', message: 'token limit per minute reached' },
  ];
  for (const failure of cases) {
    const payload = JSON.stringify({ type: 'error', error: { type: failure.type, message: failure.message } });
    const answer = (_req, res) => { res.writeHead(failure.status, { 'content-type': 'application/json', 'retry-after': '5' }); res.end(payload); };
    const h = await startHarness({ proxy: answer, opencode: answer });
    h.writeState({ providers: { [failure.provider]: { enabled: true, selected: [failure.native] } } });
    h.setAuth({ [failure.provider]: 0 });
    h.writeKey('opencode', 'oc-key');

    const res = await h.send({ headers: session('s1'), body: turn(`claude-mg-${failure.provider}-${failure.native}`) });
    await h.close();

    assert.equal(res.status, failure.status);
    assert.equal(res.body.toString('utf8'), payload);
    assert.equal(res.headers['retry-after'], '5');
  }
});

test('Claude models are untouched: never refused for a crossing, and their overflow errors pass as sent', async (t) => {
  const tooLong = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } });
  let calls = 0;
  const h = await startHarness({
    anthropic: (_req, res) => {
      calls += 1;
      if (calls < 3) answeringUsage({ input_tokens: 5000000 })(_req, res);
      else { res.writeHead(400, { 'content-type': 'application/json' }); res.end(tooLong); }
    },
  });
  t.after(h.close);
  h.writeGrokModelsCache({ models: { 'claude-opus-5': { info: { context_window: 100000 } } } });

  const statuses = [];
  for (let i = 0; i < 2; i += 1) statuses.push((await h.send({ headers: session('s1'), body: turn('claude-opus-5') })).status);
  const overflow = await h.send({ headers: session('s1'), body: turn('claude-opus-5') });

  assert.deepEqual(statuses, [200, 200]);
  assert.equal(overflow.status, 400);
  assert.equal(overflow.body.toString('utf8'), tooLong);
  assert.equal(h.proxy.requests.length, 0);
});
