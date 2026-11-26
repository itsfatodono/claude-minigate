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

  return {
    apply,
    sawRequest: () => idleExit?.refresh(),
    stop: () => clearTimeout(idleExit),
  };
}

module.exports = { createGatewayMode };
