'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startHarness, headerPairs } = require('./support/router.js');

// Deliberately not what JSON.stringify would produce: odd spacing, key order,
// escaped and raw non-ASCII, so any parse-and-reserialize shows up as a diff.
const CLAUDE_BODY = '{ "model":"claude-opus-5-5[1m]",  "max_tokens" : 64,\n'
  + '"system":[{"type":"text","text":"be brief","cache_control":{"type":"ephemeral"}}],'
  + '"messages":[{"role":"user","content":"h\\u00e9llo – ü"}],"stream":false }';

const CLAUDE_HEADERS = [
  'Authorization', 'Bearer sk-ant-oat-test',
  'anthropic-version', '2023-06-01',
  'anthropic-beta', 'context-1m-2025-08-07,prompt-caching-2024-07-31',
  'anthropic-beta', 'oauth-2025-04-20',
  'X-Claude-Code-Session-Id', '7a0c1f4e-session',
  'Content-Type', 'application/json',
  'User-Agent', 'claude-cli/2.1.332',
];

test('a Claude /v1/messages request reaches Anthropic with the exact body and headers', async (t) => {
  const h = await startHarness();
  t.after(h.close);

  await h.send({ path: '/v1/messages?beta=true', headers: CLAUDE_HEADERS, body: CLAUDE_BODY });

  assert.equal(h.anthropic.requests.length, 1);
  const got = h.anthropic.requests[0];
  assert.equal(got.method, 'POST');
  assert.equal(got.url, '/v1/messages?beta=true');
  assert.equal(got.body.toString('utf8'), CLAUDE_BODY);
  const sent = headerPairs(CLAUDE_HEADERS);
  const arrived = headerPairs(got.rawHeaders).filter(([name]) => !['host', 'content-length', 'connection'].includes(name));
  assert.deepEqual(arrived, sent);
  assert.equal(got.headers['content-length'], String(Buffer.byteLength(CLAUDE_BODY)));
  assert.equal(h.proxy.requests.length, 0);
});

test('count_tokens is relayed to Anthropic like messages', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  const body = '{"model":"claude-sonnet-5","messages":[{"role":"user","content":"hi"}]}';

  await h.send({ path: '/v1/messages/count_tokens?beta=true', headers: CLAUDE_HEADERS, body });

  assert.equal(h.anthropic.requests.length, 1);
  assert.equal(h.anthropic.requests[0].url, '/v1/messages/count_tokens?beta=true');
  assert.equal(h.anthropic.requests[0].body.toString('utf8'), body);
  assert.equal(h.proxy.requests.length, 0);
});

test('a request path that looks like another host still goes to the Anthropic upstream', async (t) => {
  const elsewhere = await startHarness();
  t.after(elsewhere.close);
  const h = await startHarness();
  t.after(h.close);
  const host = new URL(elsewhere.anthropic.url).host;

  await h.send({ path: `//${host}/v1/messages`, headers: CLAUDE_HEADERS, body: CLAUDE_BODY });

  assert.equal(elsewhere.anthropic.requests.length, 0);
  assert.equal(h.anthropic.requests.length, 1);
  assert.equal(h.anthropic.requests[0].url, `//${host}/v1/messages`);
});

test('an Anthropic response comes back with its status, headers and body unchanged', async (t) => {
  const responseBody = '{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}';
  const h = await startHarness({
    anthropic: (_req, res) => {
      res.writeHead(429, [
        'Content-Type', 'application/json',
        'anthropic-ratelimit-unified-status', 'rejected',
        'Retry-After', '17',
        'request-id', 'req_abc',
      ]);
      res.end(responseBody);
    },
  });
  t.after(h.close);

  const res = await h.send({ headers: CLAUDE_HEADERS, body: CLAUDE_BODY });

  assert.equal(res.status, 429);
  assert.equal(res.body.toString('utf8'), responseBody);
  assert.deepEqual(
    headerPairs(res.rawHeaders).filter(([name]) => !['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(name)),
    [['content-type', 'application/json'], ['anthropic-ratelimit-unified-status', 'rejected'], ['retry-after', '17'], ['request-id', 'req_abc']],
  );
});

test('a streamed response reaches the client event by event, before the upstream finishes', async (t) => {
  const first = 'event: message_start\ndata: {"type":"message_start"}\n\n';
  const rest = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
  let releaseRest;
  const restAllowed = new Promise((resolve) => { releaseRest = resolve; });
  const h = await startHarness({
    anthropic: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(first);
      restAllowed.then(() => res.end(rest));
    },
  });
  t.after(h.close);

  const received = await new Promise((resolve, reject) => {
    const req = http.request(new URL('/v1/messages', h.router.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(CLAUDE_BODY) },
      agent: false,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (text === first) releaseRest();
      });
      res.on('end', () => resolve({ type: res.headers['content-type'], text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(CLAUDE_BODY);
  });

  assert.equal(received.type, 'text/event-stream');
  assert.equal(received.text, first + rest);
});
