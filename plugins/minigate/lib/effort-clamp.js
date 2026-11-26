'use strict';

const { PROVIDERS } = require('./providers.js');

const LEVELS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function requestedEffort(payload) {
  const effort = payload?.output_config?.effort;
  return typeof effort === 'string' ? effort : null;
}

// effortLevels(model) resolves to the levels the model takes: [] means a fixed
// level, null that its Provider has no table (providers.js `effortLevels`).
function createEffortTables({ opencodeCatalog }) {
  const sources = {
    'opencode-catalog': async (model) => {
      const entry = await opencodeCatalog.find(model);
      if (!entry) return null;
      const levels = entry.capabilities?.reasoning?.effort;
      return Array.isArray(levels) ? levels.filter((level) => typeof level === 'string') : [];
    },
  };
  return async function effortLevels(model) {
    const source = PROVIDERS[model.provider].effortLevels;
    return source ? sources[source](model) : null;
  };
}

function clampEffort(payload, { effortLevels = null, unsupportedEfforts = [] }) {
  const requested = requestedEffort(payload);
  if (requested === null) return payload;
  const supported = (level) => !unsupportedEfforts.includes(level) && (effortLevels === null || effortLevels.includes(level));
  const applied = clampOrder(requested).find(supported) ?? null;
  return applied === requested ? payload : withEffort(payload, applied);
}

function clampOrder(requested) {
  const rank = LEVELS.indexOf(requested);
  if (rank < 0) return [requested];
  return [requested, ...LEVELS.slice(rank + 1), ...LEVELS.slice(0, rank).reverse()];
}

function withEffort(payload, level) {
  if (level !== null) return { ...payload, output_config: { ...payload.output_config, effort: level } };
  const { effort: _removed, ...rest } = payload.output_config;
  const next = { ...payload };
  if (Object.keys(rest).length > 0) next.output_config = rest;
  else delete next.output_config;
  return next;
}

// An error that names the levels the model takes ("...; use high, xhigh, or max")
// rules out every other level at once.
function rejectedEfforts(status, responseBody, sent) {
  if (status !== 400 || sent === null) return null;
  const message = errorMessage(responseBody)?.toLowerCase();
  if (!message) return null;
  const words = message.split(/[^a-z0-9_]+/);
  if (!words.includes('effort') || !words.includes(sent.toLowerCase())) return null;
  const named = message.match(/\b(?:use|supported values?(?: are)?)\b(.*)$/s);
  const allowed = named ? LEVELS.filter((level) => named[1].split(/[^a-z0-9_]+/).includes(level)) : [];
  return allowed.length > 0 ? [...new Set([sent, ...LEVELS.filter((level) => !allowed.includes(level))])] : [sent];
}

function errorMessage(responseBody) {
  try {
    const message = JSON.parse(responseBody.toString('utf8'))?.error?.message;
    return typeof message === 'string' ? message : null;
  } catch {
    return null;
  }
}

module.exports = { createEffortTables, clampEffort, requestedEffort, rejectedEfforts };
