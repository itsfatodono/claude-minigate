'use strict';

const { encodeModelId } = require('./model-id.js');
const { OpenCodeCatalogUnavailableError } = require('./opencode-catalog.js');
const { PROVIDERS, isProvider } = require('./providers.js');
const { isSeen } = require('./state.js');

const FETCH_TIMEOUT_MS = 10000;

class CatalogUnavailableError extends Error {}

// `runningProxyUrl()` resolves to the URL of a proxy that answers, waiting while it starts.
// `degraded` holds, by Provider, why its part of the Catalog is missing (`catalogError`)
// or is a copy of an earlier read (`catalogCopy`); the rest of the Catalog stands either way.
async function readCatalog({ runningProxyUrl, opencodeCatalog, state }) {
  const sources = { 'opencode-catalog': () => readOpenCodeModels(opencodeCatalog) };
  const ownCatalogs = Object.keys(PROVIDERS).filter((provider) => PROVIDERS[provider].catalog);
  const [proxyEntries, ...own] = await Promise.all([readProxyModels(runningProxyUrl), ...ownCatalogs.map((provider) => sources[PROVIDERS[provider].catalog]())]);
  const models = [
    ...proxyEntries.map(proxyModel),
    ...ownCatalogs.flatMap((provider, i) => own[i].nativeModels.map((nativeModel) => catalogModel(provider, nativeModel))),
  ]
    .filter(Boolean)
    .map((model) => ({ ...model, isNew: !isSeen(state, model.provider, model.nativeModel) }));
  const degraded = Object.fromEntries(ownCatalogs.flatMap((provider, i) => (own[i].degraded ? [[provider, own[i].degraded]] : [])));
  return { models, degraded };
}

async function readProxyModels(runningProxyUrl) {
  let url;
  try {
    url = await runningProxyUrl();
  } catch (error) {
    throw new CatalogUnavailableError(`cannot read the Catalog: ${error.message}`);
  }
  let body;
  try {
    const res = await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (error) {
    throw new CatalogUnavailableError(`cannot read the Catalog from the proxy at ${url}: ${error.cause?.code || error.message}`);
  }
  if (!Array.isArray(body?.data)) throw new CatalogUnavailableError(`the proxy at ${url} answered /v1/models without a model list`);
  return body.data;
}

// Claude Code can drive only a model that takes text and calls tools.
async function readOpenCodeModels(opencodeCatalog) {
  try {
    const { models, readAt, copyReason } = await opencodeCatalog.read();
    const nativeModels = [...models.values()].filter(drivable).map((entry) => entry.id);
    return { nativeModels, degraded: copyReason ? { catalogCopy: { readAt, reason: copyReason } } : null };
  } catch (error) {
    if (!(error instanceof OpenCodeCatalogUnavailableError)) throw error;
    return { nativeModels: [], degraded: { catalogError: error.message } };
  }
}

function drivable(entry) {
  return entry.capabilities?.tools?.supported === true && Array.isArray(entry.modalities?.input) && entry.modalities.input.includes('text');
}

// The proxy names the Provider only inside `display_name`: "<id> (<provider>)".
// It also lists models of a Provider with a Catalog of its own, which come from there instead.
function proxyModel(entry) {
  if (typeof entry?.id !== 'string' || typeof entry.display_name !== 'string') return null;
  const provider = /\(([^()]+)\)$/.exec(entry.display_name)?.[1];
  return isProvider(provider) && !PROVIDERS[provider].catalog ? catalogModel(provider, entry.id) : null;
}

// Ids carry [1m] so Claude Code does not warn that it guesses the window;
// the Context sentry guards the real one.
function catalogModel(provider, nativeModel) {
  const id = encodeModelId({ provider, nativeModel, oneMillion: true });
  return id ? { provider, nativeModel, id } : null;
}

module.exports = { readCatalog, CatalogUnavailableError };
