'use strict';

// Off is a mark in State: the choices stay, and nothing that reconciles
// later wires Claude Code again.
const { reconcile, reconcileReporting, EMPTY_TARGET } = require('./reconciler.js');
const { updateState } = require('./state.js');

// The gateway stays as a relay: open sessions keep the Router's URL until
// they restart, as Claude Code does not drop a removed ANTHROPIC_BASE_URL.
async function turnOff({ stateFile, claudeDir, routerUrl, pinsFile, gateway }) {
  reconcile(EMPTY_TARGET, { claudeDir, routerUrl, pinsFile });
  await updateState(stateFile, (state) => { state.turnedOff = true; });
  await gateway.apply();
  return { turnedOff: true };
}

// A `reconcileError` means the gateway runs but the Reconciler could not;
// the next change in the pane applies it.
async function turnOn({ gateway, ...inputs }) {
  await updateState(inputs.stateFile, (state) => { delete state.turnedOff; });
  await gateway.start();
  return { turnedOff: false, ...(await reconcileReporting(inputs)) };
}

module.exports = { turnOff, turnOn };
