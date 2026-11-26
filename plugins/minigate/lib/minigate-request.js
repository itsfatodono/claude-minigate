'use strict';

// What a request for a Minigate model id goes through before the proxy:
// admission, the Request transforms with the model's effort data, and the
// Context sentry. Nothing here talks to the proxy.
const { admit } = require('./admission.js');
const { createContextSentry } = require('./context-sentry.js');
const { createEffortTables, requestedEffort, rejectedEfforts } = require('./effort-clamp.js');
const { createLearned } = require('./learned.js');
const { createModelLimits } = require('./model-limits.js');
const { createOpenCodeModels } = require('./opencode-models.js');
const { transformRequest } = require('./request-transforms.js');

// `providerModels` says where the Providers' own model data is:
// `opencodeModelsUrl` and `grokModelsCache` (see model-limits.js).
function createMinigateRequests({ stateFile, auth, learnedFile, providerModels }) {
  const opencodeModels = createOpenCodeModels({ url: providerModels.opencodeModelsUrl });
  const sentry = createContextSentry({ limits: createModelLimits({ opencodeModels, grokModelsCache: providerModels.grokModelsCache }) });
  const effortLevels = createEffortTables({ opencodeModels });
  const learned = createLearned({ file: learnedFile });

  // `request` is the parsed body. Resolves to { refusal, model? } or to
  // { model, body, watch, efforts() }: `body` goes to the proxy, `watch` is
  // for the relay, and efforts() says what was asked and what went out last.
  async function prepare({ id, request, path, headers }) {
    const admitted = await admit(id, { stateFile, auth });
    if (admitted.reason) return { refusal: admitted, model: admitted.model };
    const { model, providerState } = admitted;
    const original = { ...request, model: model.nativeModel };
    let context = { model, providerState, effortLevels: await effortLevels(model), unsupportedEfforts: await learned.unsupportedEfforts(model) };
    const transformed = transformRequest(original, context);
    if (transformed.refusal) return { refusal: transformed.refusal, model };
    const guarded = await sentry.check({ model, path, headers, request: transformed.payload });
    if (guarded.refusal) return { refusal: guarded.refusal, model };

    let sent = transformed.payload;
    // An effort the proxy rejects is ruled out for the model and the same
    // request is transformed again, until one is accepted or none is left.
    const resend = async (status, answered) => {
      const rejected = rejectedEfforts(status, answered, requestedEffort(sent));
      if (!rejected) return null;
      context = { ...context, unsupportedEfforts: await learned.ruleOutEfforts(model, rejected) };
      const again = transformRequest(original, context);
      // Unchanged when the clamp is off for the Provider: the proxy's answer stands.
      if (again.refusal || requestedEffort(again.payload) === requestedEffort(sent)) return null;
      sent = again.payload;
      return serialize(sent);
    };
    return {
      model,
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
