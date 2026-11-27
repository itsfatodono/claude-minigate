'use strict';

// Running it again with the same target changes nothing.
const path = require('node:path');
const { readCatalog, CatalogUnavailableError } = require('./catalog.js');
const { syncDiscoveryCache } = require('./discovery-cache.js');
const { syncGeneratedAgents } = require('./generated-agents.js');
const { detectPins, ownedPins } = require('./pin-detector.js');
const { readSettings, syncWiring, SettingsUnreadableError } = require('./settings-wiring.js');
const { readState, isEnabled, isSelected, StateUnreadableError } = require('./state.js');

const EMPTY_TARGET = Object.freeze({ wired: false, models: Object.freeze([]), pins: Object.freeze({}) });

class ReconcileInputError extends Error {}

// Rejected before anything changed; any other error is a fault in minigate.
function isReconcileInputError(error) {
  return [ReconcileInputError, CatalogUnavailableError, SettingsUnreadableError, StateUnreadableError].some((type) => error instanceof type);
}

function planTarget({ state, catalog, logins, pins }) {
  const models = catalog
    .filter(({ provider, nativeModel }) => isEnabled(state, provider) && isSelected(state, provider, nativeModel) && logins[provider] === 'present')
    .map(({ provider, nativeModel, id }) => ({ provider, nativeModel, id }));
  return { wired: true, models, pins };
}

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

// An unknown login, or a Provider in use whose Catalog cannot be read, throws before anything changes: the Provider's models must
// neither stay on a guess nor vanish on a hiccup.
async function reconcileState({ stateFile, auth, runningProxyUrl, opencodeCatalog, claudeDir, routerUrl, pinsFile, claudeCommand }) {
  const state = await readState(stateFile);
  if (state.turnedOff) return reconcile(EMPTY_TARGET, { claudeDir, routerUrl, pinsFile });
  const catalog = await readCatalog({ runningProxyUrl, opencodeCatalog, state });
  const catalogError = providersInUse(state).map((provider) => catalog.degraded[provider]?.catalogError).find(Boolean);
  if (catalogError) throw new CatalogUnavailableError(catalogError);
  const logins = {};
  for (const provider of providersInUse(state)) {
    const login = await auth.status(provider, state.stamp);
    if (login.status === 'error') throw new ReconcileInputError(`cannot tell whether ${provider} is logged in: ${login.detail}`);
    logins[provider] = login.status;
  }
  const pins = await detectPins({ claudeCommand, file: pinsFile });
  return reconcile(planTarget({ state, catalog: catalog.models, logins, pins }), { claudeDir, routerUrl, pinsFile });
}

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
