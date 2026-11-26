'use strict';

// The Catalog: every model the proxy offers right now, read from its
// `GET /v1/models`. Nothing is kept between reads; State only remembers which
// models the user has already seen, so the rest can be shown as new.
const { encodeModelId } = require('./model-id.js');
const { isProvider } = require('./providers.js');
const { isSeen } = require('./state.js');

const FETCH_TIMEOUT_MS = 10000;

class CatalogUnavailableError extends Error {}

// Resolves to [{ provider, nativeModel, id, isNew }] in the proxy's order.
async function readCatalog({ proxyUrl, state }) {
  let body;
  try {
    const res = await fetch(`${proxyUrl}/v1/models`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (error) {
    throw new CatalogUnavailableError(`cannot read the model list from the proxy at ${proxyUrl}: ${error.cause?.code || error.message}`);
  }
  if (!Array.isArray(body?.data)) throw new CatalogUnavailableError(`the proxy at ${proxyUrl} answered /v1/models without a model list`);
  return body.data.flatMap((entry) => {
    const model = catalogModel(entry);
    return model ? [{ ...model, isNew: !isSeen(state, model.provider, model.nativeModel) }] : [];
  });
}

// The proxy names the Provider only inside `display_name`: "<id> (<provider>)".
// Entries that can have no Minigate model id are dropped. Ids carry [1m], so
// Claude Code knows the window instead of warning that it guesses one; the
// Context sentry guards a smaller real window.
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
