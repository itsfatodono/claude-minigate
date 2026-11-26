'use strict';

// Seam 1: the gateway of a turned-off minigate. It only relays Claude models
// to Anthropic, for the sessions that still hold its URL, and exits once
// nobody has sent anything for a while.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startHarness } = require('./support/router.js');

const CLAUDE_BODY = '{ "model":"claude-opus-5-5[1m]",  "max_tokens" : 64, "messages":[{"role":"user","content":"h\\u00e9llo"}] }';
const OPENCODE_GLM = { opencode: { enabled: true, selected: ['opencode-go/glm-5'] } };
const APPLY_STATE = { method: 'POST', path: '/_minigate/apply-state' };

async function turnedOff(t, options) {
  const h = await startHarness(options);
  t.after(h.close);
  h.writeKey('opencode', 'oc_sk_test');
  h.writeState({ providers: OPENCODE_GLM, turnedOff: true });
  const applied = await h.send(APPLY_STATE);
  assert.equal(applied.status, 200, applied.body.toString());
  return h;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a turned-off gateway stops the proxy and relays Claude requests to Anthropic unchanged', async (t) => {
  const h = await turnedOff(t);

  const res = await h.send({ path: '/v1/messages?beta=true', headers: ['Content-Type', 'application/json'], body: CLAUDE_BODY });

  assert.equal(res.status, 200);
  assert.equal(h.anthropic.requests[0].body.toString('utf8'), CLAUDE_BODY);
  assert.deepEqual(h.proxyCalls, ['stop']);
});

test('a turned-off gateway refuses Minigate model ids with a 400 and does not start the proxy', async (t) => {
  const h = await turnedOff(t);

  const res = await h.send({ headers: ['Content-Type', 'application/json'], body: '{"model":"claude-mg-opencode-glm-5[1m]","max_tokens":8,"messages":[]}' });

  assert.equal(res.status, 400);
  const error = JSON.parse(res.body).error;
  assert.equal(error.type, 'invalid_request_error');
  assert.match(error.message, /minigate is turned off/);
  assert.deepEqual(h.proxyCalls, ['stop']);
  assert.equal(h.proxy.requests.length, 0);
});

test('a turned-off gateway exits after its idle time without requests, and each request restarts the wait', async (t) => {
  const h = await turnedOff(t, { relayIdleMs: 300 });

  await sleep(200);
  await h.send({ path: '/v1/messages', body: CLAUDE_BODY });
  await sleep(200);

  assert.deepEqual(h.idleExits, []);
  await sleep(300);
  assert.equal(h.idleExits.length, 1);
});

test('turning back on brings the gateway back to full mode, with the proxy and no idle exit', async (t) => {
  const h = await turnedOff(t, { relayIdleMs: 150 });
  h.writeState({ providers: OPENCODE_GLM });

  const applied = await h.send(APPLY_STATE);

  assert.equal(applied.status, 200);
  assert.deepEqual(h.proxyCalls, ['stop', 'ensureRunning']);
  const res = await h.send({ headers: ['Content-Type', 'application/json'], body: '{"model":"claude-mg-opencode-glm-5[1m]","max_tokens":8,"messages":[]}' });
  assert.equal(res.status, 200);
  await sleep(300);
  assert.deepEqual(h.idleExits, []);
});

test('a gateway that is on never exits for want of requests', async (t) => {
  const h = await startHarness({ relayIdleMs: 100 });
  t.after(h.close);

  await h.send(APPLY_STATE);
  await sleep(250);

  assert.deepEqual(h.idleExits, []);
});

test('the gateway refuses to apply State when asked from a web page', async (t) => {
  const h = await startHarness();
  t.after(h.close);

  const res = await h.send({ ...APPLY_STATE, headers: ['Origin', 'https://example.com'] });

  assert.equal(res.status, 403);
  assert.deepEqual(h.proxyCalls, []);
});
