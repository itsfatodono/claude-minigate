'use strict';

// The gateway's two modes, set by State's `turnedOff`: on runs the proxy; off
// relays only, for the sessions that still hold the Router's URL after a
// turn-off, and calls `onIdle` after `relayIdleMs` without a request.
const { isTurnedOff } = require('./state.js');

function createGatewayMode({ stateFile, proxy, relayIdleMs, onIdle }) {
  let idleExit = null;

  // Resolves to { turnedOff, proxy? }; on, once the proxy runs.
  async function apply() {
    const turnedOff = await isTurnedOff(stateFile);
    if (turnedOff) {
      await proxy.stop();
      idleExit ??= setTimeout(onIdle, relayIdleMs);
      return { turnedOff };
    }
    clearTimeout(idleExit);
    idleExit = null;
    return { turnedOff, proxy: (await proxy.ensureRunning()).url };
  }

  // Resolves to { turnedOff, proxy? }. Off, the proxy stays stopped: turning
  // on starts it, with the env of that start.
  async function restartProxy() {
    const turnedOff = await isTurnedOff(stateFile);
    if (turnedOff) return { turnedOff };
    return { turnedOff, proxy: (await proxy.restart()).url };
  }

  return {
    apply,
    restartProxy,
    sawRequest: () => idleExit?.refresh(),
    stop: () => clearTimeout(idleExit),
  };
}

module.exports = { createGatewayMode };
