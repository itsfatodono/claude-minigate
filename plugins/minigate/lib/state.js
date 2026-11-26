'use strict';

// Only the pane's commands write State; the gateway reads it on every request, so a change applies to the next one.
// { providers: { <provider>: { enabled, selected: [native id], seen: [native id shown], transforms: { <name>: bool } } }, turnedOff }
const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.js');
const { isJsonObject } = require('./json-object.js');
const { bareNativeModel } = require('./model-id.js');

class StateUnreadableError extends Error {}

async function readState(file) {
  let text;
  let stamp;
  try {
    const stat = await fs.promises.stat(file);
    stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    text = await fs.promises.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { providers: {}, turnedOff: false, stamp: 'none' };
    throw new StateUnreadableError(`cannot read ${file}: ${error.code || error.message}`);
  }
  const parsed = parseState(file, text);
  const providers = isJsonObject(parsed.providers) ? parsed.providers : {};
  return { providers, turnedOff: parsed.turnedOff === true, stamp };
}

function parseState(file, text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StateUnreadableError(`${file} is not valid JSON`);
  }
  if (!isJsonObject(parsed)) throw new StateUnreadableError(`${file} does not hold a JSON object`);
  if (isJsonObject(parsed.providers)) {
    for (const [provider, entry] of Object.entries(parsed.providers)) {
      if (isJsonObject(entry)) withBareNativeModels(provider, entry);
    }
  }
  return parsed;
}

function withBareNativeModels(provider, entry) {
  for (const list of ['selected', 'seen']) {
    if (Array.isArray(entry[list])) entry[list] = [...new Set(entry[list].map((id) => bareNativeModel(provider, id)))];
  }
}

const updates = new Map();

// Serialised only within this process: the pane runs its commands one at a
// time, so no other writer races them.
function updateState(file, change) {
  const previous = updates.get(file) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => replaceState(file, change));
  updates.set(file, next);
  return next.finally(() => {
    if (updates.get(file) === next) updates.delete(file);
  });
}

async function replaceState(file, change) {
  let state = {};
  try {
    state = parseState(file, await fs.promises.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error instanceof StateUnreadableError ? error : new StateUnreadableError(`cannot read ${file}: ${error.code || error.message}`);
  }
  change(state);
  writeFileAtomic(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

// An unreadable State counts as on: admission then refuses every Minigate model id itself.
async function isTurnedOff(file) {
  try {
    return (await readState(file)).turnedOff;
  } catch (error) {
    if (error instanceof StateUnreadableError) return false;
    throw error;
  }
}

function isEnabled(state, provider) {
  return state.providers[provider]?.enabled === true;
}

function isSelected(state, provider, nativeModel) {
  const selected = state.providers[provider]?.selected;
  return Array.isArray(selected) && selected.includes(nativeModel);
}

function isSeen(state, provider, nativeModel) {
  const seen = state.providers[provider]?.seen;
  return Array.isArray(seen) && seen.includes(nativeModel);
}

module.exports = { readState, updateState, isTurnedOff, isEnabled, isSelected, isSeen, StateUnreadableError };
