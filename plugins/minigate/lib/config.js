'use strict';

// Where minigate listens, where it sends traffic and where it keeps its files.
// Every network endpoint can be overridden from the environment so tests and
// side-by-side runs never touch the default ports.
const os = require('node:os');
const path = require('node:path');

const DEFAULT_ROUTER_PORT = 18764;
const DEFAULT_PROXY_PORT = 18765;
const DEFAULT_ANTHROPIC_UPSTREAM = 'https://api.anthropic.com';
const DEFAULT_OPENCODE_MODELS_URL = 'https://opencode.ai/inference/go/v1/models';

function loadConfig(env = process.env) {
  const configDir = env.MINIGATE_CONFIG_DIR || path.join(os.homedir(), '.config', 'minigate');
  return {
    routerPort: port(env.MINIGATE_ROUTER_PORT, DEFAULT_ROUTER_PORT, 'MINIGATE_ROUTER_PORT'),
    proxyPort: port(env.MINIGATE_PROXY_PORT, DEFAULT_PROXY_PORT, 'MINIGATE_PROXY_PORT'),
    anthropicUpstream: env.MINIGATE_ANTHROPIC_UPSTREAM || DEFAULT_ANTHROPIC_UPSTREAM,
    configDir,
    stateFile: path.join(configDir, 'state.json'),
    learnedFile: path.join(configDir, 'learned.json'),
    keysDir: path.join(configDir, 'keys'),
    routeLogFile: path.join(configDir, 'logs', 'routes.jsonl'),
    gatewayLogFile: path.join(configDir, 'logs', 'gateway.log'),
    proxyLogFile: path.join(configDir, 'logs', 'proxy.log'),
    proxyPidFile: path.join(configDir, 'proxy.pid'),
    proxyDir: path.join(configDir, 'proxy'),
    pinsFile: path.join(configDir, 'pins.json'),
    claudeBin: env.MINIGATE_CLAUDE_BIN || 'claude',
    // How long a turned-off gateway keeps relaying without a request before it exits.
    relayIdleMs: milliseconds(env.MINIGATE_RELAY_IDLE_MS, 30 * 60 * 1000, 'MINIGATE_RELAY_IDLE_MS'),
    // Claude Code's own config dir, where the Reconciler writes.
    claudeDir: env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    // Unset means the pinned version's GitHub release.
    proxyReleaseUrl: env.MINIGATE_PROXY_RELEASE_URL || undefined,
    // Where the Context sentry reads context limits; the Grok file is the Grok CLI's, read only.
    opencodeModelsUrl: env.MINIGATE_OPENCODE_MODELS_URL || DEFAULT_OPENCODE_MODELS_URL,
    grokModelsCache: path.join(os.homedir(), '.grok', 'models_cache.json'),
  };
}

// 0 is a valid value: it asks the OS for a free port.
function port(raw, fallback, name) {
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name} must be a port number, got ${JSON.stringify(raw)}`);
  return value;
}

function milliseconds(raw, fallback, name) {
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive number of milliseconds, got ${JSON.stringify(raw)}`);
  return value;
}

module.exports = { loadConfig };
