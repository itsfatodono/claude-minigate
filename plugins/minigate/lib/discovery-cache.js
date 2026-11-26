'use strict';

// Claude Code's gateway discovery cache, `<claude dir>/cache/gateway-models.json`:
// { baseUrl, fetchedAt, models: [{ id, display_name }] }. Claude Code reads it
// at startup, and only when `baseUrl` is the ANTHROPIC_BASE_URL it runs with;
// with an OAuth login it never refreshes it itself. minigate owns only the
// `claude-mg-*` entries; any other entry stays as it is.
const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.js');
const { isMinigateModelId, modelName } = require('./model-id.js');
const { isJsonObject } = require('./json-object.js');

// Returns 'wrote', 'unchanged', or 'absent' when there is nothing to write.
// An unchanged file is not rewritten, so Claude Code's `fetchedAt` stays put.
function syncDiscoveryCache(file, { baseUrl, models }, now = Date.now) {
  const current = readCache(file);
  const kept = (current?.models ?? []).filter((entry) => !isMinigateModelId(entry?.id));
  const ours = [...models].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(entry);
  const next = { baseUrl: baseUrl ?? current?.baseUrl, models: [...kept, ...ours] };
  if (!current && ours.length === 0) return 'absent';
  if (current && current.baseUrl === next.baseUrl && JSON.stringify(current.models) === JSON.stringify(next.models)) return 'unchanged';
  writeFileAtomic(file, `${JSON.stringify({ baseUrl: next.baseUrl, fetchedAt: now(), models: next.models }, null, 2)}\n`, { mode: 0o600 });
  return 'wrote';
}

function entry(model) {
  return { id: model.id, display_name: `${modelName(model)} (${model.provider})` };
}

// A cache that cannot be read is Claude Code's to rebuild; minigate starts it over.
function readCache(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return null;
  }
  if (!isJsonObject(parsed)) return null;
  return { baseUrl: parsed.baseUrl, models: Array.isArray(parsed.models) ? parsed.models : [] };
}

module.exports = { syncDiscoveryCache };
