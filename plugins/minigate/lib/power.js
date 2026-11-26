'use strict';

// "Turn off minigate" and turning it back on. Off is a mark in State, so the
// choices of Providers and Selected models stay and nothing that reconciles
// later wires Claude Code again; credentials are never touched either way.
// `gateway` is the running gateway: { apply() } has it take up State's mode,
// { start() } also starts it first when it is not running.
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

// `inputs` are what reconcileState takes. A `reconcileError` means the gateway
// runs but the Reconciler could not; the next change in the pane applies it.
async function turnOn({ gateway, ...inputs }) {
  await updateState(inputs.stateFile, (state) => { delete state.turnedOff; });
  await gateway.start();
  return { turnedOff: false, ...(await reconcileReporting(inputs)) };
}

module.exports = { turnOff, turnOn };
