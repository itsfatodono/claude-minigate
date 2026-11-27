'use strict';

// The router port is the single-instance lock: of two gateways launched at
// once, the second cannot bind and exits, and both callers find the first.
const { HEALTH_PATH, APPLY_STATE_PATH } = require('./router.js');
const { spawnDetached } = require('./detach.js');
const { supersedes } = require('./code-identity.js');
const { terminate } = require('./terminate.js');

const DEFAULT_START_TIMEOUT_MS = 10000;
const POLL_MS = 50;

// A gateway this session's code supersedes is replaced at once, even while it
// serves other sessions (ADR 0005).
async function ensureGatewayRunning({ routerPort, serveCommand, codeIdentity, logFile, env = process.env, timeoutMs = DEFAULT_START_TIMEOUT_MS }) {
  if (routerPort === 0) throw new Error('`minigate start` needs a fixed router port, not 0');
  const url = `http://127.0.0.1:${routerPort}`;
  let before = await gatewayStatus(url);
  let replaced = false;
  if (before.kind === 'minigate' && supersedes(codeIdentity, before.codeIdentity)) {
    await stopGateway(before.pid);
    replaced = true;
    before = await gatewayStatus(url);
  }
  // Also when another session's start brought a gateway up while this one stopped the old.
  if (before.kind === 'minigate') return replaced ? 'replaced' : 'running';
  if (before.kind === 'foreign') throw portTaken(routerPort);

  const [command, ...args] = serveCommand;
  spawnDetached(command, args, { logFile, env });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await gatewayStatus(url);
    if (status.kind === 'minigate') return replaced ? 'replaced' : 'started';
    if (status.kind === 'foreign') throw portTaken(routerPort);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`minigate did not come up on port ${routerPort} within ${timeoutMs} ms; see ${logFile}`);
}

async function gatewayStatus(url) {
  try {
    const res = await fetch(url + HEALTH_PATH, { signal: AbortSignal.timeout(2000) });
    const body = res.ok ? JSON.parse(await res.text()) : null;
    return body?.service === 'minigate' ? { kind: 'minigate', pid: body.pid, codeIdentity: body.codeIdentity } : { kind: 'foreign' };
  } catch (error) {
    return { kind: error.cause?.code === 'ECONNREFUSED' ? 'free' : 'foreign' };
  }
}

// SIGTERM lets the gateway stop its proxy; after SIGKILL the next gateway
// stops that proxy through its pid file.
async function stopGateway(pid) {
  let gone;
  try {
    gone = await terminate(pid);
  } catch (error) {
    throw new Error(`the running minigate runs older code and cannot be stopped: ${error.message}`);
  }
  if (!gone) throw new Error(`the running minigate (pid ${pid}) runs older code and did not stop; stop it by hand`);
}

// Turned on, the gateway answers once the proxy runs, which may first be installed.
// Resolves to the gateway's answer, or null when no gateway runs.
async function applyGatewayState({ routerPort, timeoutMs = 110000 }) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${routerPort}${APPLY_STATE_PATH}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return null;
    throw error;
  }
  const body = await res.text();
  if (!res.ok) throw new Error(`the gateway on port ${routerPort} could not apply State: HTTP ${res.status} ${body}`);
  return JSON.parse(body);
}

// The proxy belongs to the gateway, which may still be installing or starting it:
// its URL comes from the gateway once it answers, never from the configured port alone.
async function gatewayProxyUrl({ routerPort }) {
  const applied = await applyGatewayState({ routerPort });
  if (!applied) throw new Error(`minigate's gateway is not running on port ${routerPort}; a new Claude Code session starts it`);
  if (typeof applied.proxy !== 'string') throw new Error('minigate is turned off, so it runs no proxy');
  return applied.proxy;
}

function portTaken(port) {
  return new Error(`port ${port} is in use by something that is not minigate; stop it or set MINIGATE_ROUTER_PORT`);
}

module.exports = { ensureGatewayRunning, applyGatewayState, gatewayProxyUrl };
