'use strict';

// Starting and stopping the gateway and its proxy: what the SessionStart
// hook and the pane's commands run. The router port is the single-instance
// lock: when two sessions start at once, both may launch a gateway, the
// second cannot bind and exits, and both find the first one running.
const { HEALTH_PATH, APPLY_STATE_PATH, PROXY_RESTART_PATH } = require('./router.js');
const { spawnDetached } = require('./detach.js');

const DEFAULT_START_TIMEOUT_MS = 10000;
const POLL_MS = 50;

async function ensureGatewayRunning({ routerPort, serveCommand, logFile, env = process.env, timeoutMs = DEFAULT_START_TIMEOUT_MS }) {
  if (routerPort === 0) throw new Error('`minigate start` needs a fixed router port, not 0');
  const url = `http://127.0.0.1:${routerPort}`;
  const before = await gatewayStatus(url);
  if (before === 'minigate') return 'running';
  if (before === 'foreign') throw portTaken(routerPort);

  const [command, ...args] = serveCommand;
  spawnDetached(command, args, { logFile, env });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await gatewayStatus(url);
    if (status === 'minigate') return 'started';
    if (status === 'foreign') throw portTaken(routerPort);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`minigate did not come up on port ${routerPort} within ${timeoutMs} ms; see ${logFile}`);
}

// 'free' only when nothing listens; anything that answers but is not
// minigate's health endpoint is 'foreign'.
async function gatewayStatus(url) {
  try {
    const res = await fetch(url + HEALTH_PATH, { signal: AbortSignal.timeout(2000) });
    const body = await res.text();
    return res.ok && JSON.parse(body).service === 'minigate' ? 'minigate' : 'foreign';
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? 'free' : 'foreign';
  }
}

// Has the running gateway take up State's mode; on, it answers once the
// proxy runs, which may first be installed. Resolves to 'applied', or to
// 'not running' when nothing listens on the port.
async function applyGatewayState({ routerPort, timeoutMs = 110000 }) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${routerPort}${APPLY_STATE_PATH}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return 'not running';
    throw error;
  }
  const body = await res.text();
  if (!res.ok) throw new Error(`the gateway on port ${routerPort} could not apply State: HTTP ${res.status} ${body}`);
  return 'applied';
}

// Resolves to { outcome }: 'restarted', 'turned-off' (the proxy stays stopped
// and turning on starts it with the current keys), 'gateway-not-running' (its
// next start reads the keys anyway), or 'failed' with the `error`.
async function restartProxy({ routerPort, timeoutMs = 110000 }) {
  try {
    const res = await fetch(`http://127.0.0.1:${routerPort}${PROXY_RESTART_PATH}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text();
    if (!res.ok) return { outcome: 'failed', error: `the gateway on port ${routerPort} could not restart the proxy: HTTP ${res.status} ${body}` };
    return { outcome: JSON.parse(body).turnedOff ? 'turned-off' : 'restarted' };
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return { outcome: 'gateway-not-running' };
    return { outcome: 'failed', error: `could not reach the gateway on port ${routerPort}: ${error.cause?.code || error.message}` };
  }
}

function portTaken(port) {
  return new Error(`port ${port} is in use by something that is not minigate; stop it or set MINIGATE_ROUTER_PORT`);
}

module.exports = { ensureGatewayRunning, applyGatewayState, restartProxy };
