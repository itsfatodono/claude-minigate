'use strict';

// Stands in for the `claude` binary: `node fake-claude.js <config file> ...`.
// The config file gives `{ version, models: { <alias>: <model> } }`; a missing
// file or version makes `--version` fail, like a Claude Code that is not
// installed. Every call is appended to `<config file>.calls`.
//
// Like the real Claude Code, an alias probe reports in its `system/init` event
// the model the alias resolves to, and a settings.json in CLAUDE_CONFIG_DIR or
// an ANTHROPIC_DEFAULT_<ALIAS>_MODEL variable overrides that resolution.
const fs = require('node:fs');
const path = require('node:path');

const [configFile, ...args] = process.argv.slice(2);
fs.appendFileSync(`${configFile}.calls`, `${args.join(' ')}\n`);
let config = {};
try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch {}

if (!config.version) {
  console.error('claude: command not found');
  process.exit(127);
}
if (args[0] === '--version') {
  console.log(`${config.version} (Claude Code)`);
  process.exit(0);
}

const alias = args[args.indexOf('--model') + 1];
const key = `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`;
let settingsEnv = {};
try { settingsEnv = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).env || {}; } catch {}
const model = settingsEnv[key] ?? process.env[key] ?? config.models?.[alias];
if (!model) {
  console.error(`unknown alias ${alias}`);
  process.exit(1);
}
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', model, cwd: process.cwd() }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: `ran ${input.trim()}` }));
  process.exit(0);
});
