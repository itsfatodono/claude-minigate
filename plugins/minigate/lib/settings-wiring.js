'use strict';

// minigate's wiring in Claude Code's global settings.json: the `env` keys that
// send Claude Code to the Router, make it read the discovery cache, and pin
// the Opus, Sonnet and Fable aliases. Wiring overwrites whatever those keys
// held; unwiring removes a key only while it still holds a value minigate
// wrote, so someone else's later wiring survives.
const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.js');
const { isJsonObject } = require('./json-object.js');

class SettingsUnreadableError extends Error {}

// Read before anything else on disk changes, so a broken file stops the run.
function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new SettingsUnreadableError(`cannot read ${file}: ${error.code || error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SettingsUnreadableError(`${file} is not valid JSON; fix it and try again`);
  }
  if (!isJsonObject(parsed)) throw new SettingsUnreadableError(`${file} does not hold a JSON object`);
  return parsed;
}

// Returns 'wrote' or 'unchanged'. `settings` is what readSettings returned;
// `pins` maps an alias to its pin and `ownedPins` an alias to every pin value
// minigate may have written there.
function syncWiring(file, settings, { wired, routerUrl, pins, ownedPins }) {
  const env = { ...settings.env };
  for (const [key, value] of Object.entries(wiringEnv(routerUrl))) {
    if (wired) env[key] = value;
    else if (env[key] === value) delete env[key];
  }
  // The retired socket wiring of model-gateway would send Claude Code past the Router.
  if (wired) delete env.ANTHROPIC_UNIX_SOCKET;
  for (const alias of Object.keys(ownedPins)) {
    const key = `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`;
    if (wired && pins[alias]) env[key] = pins[alias];
    else if (ownedPins[alias].includes(env[key])) delete env[key];
  }
  const next = { ...settings, env };
  if (Object.keys(env).length === 0) delete next.env;
  if (JSON.stringify(next) === JSON.stringify(settings)) return 'unchanged';
  writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  return 'wrote';
}

function wiringEnv(routerUrl) {
  return {
    ANTHROPIC_BASE_URL: routerUrl,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
    // Codex answers are cut at Claude Code's default of 32000.
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000',
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
  };
}

module.exports = { readSettings, syncWiring, SettingsUnreadableError };
