'use strict';

// Minigate model ids: `claude-mg-<provider>-<model>[1m]`, where <model> is the
// Native model id without its Provider's `nativePrefix`. Provider names hold
// no hyphen, so the first hyphen after the prefix ends the provider.
const { PROVIDERS, isProvider } = require('./providers.js');

const PREFIX = 'claude-mg-';
const ONE_MILLION = /\[1m\]$/i;
// Claude Code treats an id containing one of these as that Claude family.
const CLAUDE_FAMILY = /opus|sonnet|haiku|fable/i;
// Generated agents are files named after the id, so it must be a safe file name.
const SAFE_MODEL = /^[a-z0-9][a-z0-9._-]*$/i;

// null when the model can have no Minigate model id.
function encodeModelId({ provider, nativeModel, oneMillion = false }) {
  const model = modelName({ provider, nativeModel });
  if (!model || !SAFE_MODEL.test(model) || CLAUDE_FAMILY.test(model)) return null;
  return `${PREFIX}${shortModelId({ provider, nativeModel })}${oneMillion ? '[1m]' : ''}`;
}

// null for anything encodeModelId would not have produced.
function decodeModelId(id) {
  if (!isMinigateModelId(id)) return null;
  const oneMillion = ONE_MILLION.test(id);
  const rest = id.slice(PREFIX.length).replace(ONE_MILLION, '');
  const hyphen = rest.indexOf('-');
  if (hyphen < 0) return null;
  const provider = rest.slice(0, hyphen);
  if (!isProvider(provider)) return null;
  const decoded = { provider, nativeModel: (PROVIDERS[provider].nativePrefix ?? '') + rest.slice(hyphen + 1), oneMillion };
  return encodeModelId(decoded) === null ? null : decoded;
}

function isMinigateModelId(id) {
  return typeof id === 'string' && id.startsWith(PREFIX);
}

// The <model> part of the id, which is also how the model is shown: the
// Native model id without its Provider's prefix. null when it has not that prefix.
function modelName({ provider, nativeModel }) {
  if (!isProvider(provider) || typeof nativeModel !== 'string') return null;
  const nativePrefix = PROVIDERS[provider].nativePrefix ?? '';
  return nativeModel.startsWith(nativePrefix) ? nativeModel.slice(nativePrefix.length) : null;
}

// `<provider>-<model>`: the id without `claude-mg-` and [1m].
function shortModelId(model) {
  return `${model.provider}-${modelName(model)}`;
}

module.exports = { encodeModelId, decodeModelId, isMinigateModelId, modelName, shortModelId };
