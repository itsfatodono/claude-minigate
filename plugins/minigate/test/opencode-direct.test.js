'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startHarness, headerPairs } = require('./support/router.js');
const { version } = require('../.claude-plugin/plugin.json');

const body = (model, extra = {}) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], ...extra });

const KIMI = { providers: { opencode: { enabled: true, selected: ['kimi-k3'] } } };

async function openCodeHarness(t, options) {
  const h = await startHarness(options);
  t.after(h.close);
  h.writeState(KIMI);
  h.writeKey('opencode', 'oc_sk_test-key');
  return h;
}

test('an OpenCode Go request reaches OpenCode Go under its OpenCode Go name, and the proxy is never asked to start', async (t) => {
  const h = await openCodeHarness(t);

  const res = await h.send({ path: '/v1/messages?beta=true', headers: ['Content-Type', 'application/json'], body: body('claude-mg-opencode-kimi-k3[1m]') });

  assert.equal(res.status, 200);
  assert.equal(res.body.toString('utf8'), '{"ok":true}');
  const [got] = h.opencodeMessages();
  assert.equal(got.method, 'POST');
  assert.equal(got.url, '/anthropic/v1/messages?beta=true');
  assert.equal(got.body.toString('utf8'), body('kimi-k3'));
  assert.equal(got.headers['content-length'], String(got.body.length));
  assert.equal(h.proxy.requests.length, 0);
  assert.deepEqual(h.proxyCalls, []);
  assert.equal(h.anthropic.requests.length, 0);
});

const CLAUDE_CODE_HEADERS = [
  'Authorization', 'Bearer sk-ant-oat-secret',
  'x-api-key', 'sk-ant-api-secret',
  'Cookie', 'session=secret',
  'Accept', 'application/json',
  'anthropic-version', '2023-06-01',
  'anthropic-beta', 'interleaved-thinking-2025-05-14',
  'X-Claude-Code-Session-Id', '7a0c1f4e-session',
  'X-Claude-Code-Agent-Id', 'agent-1',
  'x-claude-code-anything', 'else',
  'X-App', 'cli',
  'User-Agent', 'claude-cli/3.0.0',
  'Content-Type', 'application/json',
];

const arrivedHeaders = (got) => headerPairs(got.rawHeaders).filter(([name]) => !['host', 'content-length', 'connection'].includes(name));

test('OpenCode Go receives only the Messages protocol headers, the key, its session and minigate\'s user agent', async (t) => {
  const h = await openCodeHarness(t);

  await h.send({ headers: CLAUDE_CODE_HEADERS, body: body('claude-mg-opencode-kimi-k3') });

  const arrived = arrivedHeaders(h.opencodeMessages()[0]);
  const session = arrived.find(([name]) => name === 'x-opencode-session')?.[1];
  assert.match(session, /^ses_[0-9a-f]{32}$/);
  assert.deepEqual(arrived, [
    ['accept', 'application/json'],
    ['anthropic-version', '2023-06-01'],
    ['anthropic-beta', 'interleaved-thinking-2025-05-14'],
    ['content-type', 'application/json'],
    ['authorization', 'Bearer oc_sk_test-key'],
    ['x-opencode-session', session],
    ['user-agent', `minigate/${version}`],
  ]);
});

test('a request without content-type or anthropic-version gets the defaults', async (t) => {
  const h = await openCodeHarness(t);

  await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  const arrived = arrivedHeaders(h.opencodeMessages()[0]);
  assert.deepEqual(arrived.slice(0, 2), [['content-type', 'application/json'], ['anthropic-version', '2023-06-01']]);
});

const sessionOf = (got) => got.headers['x-opencode-session'];
const as = (sessionId, agentId) => [
  ...(sessionId ? ['X-Claude-Code-Session-Id', sessionId] : []),
  ...(agentId ? ['X-Claude-Code-Agent-Id', agentId] : []),
];

test('each Claude Code session and agent keeps an OpenCode Go session of its own', async (t) => {
  const h = await openCodeHarness(t);

  for (const headers of [as('s1'), as('s1'), as('s1', 'a1'), as('s1', 'a1'), as('s1', 'a2'), as('s2')]) {
    await h.send({ headers, body: body('claude-mg-opencode-kimi-k3') });
  }

  const [main, mainAgain, sub1, sub1Again, sub2, other] = h.opencodeMessages().map(sessionOf);
  assert.equal(main, mainAgain);
  assert.equal(sub1, sub1Again);
  assert.equal(new Set([main, sub1, sub2, other]).size, 4);
  for (const session of [main, sub1, sub2, other]) assert.match(session, /^ses_[0-9a-f]{32}$/);
});

test('requests without a session id share one valid OpenCode Go session for the gateway\'s lifetime', async (t) => {
  const h = await openCodeHarness(t);

  await h.send({ body: body('claude-mg-opencode-kimi-k3') });
  await h.send({ body: body('claude-mg-opencode-kimi-k3') });
  await h.send({ headers: as('s1'), body: body('claude-mg-opencode-kimi-k3') });

  const [first, second, withSession] = h.opencodeMessages().map(sessionOf);
  assert.match(first, /^ses_[0-9a-f]{32}$/);
  assert.equal(first, second);
  assert.notEqual(first, withSession);
});

test('token counting is answered by OpenCode Go', async (t) => {
  const h = await openCodeHarness(t, {
    opencode: (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(req.url === '/anthropic/v1/messages/count_tokens' ? '{"input_tokens":42}' : '{"wrong":"path"}');
    },
  });

  const res = await h.send({ path: '/v1/messages/count_tokens', body: JSON.stringify({ model: 'claude-mg-opencode-kimi-k3', messages: [{ role: 'user', content: 'hi' }] }) });

  assert.equal(res.status, 200);
  assert.equal(res.body.toString('utf8'), '{"input_tokens":42}');
  assert.equal(JSON.parse(h.opencodeMessages()[0].body).model, 'kimi-k3');
  assert.equal(h.proxy.requests.length, 0);
  assert.equal(h.routeLog().at(-1).path, '/v1/messages/count_tokens');
});

function failing(status, type, message) {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  };
}

test('OpenCode Go\'s error answers reach Claude Code with status and body unchanged', async (t) => {
  for (const [status, type, message] of [
    [400, 'invalid_request_error', 'Model gemini-3-pro isn\'t included in OpenCode Go'],
    [401, 'authentication_error', 'Invalid API key'],
    [429, 'rate_limit_error', 'token limit per minute reached'],
  ]) {
    const h = await openCodeHarness(t, { opencode: failing(status, type, message) });

    const res = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

    assert.equal(res.status, status);
    assert.equal(res.body.toString('utf8'), JSON.stringify({ type: 'error', error: { type, message } }));
    assert.equal(h.routeLog().at(-1).result, status);
  }
});

test('an OpenCode Go overflow becomes Claude Code\'s "Prompt is too long"', async (t) => {
  const h = await openCodeHarness(t, { opencode: failing(400, 'invalid_request_error', "This model's maximum context length is 202752 tokens.") });

  const res = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(res.status, 413);
  const { error } = JSON.parse(res.body);
  assert.equal(error.type, 'request_too_large');
  assert.match(error.message, /^Prompt is too long\b/);
  assert.deepEqual(h.routeLog().at(-1), { ...h.routeLog().at(-1), backend: 'opencode', result: 413, upstreamStatus: 400, contextOverflow: true });
});

test('OpenCode Go out of reach is minigate\'s own 502 API error', async (t) => {
  const h = await openCodeHarness(t);
  await h.opencode.close();

  const res = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(res.status, 502);
  const { error } = JSON.parse(res.body);
  assert.equal(error.type, 'api_error');
  assert.match(error.message, /^minigate could not reach OpenCode Go: ECONNREFUSED/);
  assert.equal(h.routeLog().at(-1).result, 'upstream_unreachable');
  assert.equal(h.proxy.requests.length, 0);
});

test('a streamed answer reaches Claude Code as OpenCode Go sent it', async (t) => {
  const events = ['event: message_start\ndata: {"type":"message_start"}\n\n', 'event: message_stop\ndata: {"type":"message_stop"}\n\n'];
  const h = await openCodeHarness(t, {
    opencode: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(events[0]);
      setTimeout(() => res.end(events[1]), 20);
    },
  });

  const res = await h.send({ body: body('claude-mg-opencode-kimi-k3', { stream: true }) });

  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream');
  assert.equal(res.body.toString('utf8'), events.join(''));
});

test('the route log records an OpenCode Go request under the opencode backend', async (t) => {
  const h = await openCodeHarness(t);

  await h.send({ body: body('claude-mg-opencode-kimi-k3[1m]') });

  const { at, ...entry } = h.routeLog().at(-1);
  assert.ok(at);
  assert.deepEqual(entry, { model: 'claude-mg-opencode-kimi-k3[1m]', provider: 'opencode', nativeModel: 'kimi-k3', path: '/v1/messages', backend: 'opencode', result: 200 });
});

test('OpenCode Go models that are not Selected, disabled or logged out are refused and reach nothing', async (t) => {
  const h = await openCodeHarness(t);

  const notSelected = await h.send({ body: body('claude-mg-opencode-glm-5') });
  h.writeState({ providers: { opencode: { enabled: false, selected: ['kimi-k3'] } } });
  const disabled = await h.send({ body: body('claude-mg-opencode-kimi-k3') });
  h.writeState(KIMI);
  h.writeKey('opencode', '  \n');
  const loggedOut = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  const messages = [notSelected, disabled, loggedOut].map((res) => {
    assert.equal(res.status, 400);
    return JSON.parse(res.body).error.message;
  });
  assert.match(messages[0], /glm-5 from opencode is not a Selected model/);
  assert.match(messages[1], /the opencode provider is disabled/);
  assert.match(messages[2], /not logged in to opencode/);
  assert.equal(h.opencodeMessages().length, 0);
  assert.equal(h.proxy.requests.length, 0);
  assert.deepEqual(h.proxyCalls, []);
  assert.deepEqual(h.routeLog().map((entry) => entry.result), ['not_selected', 'provider_disabled', 'not_logged_in']);
  assert.deepEqual(h.authCalls(), []);
});

test('a model Selected under its opencode-go/ name is admitted, and the gateway leaves State as it was', async (t) => {
  const h = await openCodeHarness(t);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/kimi-k3'] } } });
  const before = fs.readFileSync(h.stateFile, 'utf8');

  const res = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(res.status, 200);
  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), body('kimi-k3'));
  assert.equal(fs.readFileSync(h.stateFile, 'utf8'), before);
});

test('a key saved while the gateway runs counts at once, without restarting the proxy', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(KIMI);

  const before = await h.send({ body: body('claude-mg-opencode-kimi-k3') });
  h.writeKey('opencode', 'oc_sk_later');
  const after = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(before.status, 400);
  assert.equal(after.status, 200);
  assert.equal(h.opencodeMessages()[0].headers.authorization, 'Bearer oc_sk_later');
  assert.deepEqual(h.proxyCalls, []);
});

test('an OpenCode Go request needs no proxy: it goes through when the proxy cannot be started', async (t) => {
  const h = await openCodeHarness(t, { proxySupervisor: { ensureRunning: async () => { throw new Error('could not download it'); }, stop: async () => {} } });

  const res = await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(res.status, 200);
  assert.equal(h.opencodeMessages().length, 1);
});

test('Claude models and proxy Providers are unaffected by OpenCode Go being direct', async (t) => {
  const h = await openCodeHarness(t);
  h.writeState({ providers: { ...KIMI.providers, kimi: { enabled: true, selected: ['kimi-k3'] } } });
  h.setAuth({ kimi: 0 });
  const claude = body('claude-opus-5-5[1m]');

  await h.send({ headers: CLAUDE_CODE_HEADERS, body: claude });
  await h.send({ body: body('claude-mg-kimi-kimi-k3') });
  await h.send({ body: body('claude-mg-opencode-kimi-k3') });

  assert.equal(h.anthropic.requests.length, 1);
  assert.equal(h.anthropic.requests[0].body.toString('utf8'), claude);
  assert.equal(h.anthropic.requests[0].headers['x-api-key'], 'sk-ant-api-secret');
  assert.deepEqual(h.proxy.requests.map((r) => JSON.parse(r.body).model), ['kimi-k3']);
  assert.deepEqual(h.opencodeMessages().map((r) => JSON.parse(r.body).model), ['kimi-k3']);
  assert.deepEqual(h.routeLog().map((entry) => entry.backend), ['anthropic', 'proxy', 'opencode']);
});
