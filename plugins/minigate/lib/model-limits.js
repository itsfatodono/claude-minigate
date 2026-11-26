'use strict';

// A non-Claude model's context limit in tokens, only from where its Provider
// reports one (providers.js `contextLimit`). The proxy's errors carry no
// numbers, so every other model has no limit.
const fs = require('node:fs');
const { PROVIDERS } = require('./providers.js');

// `opencodeModels` is the shared OpenCode Go catalog (opencode-models.js).
function createModelLimits({ opencodeModels, grokModelsCache }) {
  const sources = {
    'grok-models-cache': (model) => grokLimit(grokModelsCache, model.nativeModel),
    'opencode-catalog': async (model) => positiveTokens((await opencodeModels.find(model))?.limit?.context),
  };

  // `model` is a decoded Minigate model id; null when its Provider reports no limit for it.
  async function limitOf(model) {
    const source = PROVIDERS[model.provider].contextLimit;
    return source ? sources[source](model) : null;
  }

  return { limitOf };
}

// Read on every use: the Grok CLI rewrites it whenever it refreshes its catalog.
// Shape: { "models": { "<id>": { "info": { "id", "context_window", ... } } } }.
async function grokLimit(file, nativeModel) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return null;
  }
  const entry = parsed?.models?.[nativeModel];
  return positiveTokens((entry?.info ?? entry)?.context_window);
}

function positiveTokens(value) {
  const tokens = Number(value);
  return Number.isInteger(tokens) && tokens > 0 ? tokens : null;
}

module.exports = { createModelLimits };
