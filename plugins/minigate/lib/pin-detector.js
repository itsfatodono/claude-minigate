'use strict';

// Asks the installed Claude Code which model each alias resolves to, once per Claude Code version.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { writeFileAtomic } = require('./atomic-file.js');

const PIN_ALIASES = Object.freeze(['opus', 'sonnet', 'fable']);
const PROBE_TIMEOUT_MS = 15000;
const OUTPUT_LIMIT = 256 * 1024;
// Old pins stay ours, so turning minigate off still recognises a value an
// earlier Claude Code version made it write.
const RETIRED_LIMIT = 16;

// Resolves to { <alias>: '<model>[1m]' } for every alias with a known pin. An
// alias the current version could not be probed for keeps its last pin and is
// probed again next time; an alias never detected has none.
async function detectPins({ claudeCommand, file, timeoutMs = PROBE_TIMEOUT_MS }) {
  const record = readRecord(file);
  const version = await claudeVersion(claudeCommand, timeoutMs);
  const stale = version ? PIN_ALIASES.filter((alias) => record.pins[alias]?.cliVersion !== version) : [];
  if (stale.length > 0) {
    const detected = await probeAliases(claudeCommand, stale, timeoutMs);
    let changed = false;
    for (const [index, alias] of stale.entries()) {
      if (!detected[index]) continue;
      const previous = record.pins[alias]?.model;
      if (previous && previous !== detected[index]) record.retired[alias] = [previous, ...(record.retired[alias] || []).filter((model) => model !== previous)].slice(0, RETIRED_LIMIT);
      record.pins[alias] = { model: detected[index], cliVersion: version };
      changed = true;
    }
    if (changed) writeFileAtomic(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  }
  return Object.fromEntries(Object.entries(record.pins).map(([alias, { model }]) => [alias, model]));
}

// { <alias>: [<model>, ...] }: every pin value minigate may have written.
function ownedPins(file) {
  const record = readRecord(file);
  return Object.fromEntries(PIN_ALIASES.map((alias) => [alias, [record.pins[alias]?.model, ...(record.retired[alias] || [])].filter(Boolean)]));
}

// A missing or unreadable record only means the aliases get probed again.
function readRecord(file) {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    saved = null;
  }
  const record = { pins: {}, retired: {} };
  for (const alias of PIN_ALIASES) {
    const entry = saved?.pins?.[alias];
    const model = pinFor(alias, entry?.model);
    if (model && typeof entry.cliVersion === 'string') record.pins[alias] = { model, cliVersion: entry.cliVersion };
    const retired = Array.isArray(saved?.retired?.[alias]) ? saved.retired[alias].map((value) => pinFor(alias, value)).filter(Boolean) : [];
    if (retired.length > 0) record.retired[alias] = retired;
  }
  return record;
}

// Accepts only a Claude model id of the alias's own family, so a stray value
// in Claude Code's output can never be written into settings.json.
function pinFor(alias, model) {
  const concrete = typeof model === 'string' ? model.replace(/\[1m\]$/i, '') : '';
  if (!/^claude-[a-z0-9][a-z0-9._-]*$/i.test(concrete)) return null;
  if (!new RegExp(`(?:^|-)${alias}(?:-|$)`, 'i').test(concrete)) return null;
  return `${concrete}[1m]`;
}

async function claudeVersion(claudeCommand, timeoutMs) {
  const { code, output } = await run(claudeCommand, ['--version'], { timeoutMs });
  const version = output.trim();
  return code === 0 && version ? version : null;
}

// `/model <alias>` is a local command, so a probe sends no request; the local
// server answers 404 to anything that slips through.
async function probeAliases(claudeCommand, aliases, timeoutMs) {
  // Claude Code applies the env of a settings.json in its config dir to the
  // alias, which would hand back minigate's own pin. An empty one cannot.
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-pin-probe-'));
  const server = http.createServer((req, res) => {
    res.writeHead(req.method === 'HEAD' ? 204 : 404);
    res.end();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const env = probeEnv(`http://127.0.0.1:${server.address().port}`, configDir);
    return await Promise.all(aliases.map(async (alias) => {
      const { code, output } = await run(claudeCommand, ['--bare', '--no-session-persistence', '--model', alias, '-p', '--output-format', 'stream-json', '--verbose'], { env, input: `/model ${alias}\n`, timeoutMs });
      return code === 0 ? initModel(alias, output) : null;
    }));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

// Without the user's credentials, model overrides and wiring, the alias
// resolves the way this Claude Code version resolves it by default.
function probeEnv(endpoint, configDir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CODE_USE_)/i.test(name)));
  const noProxy = [env.NO_PROXY, env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  return {
    ...env,
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_BASE_URL: endpoint,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

function initModel(alias, output) {
  for (const line of output.split(/\r?\n/)) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type === 'system' && event.subtype === 'init') return pinFor(alias, event.model);
  }
  return null;
}

// Resolves to { code, output } with stdout and stderr together; code is null
// when the command could not start, ran too long or printed too much.
function run([command, ...leading], args, { env = process.env, input = '', timeoutMs }) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    let child;
    try {
      // An npm-installed Claude Code on Windows is a .cmd, which only a shell can start.
      child = spawn(command, [...leading, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win, shell: win && !/\.exe$/i.test(command) });
    } catch {
      return resolve({ code: null, output: '' });
    }
    let output = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output });
    };
    const timer = setTimeout(() => { killTree(child); finish(null); }, timeoutMs);
    const read = (chunk) => {
      output += chunk;
      if (output.length > OUTPUT_LIMIT) { killTree(child); finish(null); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.stdin.on('error', () => {});
    child.once('error', () => finish(null));
    child.once('close', (code) => finish(code));
    child.stdin.end(input);
  });
}

function killTree(child) {
  if (!child.pid || child.exitCode != null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

module.exports = { detectPins, ownedPins, PIN_ALIASES };
