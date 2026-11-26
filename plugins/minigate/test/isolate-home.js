'use strict';

// Preloaded with --require into the test runner and every test file's process:
// a test that forgets to isolate itself writes into a throwaway HOME, never
// into the real ~/.claude or ~/.config.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-test-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
// The live gateway's ports must never be reached from a test.
process.env.MINIGATE_ROUTER_PORT = '0';
process.env.MINIGATE_PROXY_PORT = '0';
process.env.MINIGATE_ANTHROPIC_UPSTREAM = 'http://127.0.0.1:9';
// A gateway started by a test must never download the real proxy from GitHub.
process.env.MINIGATE_PROXY_RELEASE_URL = 'http://127.0.0.1:9';
// Nor fetch the real OpenCode Go model catalog.
process.env.MINIGATE_OPENCODE_MODELS_URL = 'http://127.0.0.1:9';
// Nor start the developer's installed Claude Code.
process.env.MINIGATE_CLAUDE_BIN = path.join(home, 'no-claude-under-test');
process.on('exit', () => {
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
});
