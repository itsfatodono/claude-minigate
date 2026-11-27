// Claude model requests reach Anthropic as the exact bytes and raw headers received;
// only a request minigate-request.js prepared ever reaches the proxy or a Direct
// provider (ADR 0001, ADR 0003).
const http = require('node:http');
const https = require('node:https');
const { directUpstream } = require('./direct-upstream.js');
const { createGatewayMode } = require('./gateway-mode.js');
const { isJsonObject } = require('./json-object.js');
const { createMinigateRequests } = require('./minigate-request.js');
const { isMinigateModelId } = require('./model-id.js');
const { createProviderAuth } = require('./provider-auth.js');
const { PROVIDERS } = require('./providers.js');
const { createRouteLog } = require('./route-log.js');

const DEFAULT_RELAY_IDLE_MS = 30 * 60 * 1000;
const LOOPBACK = '127.0.0.1';

const HOP_BY_HOP = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'content-length',
]);
// The Anthropic login never passes through the third-party proxy binary.
const ANTHROPIC_CREDENTIALS = ['authorization', 'x-api-key', 'cookie'];

// Turned off, the Router closes after `relayIdleMs` without a request and then calls `onIdleExit`.
async function startRouter({ port, anthropicUpstream, proxy, proxyCommand, stateFile, learnedFile, keysDir, routeLog, authTtlMs, providerSettings, relayIdleMs = DEFAULT_RELAY_IDLE_MS, onIdleExit = () => {}, codeIdentity }) {
  const anthropicUrl = new URL(anthropicUpstream);
  const auth = createProviderAuth({ proxyCommand, keysDir, ttlMs: authTtlMs });
  const log = createRouteLog(routeLog);
  const minigateRequests = createMinigateRequests({ stateFile, auth, learnedFile, providerSettings });
  // Not close(): a reply Anthropic is still streaming ends first.
  const mode = createGatewayMode({ stateFile, proxy, relayIdleMs, onIdle: () => server.close(() => onIdleExit()) });

  async function route(req, res, body) {
    const parsed = parseJson(body);
    const id = typeof parsed?.model === 'string' ? parsed.model : null;
    const path = upstreamUrl(anthropicUrl, req.url).pathname;
    if (!isMinigateModelId(id)) {
      const anthropic = { name: 'the Anthropic upstream', target: upstreamUrl(anthropicUrl, req.url), headers: withoutHeaders(req.rawHeaders, HOP_BY_HOP) };
      relay(req, res, body, anthropic, (result) => log.record({ model: id, backend: 'anthropic', path, result }));
      return;
    }
    const prepared = await minigateRequests.prepare({ id, request: parsed, path, headers: req.headers });
    const record = { model: id, provider: prepared.model?.provider ?? null, nativeModel: prepared.model?.nativeModel ?? null, path };
    const destination = prepared.refusal ? { backend: 'minigate', refusal: prepared.refusal } : await destinationOf(req, prepared);
    if (destination.refusal) {
      log.record({ ...record, backend: destination.backend, result: destination.refusal.reason });
      sendError(res, destination.refusal.status, destination.refusal.errorType, destination.refusal.message);
      return;
    }
    const upstream = { ...destination.upstream, watch: prepared.watch };
    relay(req, res, prepared.body, upstream, (result, extra) => log.record({ ...record, backend: destination.backend, ...prepared.efforts(), result, ...extra }));
  }

  // A Direct provider is recorded under its own name; every other Provider as `proxy`.
  async function destinationOf(req, { model: { provider }, key }) {
    const { reach } = PROVIDERS[provider];
    if (reach.via === 'direct') {
      return { backend: provider, upstream: directUpstream({ reach, baseUrl: providerSettings[reach.baseUrlSetting], key, clientReq: req }) };
    }
    try {
      const proxyUrl = new URL((await proxy.ensureRunning()).url);
      return { backend: 'proxy', upstream: { name: 'the proxy', target: upstreamUrl(proxyUrl, req.url), headers: withoutHeaders(req.rawHeaders, [...HOP_BY_HOP, ...ANTHROPIC_CREDENTIALS]) } };
    } catch (error) {
      return { backend: 'proxy', refusal: { reason: 'proxy_unavailable', status: 502, errorType: 'api_error', message: `minigate: could not start the proxy: ${error.message}` } };
    }
  }

  const server = http.createServer((req, res) => {
    mode.sawRequest();
    if (req.url === HEALTH_PATH) {
      answerHealth(res, codeIdentity);
      return;
    }
    if (req.url === APPLY_STATE_PATH) {
      req.resume();
      control(req, res).catch((error) => {
        console.error(`minigate: ${req.url} failed: ${error.stack || error.message}`);
        if (!res.headersSent) sendError(res, 500, 'api_error', `minigate: ${req.url} failed.`);
      });
      return;
    }
    readBody(req)
      .then((body) => route(req, res, body))
      .catch((error) => {
        console.error(`minigate: request failed: ${error.stack || error.message}`);
        if (res.headersSent) res.destroy();
        else sendError(res, 500, 'api_error', 'minigate: internal error while routing the request.');
      });
  });
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK, resolve);
  });
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });

  // Only POST without an Origin: a web page could otherwise switch modes.
  async function control(req, res) {
    if (req.method !== 'POST') return sendError(res, 405, 'invalid_request_error', 'minigate: use POST.');
    if (req.headers.origin != null) return sendError(res, 403, 'permission_error', 'minigate: not from a web page.');
    try {
      return sendJson(res, 200, { ok: true, ...await mode.apply() });
    } catch (error) {
      return sendError(res, 502, 'api_error', `minigate: could not start the proxy: ${error.message}`);
    }
  }

  return {
    url: `http://${LOOPBACK}:${server.address().port}`,
    port: server.address().port,
    applyState: mode.apply,
    close: async () => {
      mode.stop();
      await close();
    },
  };
}

// Outside /v1/, so it can never shadow an Anthropic path. `minigate start`
// reads it to tell a running minigate from anything else on the port, and
// which code that minigate runs (ADR 0005).
const HEALTH_PATH = '/_minigate/health';
// Answers once State's mode is in effect.
const APPLY_STATE_PATH = '/_minigate/apply-state';

function answerHealth(res, codeIdentity) {
  sendJson(res, 200, { ok: true, service: 'minigate', pid: process.pid, codeIdentity });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Concatenated, not resolved: a request path like `//other.host/x` must not
// replace the upstream host.
function upstreamUrl(upstream, requestPath) {
  return new URL(upstream.origin + requestPath);
}

// Read only to route and log; the bytes sent to Anthropic are never re-serialized.
function parseJson(body) {
  if (body.length === 0) return null;
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sendError(res, status, type, message) {
  const payload = JSON.stringify({ type: 'error', error: { type, message } });
  // Retrying cannot change a decision minigate made itself.
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'x-should-retry': 'false' });
  res.end(payload);
}

// `upstream` is `{ name, target, headers }`: `headers` are raw pairs without Host and Content-Length.
// With a `watch`, an error answer is held back for `resend` or `overflow` to replace;
// a successful one streams through `usage` untouched.
function relay(clientReq, clientRes, body, upstream, done) {
  let settled = false;
  const settle = (result, extra) => {
    if (settled) return;
    settled = true;
    done(result, extra);
  };
  let upReq;
  const send = (attempt) => {
    const { target } = upstream;
    const headers = ['Host', target.host, ...upstream.headers];
    if (attempt.length > 0 || clientReq.headers['content-length'] != null) headers.push('Content-Length', String(attempt.length));
    const transport = target.protocol === 'https:' ? https : http;
    upReq = transport.request(target, { method: clientReq.method, headers }, (upRes) => {
      if (upstream.watch && upRes.statusCode >= 400) {
        relayError(upRes, clientRes, upstream.watch, settle, send);
        return;
      }
      const usage = upstream.watch?.usage(upRes.headers['content-type']);
      if (usage) upRes.on('data', (chunk) => usage.write(chunk));
      clientRes.writeHead(upRes.statusCode, upRes.statusMessage, withoutHeaders(upRes.rawHeaders, [...HOP_BY_HOP].filter((name) => name !== 'content-length')));
      // The record is written before the client sees the end, so whoever reads
      // the route log after a response always finds that response in it.
      upRes.pipe(clientRes, { end: false });
      upRes.once('end', () => {
        usage?.end();
        settle(upRes.statusCode);
        clientRes.end();
      });
      upRes.once('error', () => {
        settle('upstream_aborted');
        clientRes.destroy();
      });
    });
    upReq.once('error', (error) => {
      if (clientRes.headersSent) {
        settle('upstream_aborted');
        clientRes.destroy();
        return;
      }
      settle('upstream_unreachable');
      const payload = JSON.stringify({
        type: 'error',
        error: { type: 'api_error', message: `minigate could not reach ${upstream.name}: ${error.code || error.message}` },
      });
      clientRes.writeHead(502, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      clientRes.end(payload);
    });
    upReq.end(attempt);
  };
  clientRes.once('close', () => {
    if (clientRes.writableFinished) return;
    settle('client_aborted');
    upReq.destroy();
  });
  send(body);
}

function relayError(upRes, clientRes, watch, settle, send) {
  const chunks = [];
  upRes.on('data', (chunk) => chunks.push(chunk));
  upRes.once('error', () => {
    settle('upstream_aborted');
    clientRes.destroy();
  });
  upRes.once('end', async () => {
    const body = Buffer.concat(chunks);
    const again = await resendBody(watch, upRes.statusCode, body);
    // The client may have gone while the resend was prepared.
    if (clientRes.destroyed) return;
    if (again) {
      send(again);
      return;
    }
    const overflow = watch.overflow(upRes.statusCode, body);
    if (overflow) {
      settle(overflow.status, { upstreamStatus: upRes.statusCode, contextOverflow: true });
      sendError(clientRes, overflow.status, overflow.errorType, overflow.message);
      return;
    }
    settle(upRes.statusCode);
    clientRes.writeHead(upRes.statusCode, upRes.statusMessage, [...withoutHeaders(upRes.rawHeaders, HOP_BY_HOP), 'Content-Length', String(body.length)]);
    clientRes.end(body);
  });
}

// A resend that cannot be prepared leaves the error answer as it came.
async function resendBody(watch, status, body) {
  if (!watch.resend) return null;
  try {
    return await watch.resend(status, body);
  } catch (error) {
    console.error(`minigate: could not prepare a resend: ${error.stack || error.message}`);
    return null;
  }
}

function withoutHeaders(rawHeaders, names) {
  const drop = new Set(names);
  const out = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (drop.has(rawHeaders[i].toLowerCase())) continue;
    out.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return out;
}

module.exports = { startRouter, HEALTH_PATH, APPLY_STATE_PATH };
