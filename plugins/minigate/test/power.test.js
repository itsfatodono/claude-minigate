'use strict';

// Seam 2: "Turn off minigate" and turning it back on, over a temp Claude
// config dir. The gateway is a stand-in here; its modes are relay-mode.test.js's
// part and its processes gateway-lifecycle.test.js's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startReconcilerHarness } = require('./support/reconciler.js');
const { readPaneView } = require('../lib/pane-commands.js');
const { turnOff, turnOn } = require('../lib/power.js');

const CC_2_1_332 = { version: '2.1.332', models: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', fable: 'claude-fable-5-2' } };
const FOREIGN_CACHE_ENTRY = { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' };

async function harness(t) {
  const h = await startReconcilerHarness();
  t.after(h.close);
  const calls = [];
  const gateway = {
    apply: async () => { calls.push('apply'); },
    start: async () => { calls.push('start'); },
  };
  return { ...h, gateway, gatewayCalls: calls };
}

// A user with minigate wired: two Selected models of logged-in Providers,
// pins, a key, an agent and settings of their own.
async function wiredUser(h) {
  h.setClaude(CC_2_1_332);
  h.setAuth({ codex: 0 });
  h.writeKey('opencode', 'oc_sk_test');
  h.writeJson(h.settingsFile, { model: 'opus', env: { MY_VAR: 'x' } });
  h.writeJson(h.discoveryFile, { baseUrl: 'http://127.0.0.1:18764', fetchedAt: 1, models: [FOREIGN_CACHE_ENTRY] });
  h.writeAgent('notes.md', 'keep me\n');
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, opencode: { enabled: true, selected: ['opencode-go/glm-5'] } } });
  await h.reconcile();
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md', 'notes.md', 'opencode-glm-5.md']);
}

test('turning off undoes wiring, pins, marked agents and claude-mg discovery entries, then has the gateway apply it', async (t) => {
  const h = await harness(t);
  await wiredUser(h);

  await turnOff({ ...h.inputs, gateway: h.gateway });

  assert.deepEqual(h.agentFiles(), ['notes.md']);
  assert.deepEqual(h.readJson(h.discoveryFile).models, [FOREIGN_CACHE_ENTRY]);
  assert.deepEqual(h.readJson(h.settingsFile), { model: 'opus', env: { MY_VAR: 'x' } });
  assert.deepEqual(h.gatewayCalls, ['apply']);
});

test('turning off keeps credentials and the selection', async (t) => {
  const h = await harness(t);
  await wiredUser(h);

  await turnOff({ ...h.inputs, gateway: h.gateway });

  assert.equal(fs.readFileSync(path.join(h.home, '.config', 'minigate', 'keys', 'opencode'), 'utf8'), 'oc_sk_test');
  assert.deepEqual(h.authCalls().filter((call) => !call.endsWith('auth status')), []);
  assert.deepEqual(h.readStateFile().providers, { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, opencode: { enabled: true, selected: ['opencode-go/glm-5'] } });
});

test('while turned off, reconciling leaves Claude Code unwired and asks no Provider or proxy', async (t) => {
  const h = await harness(t);
  await wiredUser(h);
  await turnOff({ ...h.inputs, gateway: h.gateway });
  const callsBefore = h.authCalls().length;
  await h.proxy.close();

  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['notes.md']);
  assert.deepEqual(h.readJson(h.settingsFile), { model: 'opus', env: { MY_VAR: 'x' } });
  assert.equal(h.authCalls().length, callsBefore);
});

test('turning back on starts the gateway and restores the previous selection, wiring and pins without a login', async (t) => {
  const h = await harness(t);
  await wiredUser(h);
  const wiredSettings = h.readJson(h.settingsFile);
  const wiredCache = h.readJson(h.discoveryFile).models;
  await turnOff({ ...h.inputs, gateway: h.gateway });

  const result = await turnOn({ ...h.inputs, gateway: h.gateway });

  assert.deepEqual(result, { turnedOff: false });
  assert.deepEqual(h.gatewayCalls, ['apply', 'start']);
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md', 'notes.md', 'opencode-glm-5.md']);
  assert.deepEqual(h.readJson(h.settingsFile), wiredSettings);
  assert.deepEqual(h.readJson(h.discoveryFile).models, wiredCache);
  assert.equal(h.readStateFile().turnedOff, undefined);
  assert.deepEqual(h.authCalls().filter((call) => !call.endsWith('auth status')), []);
});

test('the pane view of a turned-off minigate says so and asks no Provider or proxy', async (t) => {
  const h = await harness(t);
  await wiredUser(h);
  await turnOff({ ...h.inputs, gateway: h.gateway });
  const callsBefore = h.authCalls().length;
  await h.proxy.close();

  const view = await readPaneView(h.inputs);

  assert.deepEqual(view, { turnedOff: true, providers: [] });
  assert.equal(h.authCalls().length, callsBefore);
});
