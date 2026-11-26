'use strict';

// Off relays only, for the sessions that still hold the Router's URL after a turn-off.
const { isTurnedOff } = require('./state.js');

function createGatewayMode({ stateFile, proxy, relayIdleMs, onIdle }) {
  let idleExit = null;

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

  // Off, the proxy stays stopped: turning on starts it with the env of that start.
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
