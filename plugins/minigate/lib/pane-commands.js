'use strict';

// What the /minigate pane shows and does. The mod has no Node APIs: it runs these through `minigate pane ...`.
const { readCatalog, CatalogUnavailableError } = require('./catalog.js');
const { isJsonObject } = require('./json-object.js');
const { encodeModelId, modelName } = require('./model-id.js');
const { PROVIDERS } = require('./providers.js');
const { reconcileReporting } = require('./reconciler.js');
const { readState, updateState, isEnabled, isSelected } = require('./state.js');

// Resolves to a PaneView (types/index.d.ts), every Provider in a fixed order.
// A turned-off minigate has no proxy to ask, so it lists no Providers.
async function readPaneView({ stateFile, auth, proxyUrl }) {
  const state = await readState(stateFile);
  if (state.turnedOff) return { turnedOff: true, providers: [] };
  const providers = Object.keys(PROVIDERS);
  const [catalog, logins] = await Promise.all([
    readCatalog({ proxyUrl, state }).catch((error) => {
      if (error instanceof CatalogUnavailableError) return error;
      throw error;
    }),
    Promise.all(providers.map((provider) => auth.status(provider, state.stamp))),
  ]);
  const models = Array.isArray(catalog) ? catalog : [];
  const view = {
    turnedOff: false,
    providers: providers.map((provider, i) => ({
      provider,
      auth: PROVIDERS[provider].auth,
      enabled: isEnabled(state, provider),
      login: logins[i],
      models: models
        .filter((model) => model.provider === provider)
        .map((model) => ({ nativeModel: model.nativeModel, id: model.id, name: modelName(model), selected: isSelected(state, provider, model.nativeModel), isNew: model.isNew })),
    })),
  };
  if (!Array.isArray(catalog)) view.catalogError = catalog.message;
  await markSeen(stateFile, models.filter((model) => model.isNew));
  return view;
}

// The State change stays even when the Reconciler cannot run: routing must follow the user's choice.
// `inputs` are what reconcileState takes.
async function setModelSelected({ provider, nativeModel, selected, ...inputs }) {
  if (!encodeModelId({ provider, nativeModel })) throw new Error(`${provider} ${nativeModel} can have no Minigate model id`);
  let result;
  await updateState(inputs.stateFile, (state) => {
    const entry = ensureProviderEntry(state, provider);
    const current = Array.isArray(entry.selected) ? entry.selected : [];
    if (selected && !current.includes(nativeModel)) entry.selected = [...current, nativeModel];
    if (!selected) entry.selected = current.filter((model) => model !== nativeModel);
    result = { selected: entry.selected };
  });
  return { ...result, ...(await reconcileReporting(inputs)) };
}

// Saving a key logs the Provider in and enables it; the proxy is restarted to use it.
// The key is never part of what this resolves or throws.
async function saveProviderKey({ provider, key, gateway, ...inputs }) {
  inputs.auth.saveKey(provider, key);
  await updateState(inputs.stateFile, (state) => {
    ensureProviderEntry(state, provider).enabled = true;
  });
  const proxy = await gateway.restartProxy();
  const login = await inputs.auth.status(provider, (await readState(inputs.stateFile)).stamp);
  return { login, enabled: true, proxy, ...(await reconcileReporting(inputs)) };
}

// Logout also clears the Selected models, so a later Login starts with none; the proxy is restarted to drop the credential.
async function logoutProvider({ provider, gateway, ...inputs }) {
  await inputs.auth.logout(provider);
  await updateState(inputs.stateFile, (state) => {
    ensureProviderEntry(state, provider).selected = [];
  });
  const proxy = await gateway.restartProxy();
  const login = await inputs.auth.status(provider, (await readState(inputs.stateFile)).stamp);
  return { login, proxy, ...(await reconcileReporting(inputs)) };
}

// Writes no State: a device flow waits minutes, and State writes stay one at a time in the pane's queue,
// so the pane runs Enable once this resolves. Rejects when the flow did not log in.
async function logIn({ auth, provider, stdout, stderr, signal }) {
  if (PROVIDERS[provider]?.auth !== 'oauth') throw new Error(`${provider} has no OAuth login`);
  const code = await auth.login(provider, { stdout, stderr, signal });
  if (code !== 0) throw new Error(`${provider} login did not complete: ${code === null ? 'stopped' : `exit ${code}`}`);
}

// Enabling or disabling keeps the credential and the Selected models. The
// State write also makes the gateway ask for the login again, which is why
// the pane runs Enable after a Login. Resolves to { enabled, reconcileError? }.
async function setProviderEnabled({ provider, enabled, ...inputs }) {
  await updateState(inputs.stateFile, (state) => {
    ensureProviderEntry(state, provider).enabled = enabled;
  });
  return { enabled, ...(await reconcileReporting(inputs)) };
}

// A model is new until a view has shown it; this view still shows it as new.
async function markSeen(stateFile, models) {
  if (models.length === 0) return;
  await updateState(stateFile, (state) => {
    for (const { provider, nativeModel } of models) {
      const entry = ensureProviderEntry(state, provider);
      const seen = Array.isArray(entry.seen) ? entry.seen : [];
      if (!seen.includes(nativeModel)) entry.seen = [...seen, nativeModel];
    }
  });
}

function ensureProviderEntry(state, provider) {
  if (!isJsonObject(state.providers)) state.providers = {};
  if (!isJsonObject(state.providers[provider])) state.providers[provider] = {};
  return state.providers[provider];
}

module.exports = { readPaneView, setModelSelected, saveProviderKey, logoutProvider, setProviderEnabled, logIn };
