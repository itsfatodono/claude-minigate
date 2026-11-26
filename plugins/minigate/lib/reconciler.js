'use strict';

// The Reconciler makes Claude Code's files match a target: one Generated agent
// and one discovery cache entry per target model, and minigate's wiring in the
// global settings.json. Running it again with the same target changes nothing.
//
// A target is { wired, models, pins }: whether Claude Code is wired to the
// Router, [{ provider, nativeModel, id }], and { <alias>: <pin> }.
// EMPTY_TARGET is minigate turned off.
const path = require('node:path');
const { readCatalog, CatalogUnavailableError } = require('./catalog.js');
const { syncDiscoveryCache } = require('./discovery-cache.js');
const { syncGeneratedAgents } = require('./generated-agents.js');
const { detectPins, ownedPins } = require('./pin-detector.js');
const { readSettings, syncWiring, SettingsUnreadableError } = require('./settings-wiring.js');
const { readState, isEnabled, isSelected, StateUnreadableError } = require('./state.js');

const EMPTY_TARGET = Object.freeze({ wired: false, models: Object.freeze([]), pins: Object.freeze({}) });

class ReconcileInputError extends Error {}

// What reconcileState rejects with when its inputs cannot be read, before it
// changed anything; any other error is a fault in minigate.
function isReconcileInputError(error) {
  return [ReconcileInputError, CatalogUnavailableError, SettingsUnreadableError, StateUnreadableError].some((type) => error instanceof type);
}

// The Catalog models that are Selected, of an enabled Provider that is logged
// in. `logins` maps a Provider to its auth status; only 'present' counts.
function planTarget({ state, catalog, logins, pins }) {
  const models = catalog
    .filter(({ provider, nativeModel }) => isEnabled(state, provider) && isSelected(state, provider, nativeModel) && logins[provider] === 'present')
    .map(({ provider, nativeModel, id }) => ({ provider, nativeModel, id }));
  return { wired: true, models, pins };
}

// `claudeDir` is Claude Code's config dir (CLAUDE_CONFIG_DIR or ~/.claude);
// `routerUrl` is the Router's URL, the value minigate wires and later
// recognises as its own; `pinsFile` is the Pin detector's record, which says
// which pin values are minigate's.
function reconcile(target, { claudeDir, routerUrl, pinsFile }) {
  const settingsFile = path.join(claudeDir, 'settings.json');
  const settings = readSettings(settingsFile);
  return {
    agents: syncGeneratedAgents(path.join(claudeDir, 'agents'), target.models),
    discovery: syncDiscoveryCache(path.join(claudeDir, 'cache', 'gateway-models.json'), {
      baseUrl: target.wired ? routerUrl : null,
      models: target.models,
    }),
    settings: syncWiring(settingsFile, settings, { wired: target.wired, routerUrl, pins: target.pins, ownedPins: ownedPins(pinsFile) }),
  };
}

// Reads State, the Catalog and Provider auth, then reconciles to what they
// allow; a State that is turned off is the empty target, read from nothing
// else. Throws ReconcileInputError, changing nothing on disk, when a Provider
// in use cannot say whether it is logged in: its models must neither stay
// on a guess nor vanish on a hiccup.
// `claudeCommand` starts the installed Claude Code, e.g. ['claude'].
async function reconcileState({ stateFile, auth, proxyUrl, claudeDir, routerUrl, pinsFile, claudeCommand }) {
  const state = await readState(stateFile);
  if (state.turnedOff) return reconcile(EMPTY_TARGET, { claudeDir, routerUrl, pinsFile });
  const catalog = await readCatalog({ proxyUrl, state });
  const logins = {};
  for (const provider of providersInUse(state)) {
    const login = await auth.status(provider, state.stamp);
    if (login.status === 'error') throw new ReconcileInputError(`cannot tell whether ${provider} is logged in: ${login.detail}`);
    logins[provider] = login.status;
  }
  const pins = await detectPins({ claudeCommand, file: pinsFile });
  return reconcile(planTarget({ state, catalog, logins, pins }), { claudeDir, routerUrl, pinsFile });
}

// reconcileState for the pane: resolves to {}, or says what the user must
// know, `reconcileError` when it could not run and `agentsNotWritten`.
async function reconcileReporting(inputs) {
  let result;
  try {
    result = await reconcileState(inputs);
  } catch (error) {
    if (!isReconcileInputError(error)) throw error;
    return { reconcileError: error.message };
  }
  const { foreign, nameTaken } = result.agents;
  const agentsNotWritten = [
    ...foreign.map((file) => `${file}: ${path.join('agents', 'minigate', file)} is not minigate's`),
    ...nameTaken.map(({ name, file }) => `${name}: the name is taken by ${path.join('agents', file)}`),
  ];
  return agentsNotWritten.length > 0 ? { agentsNotWritten } : {};
}

// Only these need a login check; asking about the rest would spawn the proxy
// CLI for Providers the user never uses.
function providersInUse(state) {
  return Object.keys(state.providers).filter((provider) => isEnabled(state, provider) && state.providers[provider].selected?.length > 0);
}

module.exports = { reconcile, reconcileState, reconcileReporting, planTarget, EMPTY_TARGET, ReconcileInputError, isReconcileInputError };
