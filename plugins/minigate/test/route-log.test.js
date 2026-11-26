'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { startHarness, readJsonl } = require('./support/router.js');

const body = (model) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] });

test('each request leaves one route record with time, requested model, backend and result', async (t) => {
  const h = await startHarness({
    anthropic: (req, res) => {
      res.writeHead(req.url.includes('count_tokens') ? 200 : 529, { 'content-type': 'application/json' });
      res.end('{}');
    },
  });
  t.after(h.close);
  const before = Date.now();

  await h.send({ body: body('claude-opus-5-5[1m]') });
  await h.send({ path: '/v1/messages/count_tokens', body: body('claude-haiku-4-5') });

  const records = h.routeLog();
  assert.equal(records.length, 2);
  assert.deepEqual(records.map(({ at, ...rest }) => rest), [
    { model: 'claude-opus-5-5[1m]', backend: 'anthropic', path: '/v1/messages', result: 529 },
    { model: 'claude-haiku-4-5', backend: 'anthropic', path: '/v1/messages/count_tokens', result: 200 },
  ]);
  for (const { at } of records) assert.ok(Date.parse(at) >= before - 1000 && Date.parse(at) <= Date.now());
});

test('a request whose body names no model is still relayed and recorded with a null model', async (t) => {
  const h = await startHarness();
  t.after(h.close);

  const res = await h.send({ method: 'GET', path: '/v1/models?limit=5' });

  assert.equal(res.status, 200);
  assert.equal(h.anthropic.requests[0].url, '/v1/models?limit=5');
  assert.deepEqual(h.routeLog().map(({ at, ...rest }) => rest), [
    { model: null, backend: 'anthropic', path: '/v1/models', result: 200 },
  ]);
});

test('an unreachable Anthropic upstream gives the client an API error and is recorded', async (t) => {
  const h = await startHarness();
  t.after(h.close);
  await h.anthropic.close();

  const res = await h.send({ body: body('claude-sonnet-5') });

  assert.equal(res.status, 502);
  const parsed = JSON.parse(res.body.toString('utf8'));
  assert.equal(parsed.type, 'error');
  assert.equal(parsed.error.type, 'api_error');
  assert.match(parsed.error.message, /anthropic/i);
  assert.deepEqual(h.routeLog().map(({ at, ...rest }) => rest), [
    { model: 'claude-sonnet-5', backend: 'anthropic', path: '/v1/messages', result: 'upstream_unreachable' },
  ]);
});

test('a client that hangs up mid-stream cancels the upstream request and is recorded', async (t) => {
  let upstreamClosed;
  const upstreamGone = new Promise((resolve) => { upstreamClosed = resolve; });
  const h = await startHarness({
    anthropic: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: ping\ndata: {}\n\n');
      res.once('close', upstreamClosed);
    },
  });
  t.after(h.close);

  await new Promise((resolve, reject) => {
    const payload = body('claude-opus-5-5');
    const req = http.request(new URL('/v1/messages', h.router.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      agent: false,
    }, (res) => res.once('data', () => { req.destroy(); resolve(); }));
    req.on('error', reject);
    req.end(payload);
  });
  await upstreamGone;

  assert.deepEqual(h.routeLog().map(({ at, ...rest }) => rest), [
    { model: 'claude-opus-5-5', backend: 'anthropic', path: '/v1/messages', result: 'client_aborted' },
  ]);
});

test('the route log rotates once it reaches its size cap, keeping one previous file', async (t) => {
  const h = await startHarness({ routeLogMaxBytes: 400 });
  t.after(h.close);

  for (let i = 0; i < 12; i += 1) await h.send({ body: body(`claude-sonnet-5-${i}`) });

  const current = readJsonl(h.routeLogFile);
  const previous = readJsonl(`${h.routeLogFile}.1`);
  assert.ok(fs.statSync(h.routeLogFile).size <= 400);
  assert.ok(fs.statSync(`${h.routeLogFile}.1`).size <= 400);
  assert.ok(previous.length > 0);
  assert.equal(current.at(-1).model, 'claude-sonnet-5-11');
  const kept = [...previous, ...current].map((r) => r.model);
  assert.deepEqual(kept, kept.slice().sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop())));
  assert.ok(!fs.existsSync(`${h.routeLogFile}.2`));
});
