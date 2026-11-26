'use strict';

// `claude-mg-<provider>-<model>[1m]`. Provider names hold no hyphen, so the
// first hyphen after the prefix ends the provider.
const { PROVIDERS, isProvider } = require('./providers.js');

const PREFIX = 'claude-mg-';
const ONE_MILLION = /\[1m\]$/i;
// Claude Code treats an id containing one of these as that Claude family.
const CLAUDE_FAMILY = /opus|sonnet|haiku|fable/i;
// Generated agents are files named after the id, so it must be a safe file name.
const SAFE_MODEL = /^[a-z0-9][a-z0-9._-]*$/i;

function encodeModelId({ provider, nativeModel, oneMillion = false }) {
  if (!isProvider(provider) || typeof nativeModel !== 'string' || !SAFE_MODEL.test(nativeModel) || CLAUDE_FAMILY.test(nativeModel)) return null;
  return `${PREFIX}${shortModelId({ provider, nativeModel })}${oneMillion ? '[1m]' : ''}`;
}

function decodeModelId(id) {
  if (!isMinigateModelId(id)) return null;
  const oneMillion = ONE_MILLION.test(id);
  const rest = id.slice(PREFIX.length).replace(ONE_MILLION, '');
  const hyphen = rest.indexOf('-');
  if (hyphen < 0) return null;
  const provider = rest.slice(0, hyphen);
  if (!isProvider(provider)) return null;
  const decoded = { provider, nativeModel: rest.slice(hyphen + 1), oneMillion };
  return encodeModelId(decoded) === null ? null : decoded;
}

function isMinigateModelId(id) {
  return typeof id === 'string' && id.startsWith(PREFIX);
}

function shortModelId({ provider, nativeModel }) {
  return `${provider}-${nativeModel}`;
}

// A Native model id as State or learned.json may hold it, in the form the rest of minigate uses.
function bareNativeModel(provider, stored) {
  const prefix = isProvider(provider) ? PROVIDERS[provider].storedNativePrefix : undefined;
  return prefix && typeof stored === 'string' && stored.startsWith(prefix) ? stored.slice(prefix.length) : stored;
}

module.exports = { encodeModelId, decodeModelId, isMinigateModelId, shortModelId, bareNativeModel };
