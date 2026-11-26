'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startHarness, headerPairs } = require('./support/router.js');

const body = (model, extra = {}) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], ...extra });

const CLIENT_HEADERS = [
  'Authorization', 'Bearer sk-ant-oat-secret',
  'x-api-key', 'sk-ant-api-secret',
  'Cookie', 'session=secret',
  'anthropic-version', '2023-06-01',
  'X-Claude-Code-Session-Id', '7a0c1f4e-session',
  'Content-Type', 'application/json',
];

const CODEX_SOL = { providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } };

test('a Selected model of an enabled, logged-in Provider reaches the proxy with its Native model id', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  const res = await h.send({ path: '/v1/messages?beta=true', headers: CLIENT_HEADERS, body: body('claude-mg-codex-gpt-6.1-sol[1m]', { stream: true }) });

  assert.equal(res.status, 200);
  assert.equal(h.anthropic.requests.length, 0);
  assert.equal(h.proxy.requests.length, 1);
  const got = h.proxy.requests[0];
  assert.equal(got.url, '/v1/messages?beta=true');
  assert.equal(got.body.toString('utf8'), body('gpt-6.1-sol', { stream: true }));
  assert.equal(got.headers['content-length'], String(got.body.length));
  assert.deepEqual(h.authCalls(), ['codex auth status']);
});

test('the Anthropic credentials never reach the proxy; the session header does', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  await h.send({ headers: CLIENT_HEADERS, body: body('claude-mg-codex-gpt-6.1-sol') });

  const arrived = headerPairs(h.proxy.requests[0].rawHeaders).filter(([name]) => !['host', 'content-length', 'connection'].includes(name));
  assert.deepEqual(arrived, [
    ['anthropic-version', '2023-06-01'],
    ['x-claude-code-session-id', '7a0c1f4e-session'],
    ['content-type', 'application/json'],
  ]);
});

async function refusal(res) {
  const parsed = JSON.parse(res.body.toString('utf8'));
  assert.equal(parsed.type, 'error');
  return { status: res.status, type: parsed.error.type, message: parsed.error.message };
}

test('a model that is not Selected is refused with a clear error and never reaches the proxy', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6-astra') });

  const got = await refusal(res);
  assert.equal(got.status, 400);
  assert.equal(got.type, 'invalid_request_error');
  assert.match(got.message, /gpt-6-astra from codex is not a Selected model/);
  assert.equal(res.headers['x-should-retry'], 'false');
  assert.equal(h.proxy.requests.length, 0);
  assert.equal(h.anthropic.requests.length, 0);
});

test('a disabled Provider is refused even for its Selected models, without asking for its login', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({ providers: { codex: { enabled: false, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  const got = await refusal(await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') }));

  assert.equal(got.status, 400);
  assert.equal(got.type, 'invalid_request_error');
  assert.match(got.message, /codex provider is disabled/);
  assert.equal(h.proxy.requests.length, 0);
  assert.deepEqual(h.authCalls(), []);
});

test('a logged-out OAuth Provider is refused and never reaches the proxy', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 1 });

  const got = await refusal(await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') }));

  assert.equal(got.status, 400);
  assert.equal(got.type, 'invalid_request_error');
  assert.match(got.message, /not logged in to codex/);
  assert.equal(h.proxy.requests.length, 0);
});

test('a failing login check is an API error, not a pass', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 2 });

  const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  const got = await refusal(res);
  assert.equal(got.status, 500);
  assert.equal(got.type, 'api_error');
  assert.match(got.message, /could not check the codex login.*exited with 2/);
  assert.equal(res.headers['x-should-retry'], 'false');
  assert.equal(h.proxy.requests.length, 0);
});

test('a key-based Provider is logged in exactly when the proxy started with a key from its key file', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'] } } });

  const without = await refusal(await h.send({ body: body('claude-mg-opencode-glm-5') }));
  h.writeKey('opencode', '  \n');
  const blank = await refusal(await h.send({ body: body('claude-mg-opencode-glm-5') }));
  h.writeKey('opencode', 'oc_sk_test');
  const withKey = await h.send({ body: body('claude-mg-opencode-glm-5') });

  assert.match(without.message, /not logged in to opencode/);
  assert.match(blank.message, /not logged in to opencode/);
  assert.equal(withKey.status, 200);
  assert.equal(h.proxy.requests.length, 1);
  assert.equal(JSON.parse(h.proxy.requests[0].body).model, 'opencode-go/glm-5');
  assert.deepEqual(h.authCalls(), []);
});

test('a change to State applies to the very next request', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });
  const send = () => h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  const first = await send();
  h.writeState({ providers: { codex: { enabled: true, selected: [] } } });
  const deselected = await refusal(await send());
  h.writeState(CODEX_SOL);
  const reselected = await send();

  assert.equal(first.status, 200);
  assert.match(deselected.message, /not a Selected model/);
  assert.equal(reselected.status, 200);
  assert.equal(h.proxy.requests.length, 2);
});

test('a login status is asked once and reused until State is written again', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });
  const send = () => h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  await Promise.all([send(), send()]);
  await send();
  h.setAuth({ codex: 1 });
  const cached = await send();
  h.writeState(CODEX_SOL);
  const loggedOut = await refusal(await send());

  assert.equal(cached.status, 200);
  assert.match(loggedOut.message, /not logged in to codex/);
  assert.deepEqual(h.authCalls(), ['codex auth status', 'codex auth status']);
});

test('a cached login status expires, so a logout outside the pane is noticed', async (t) => {
  const h = await startHarness({ authTtlMs: 100 });
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });
  const send = () => h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  await send();
  h.setAuth({ codex: 1 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const loggedOut = await refusal(await send());

  assert.match(loggedOut.message, /not logged in to codex/);
  assert.equal(h.proxy.requests.length, 1);
});

test('a failed login check is not cached', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 2 });

  const failed = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });
  h.setAuth({ codex: 0 });
  const ok = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  assert.equal(failed.status, 500);
  assert.equal(ok.status, 200);
});

test('the same model Selected from two Providers goes to each Provider under its own Native model id', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({
    providers: {
      kimi: { enabled: true, selected: ['kimi-k3'] },
      opencode: { enabled: true, selected: ['opencode-go/kimi-k3'] },
    },
  });
  h.setAuth({ kimi: 0 });
  h.writeKey('opencode', 'oc_sk_test');

  await h.send({ body: body('claude-mg-kimi-kimi-k3[1m]') });
  await h.send({ body: body('claude-mg-opencode-kimi-k3[1m]') });
  h.setAuth({ kimi: 1 });
  h.writeState({
    providers: {
      kimi: { enabled: true, selected: ['kimi-k3'] },
      opencode: { enabled: true, selected: ['opencode-go/kimi-k3'] },
    },
  });
  const opencodeStays = await h.send({ body: body('claude-mg-opencode-kimi-k3[1m]') });
  const kimiGone = await refusal(await h.send({ body: body('claude-mg-kimi-kimi-k3[1m]') }));

  assert.equal(opencodeStays.status, 200);
  assert.deepEqual(h.proxy.requests.map((r) => JSON.parse(r.body).model), ['kimi-k3', 'opencode-go/kimi-k3', 'opencode-go/kimi-k3']);
  assert.match(kimiGone.message, /not logged in to kimi/);
});

test('ids minigate never produces are refused and reach neither the proxy nor Anthropic', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({ providers: { codex: { enabled: true, selected: ['opus', 'gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  for (const model of ['claude-mg-codex-opus', 'claude-mg-nope-gpt-6.1-sol', 'claude-mg-codex']) {
    const got = await refusal(await h.send({ body: body(model) }));
    assert.equal(got.status, 400, model);
    assert.match(got.message, /is not a model minigate offers/, model);
  }
  assert.equal(h.proxy.requests.length, 0);
  assert.equal(h.anthropic.requests.length, 0);
});

test('a Claude id goes to Anthropic, never to the proxy, whatever State holds', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({ providers: { codex: { enabled: true, selected: ['claude-opus-5-5', 'opus'] } } });
  h.setAuth({ codex: 0 });

  for (const model of ['claude-opus-5-5[1m]', 'opus', 'claude-sonnet-5', 'gpt-6.1-sol']) await h.send({ body: body(model) });

  assert.equal(h.anthropic.requests.length, 4);
  assert.equal(h.proxy.requests.length, 0);
});

test('an unreadable State refuses every minigate model and still relays Claude', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState('{"providers": ');
  h.setAuth({ codex: 0 });

  const got = await refusal(await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') }));
  const claude = await h.send({ body: body('claude-sonnet-5') });

  assert.equal(got.status, 500);
  assert.equal(got.type, 'api_error');
  assert.match(got.message, /cannot read its State.*not valid JSON/);
  assert.equal(h.proxy.requests.length, 0);
  assert.equal(claude.status, 200);
});

test('the proxy answer comes back unchanged and an unreachable proxy is an API error', async (t) => {
  const answer = '{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}';
  const h = await startHarness({
    proxy: (_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5' });
      res.end(answer);
    },
  });
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  const limited = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });
  await h.proxy.close();
  const down = await refusal(await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') }));

  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '5');
  assert.equal(limited.body.toString('utf8'), answer);
  assert.equal(down.status, 502);
  assert.equal(down.type, 'api_error');
  assert.match(down.message, /could not reach the proxy/);
});

test('the route log records backend, Provider, Native model id and result for every minigate request', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  await h.send({ path: '/v1/messages?beta=true', body: body('claude-mg-codex-gpt-6.1-sol[1m]') });
  await h.send({ path: '/v1/messages/count_tokens', body: body('claude-mg-codex-gpt-6-astra') });
  await h.send({ body: body('claude-mg-nope-x') });
  await h.send({ body: body('claude-sonnet-5') });

  assert.deepEqual(h.routeLog().map(({ at, ...rest }) => rest), [
    { model: 'claude-mg-codex-gpt-6.1-sol[1m]', provider: 'codex', nativeModel: 'gpt-6.1-sol', path: '/v1/messages', backend: 'proxy', result: 200 },
    { model: 'claude-mg-codex-gpt-6-astra', provider: 'codex', nativeModel: 'gpt-6-astra', path: '/v1/messages/count_tokens', backend: 'minigate', result: 'not_selected' },
    { model: 'claude-mg-nope-x', provider: null, nativeModel: null, path: '/v1/messages', backend: 'minigate', result: 'unknown_model' },
    { model: 'claude-sonnet-5', backend: 'anthropic', path: '/v1/messages', result: 200 },
  ]);
});

test('a proxy that died is started again by the next request, which succeeds', async (t) => {
  const h = await startHarness({ realProxy: true });
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });
  const send = () => h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });

  const first = await send();
  const { pid } = JSON.parse(first.body);
  process.kill(pid, 'SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const second = await send();

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.notEqual(JSON.parse(second.body).pid, pid);
});

test('the control path restarts the proxy, and the next request reaches the new one', async (t) => {
  const h = await startHarness({ realProxy: true });
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });
  const send = () => h.send({ body: body('claude-mg-codex-gpt-6.1-sol') });
  const { pid } = JSON.parse((await send()).body);

  const restarted = await h.send({ path: '/_minigate/proxy/restart' });

  assert.equal(restarted.status, 200);
  assert.equal(JSON.parse(restarted.body).ok, true);
  assert.notEqual(JSON.parse((await send()).body).pid, pid);
});

test('a key written after the proxy started counts only once the proxy is restarted with it', async (t) => {
  const h = await startHarness({ realProxy: true });
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'] } } });
  const send = () => h.send({ body: body('claude-mg-opencode-glm-5') });
  const before = await send();

  h.writeKey('opencode', 'oc_sk_later');
  const unrestarted = await send();
  await h.send({ path: '/_minigate/proxy/restart' });
  const restarted = await send();

  assert.match(JSON.parse(before.body).error.message, /not logged in to opencode/);
  assert.match(JSON.parse(unrestarted.body).error.message, /not logged in to opencode/);
  assert.equal(restarted.status, 200);
  assert.equal(JSON.parse(restarted.body).opencodeKey, 'oc_sk_later');
});

test('the proxy restart path takes only a POST, and never from a web page', async (t) => {
  let restarts = 0;
  const h = await startHarness({ proxySupervisor: { restart: async () => { restarts += 1; }, stop: async () => {} } });
  t.after(h.close);

  const fromPage = await h.send({ path: '/_minigate/proxy/restart', headers: ['Origin', 'https://evil.example'] });
  const asGet = await h.send({ method: 'GET', path: '/_minigate/proxy/restart' });

  assert.equal(fromPage.status, 403);
  assert.equal(asGet.status, 405);
  assert.equal(restarts, 0);
  assert.equal(h.anthropic.requests.length, 0);
});

test('a turned-off gateway keeps its proxy stopped when asked to restart it', async (t) => {
  let restarts = 0;
  const h = await startHarness({ proxySupervisor: { restart: async () => { restarts += 1; }, ensureRunning: async () => { restarts += 1; }, stop: async () => {} } });
  t.after(h.close);
  h.writeState({ turnedOff: true, providers: {} });

  const res = await h.send({ path: '/_minigate/proxy/restart' });

  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, turnedOff: true });
  assert.equal(restarts, 0);
});

test('a proxy restart that fails is reported on the control path', async (t) => {
  const h = await startHarness({ proxySupervisor: { restart: async () => { throw new Error('could not download it'); }, stop: async () => {} } });
  t.after(h.close);

  const res = await h.send({ path: '/_minigate/proxy/restart' });

  assert.equal(res.status, 502);
  assert.match(JSON.parse(res.body).error.message, /could not download it/);
});

test('a proxy that cannot be started is an API error, recorded as such', async (t) => {
  const h = await startHarness({ proxySupervisor: { ensureRunning: async () => { throw new Error('could not download it'); }, stop: async () => {} } });
  t.after(h.close);
  h.writeState(CODEX_SOL);
  h.setAuth({ codex: 0 });

  const got = await refusal(await h.send({ body: body('claude-mg-codex-gpt-6.1-sol') }));

  assert.equal(got.status, 502);
  assert.equal(got.type, 'api_error');
  assert.match(got.message, /could not start the proxy: could not download it/);
  assert.equal(h.routeLog().at(-1).result, 'proxy_unavailable');
});

test('a key-based Provider whose proxy cannot be started gets the same proxy_unavailable error as any other', async (t) => {
  const h = await startHarness({ proxySupervisor: { ensureRunning: async () => { throw new Error('could not download it'); }, stop: async () => {} } });
  t.after(h.close);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'] } } });
  h.writeKey('opencode', 'oc_sk_test');

  const got = await refusal(await h.send({ body: body('claude-mg-opencode-glm-5') }));

  assert.equal(got.status, 502);
  assert.equal(got.type, 'api_error');
  assert.match(got.message, /could not start the proxy: could not download it/);
  assert.equal(h.routeLog().at(-1).result, 'proxy_unavailable');
});
