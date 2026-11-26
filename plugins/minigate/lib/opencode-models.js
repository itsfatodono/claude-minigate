'use strict';

// OpenCode Go's own model catalog, the one Provider API that reports what the
// proxy's model list leaves out (context limit, effort levels). It needs no
// key. Kept in memory only.
const { modelName } = require('./model-id.js');

const TTL_MS = 60 * 60 * 1000;
// A failed fetch is not retried on every request, but soon.
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 5000;

function createOpenCodeModels({ url, now = Date.now }) {
  let catalog = null;

  // One fetch in flight at a time; every caller shares it.
  function models() {
    if (catalog && now() < catalog.expires) return catalog.models;
    const fetched = fetchModels(url).then(
      (found) => found,
      (error) => {
        console.error(`minigate: cannot read the OpenCode Go model catalog: ${error.message}`);
        catalog = { models: Promise.resolve(new Map()), expires: now() + RETRY_MS };
        return new Map();
      },
    );
    catalog = { models: fetched, expires: now() + TTL_MS };
    return fetched;
  }

  return {
    // The catalog entry for a decoded OpenCode model id, null when the
    // catalog is unavailable or does not list the model.
    async find(model) {
      return (await models()).get(modelName(model)) ?? null;
    },
  };
}

async function fetchModels(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const parsed = await res.json();
  const models = new Map();
  for (const model of Array.isArray(parsed?.data) ? parsed.data : []) {
    if (typeof model?.id === 'string') models.set(model.id, model);
  }
  return models;
}

module.exports = { createOpenCodeModels };
