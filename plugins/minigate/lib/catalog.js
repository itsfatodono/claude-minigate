'use strict';

const { encodeModelId, modelName } = require('./model-id.js');
const { fetchOpenCodeModels } = require('./opencode-models.js');
const { isProvider } = require('./providers.js');
const { isSeen } = require('./state.js');

const FETCH_TIMEOUT_MS = 10000;

class CatalogUnavailableError extends Error {}

async function readCatalog({ proxyUrl, opencodeModelsUrl, state }) {
  const [entries, opencodeModels] = await Promise.all([readProxyModels(proxyUrl), fetchOpenCodeModels(opencodeModelsUrl).catch(() => null)]);
  return entries.flatMap((entry) => {
    const model = catalogModel(entry);
    if (!model) return [];
    if (model.provider === 'opencode' && opencodeModels && !opencodeModels.has(modelName(model))) return [];
    return [{ ...model, isNew: !isSeen(state, model.provider, model.nativeModel) }];
  });
}

async function readProxyModels(proxyUrl) {
  let body;
  try {
    const res = await fetch(`${proxyUrl}/v1/models`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (error) {
    throw new CatalogUnavailableError(`cannot read the model list from the proxy at ${proxyUrl}: ${error.cause?.code || error.message}`);
  }
  if (!Array.isArray(body?.data)) throw new CatalogUnavailableError(`the proxy at ${proxyUrl} answered /v1/models without a model list`);
  return body.data;
}

// The proxy names the Provider only inside `display_name`: "<id> (<provider>)".
// Ids carry [1m] so Claude Code does not warn that it guesses the window;
// the Context sentry guards the real one.
function catalogModel(entry) {
  if (typeof entry?.id !== 'string' || typeof entry.display_name !== 'string') return null;
  const match = /\(([^()]+)\)$/.exec(entry.display_name);
  const provider = match?.[1];
  if (!isProvider(provider)) return null;
  const id = encodeModelId({ provider, nativeModel: entry.id, oneMillion: true });
  if (!id) return null;
  return { provider, nativeModel: entry.id, id };
}

module.exports = { readCatalog, CatalogUnavailableError };
