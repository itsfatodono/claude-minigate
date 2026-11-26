'use strict';

const { admit } = require('./admission.js');
const { createContextSentry } = require('./context-sentry.js');
const { createEffortTables, requestedEffort, rejectedEfforts } = require('./effort-clamp.js');
const { createLearned } = require('./learned.js');
const { createModelLimits } = require('./model-limits.js');
const { createOpenCodeCatalog } = require('./opencode-catalog.js');
const { createOpenCodeCatalogCache } = require('./opencode-catalog-cache.js');
const { transformRequest } = require('./request-transforms.js');

function createMinigateRequests({ stateFile, auth, learnedFile, providerSettings }) {
  const opencodeCatalog = createOpenCodeCatalogCache(createOpenCodeCatalog(providerSettings));
  const sentry = createContextSentry({ limits: createModelLimits({ opencodeCatalog, grokModelsCache: providerSettings.grokModelsCache }) });
  const effortLevels = createEffortTables({ opencodeCatalog });
  const learned = createLearned({ file: learnedFile });

  async function prepare({ id, request, path, headers }) {
    const admitted = await admit(id, { stateFile, auth });
    if (admitted.reason) return { refusal: admitted, model: admitted.model };
    const { model, providerState, key } = admitted;
    const original = { ...request, model: model.nativeModel };
    let context = { model, providerState, effortLevels: await effortLevels(model), unsupportedEfforts: await learned.unsupportedEfforts(model) };
    const transformed = transformRequest(original, context);
    if (transformed.refusal) return { refusal: transformed.refusal, model };
    const guarded = await sentry.check({ model, path, headers, request: transformed.payload });
    if (guarded.refusal) return { refusal: guarded.refusal, model };

    let sent = transformed.payload;
    // An effort the upstream rejects is ruled out for the model and the same
    // request is transformed again, until one is accepted or none is left.
    const resend = async (status, answered) => {
      const rejected = rejectedEfforts(status, answered, requestedEffort(sent));
      if (!rejected) return null;
      context = { ...context, unsupportedEfforts: await learned.ruleOutEfforts(model, rejected) };
      const again = transformRequest(original, context);
      // Unchanged when the clamp is off for the Provider: the upstream's answer stands.
      if (again.refusal || requestedEffort(again.payload) === requestedEffort(sent)) return null;
      sent = again.payload;
      return serialize(sent);
    };
    return {
      model,
      key,
      body: serialize(sent),
      watch: { ...guarded.watch, resend },
      efforts: () => ({ requestedEffort: requestedEffort(original) ?? undefined, effort: requestedEffort(sent) ?? undefined }),
    };
  }

  return { prepare };
}

function serialize(payload) {
  return Buffer.from(JSON.stringify(payload));
}

module.exports = { createMinigateRequests };
