'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startReconcilerHarness, openCodeModel } = require('./support/reconciler.js');
const { reconcileReporting } = require('../lib/reconciler.js');

const SOL_AGENT = `---
name: mg-codex-gpt-6.1-sol
description: "General-purpose agent that runs on the model gpt-6.1-sol from the codex provider, through minigate. Hand it any task meant for that model."
model: claude-mg-codex-gpt-6.1-sol[1m]
---

<!-- generated-by: minigate -->

You are a general-purpose agent. Carry out the task you are given completely, using whatever tools it needs, and report back what you did and found.
`;

async function harness(t, options) {
  const h = await startReconcilerHarness(options);
  t.after(h.close);
  return h;
}

test('a Selected model of an enabled, logged-in Provider gets a Generated agent', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md']);
  assert.equal(h.readAgent('codex-gpt-6.1-sol.md'), SOL_AGENT);
});

test('only Selected models of enabled, logged-in Providers get agents', async (t) => {
  const h = await harness(t);
  h.writeState({
    providers: {
      codex: { enabled: true, selected: ['gpt-6.1-sol', 'opus', 'claude-opus-5-5'] },
      grok: { enabled: false, selected: ['grok-4.7'] },
      kimi: { enabled: true, selected: ['kimi-k3'] },
      opencode: { enabled: true, selected: ['glm-5', 'claude-haiku-5-5'] },
    },
  });
  h.setAuth({ codex: 0, grok: 0, kimi: 1 });
  h.writeKey('opencode', 'oc_sk_test');

  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md', 'opencode-glm-5.md']);
  assert.match(h.readAgent('opencode-glm-5.md'), /^name: mg-opencode-glm-5$/m);
  assert.match(h.readAgent('opencode-glm-5.md'), /^model: claude-mg-opencode-glm-5\[1m\]$/m);
  // Disabled Providers are not even asked whether they are logged in.
  assert.deepEqual(h.authCalls().sort(), ['codex auth status', 'kimi auth status']);
});

test('deselecting, disabling and logging out remove the agent', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol', 'gpt-6-astra'] }, kimi: { enabled: true, selected: ['kimi-k3'] }, opencode: { enabled: true, selected: ['glm-5'] } } });
  h.setAuth({ codex: 0, kimi: 0 });
  h.writeKey('opencode', 'oc_sk_test');
  await h.reconcile();
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6-astra.md', 'codex-gpt-6.1-sol.md', 'kimi-kimi-k3.md', 'opencode-glm-5.md']);

  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, kimi: { enabled: false, selected: ['kimi-k3'] }, opencode: { enabled: true, selected: ['glm-5'] } } });
  h.writeKey('opencode', '');
  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md']);
});

test('a model the proxy no longer lists loses its agent', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });
  await h.reconcile();

  h.setCatalog([['gpt-6-astra', 'codex']]);
  await h.reconcile();

  assert.deepEqual(h.agentFiles(), []);
});

test('OpenCode Go agents come from OpenCode Go\'s own catalog: models with tools and text input, whatever the proxy lists', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5', 'hy4', 'claude-haiku-5-5', 'text-embedding-4', 'whisper-go', 'omen-alpha'] } } });
  h.writeKey('opencode', 'oc_sk_test');

  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['opencode-glm-5.md', 'opencode-hy4.md']);
  assert.match(h.readAgent('opencode-hy4.md'), /^model: claude-mg-opencode-hy4\[1m\]$/m);
  assert.match(h.readAgent('opencode-hy4.md'), /the model hy4 from the opencode provider/);
});

test('a Selected OpenCode Go model that OpenCode Go no longer lists loses its agent', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5', 'hy4'] } } });
  h.writeKey('opencode', 'oc_sk_test');
  await h.reconcile();
  assert.deepEqual(h.agentFiles(), ['opencode-glm-5.md', 'opencode-hy4.md']);

  h.setOpenCodeCatalog([openCodeModel('hy4')]);
  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['opencode-hy4.md']);
});

test('when OpenCode Go\'s list cannot be read, the reconcile works from the last good copy', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5'] } } });
  h.writeKey('opencode', 'oc_sk_test');
  await h.reconcile();
  h.setOpenCodeCatalog(null);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['glm-5', 'hy4'] } } });

  const result = await reconcileReporting(h.inputs);

  assert.deepEqual(result, {});
  assert.deepEqual(h.agentFiles(), ['opencode-glm-5.md', 'opencode-hy4.md']);
});

for (const [unreadable, setUp] of [
  ['does not answer', (h) => h.setOpenCodeCatalog(null)],
  ['answers without a model list', (h) => h.setOpenCodeCatalog({ not: 'a list' })],
]) {
  test(`when OpenCode Go's list ${unreadable} and there is no copy of it, a reconcile with OpenCode Go in use changes nothing on disk`, async (t) => {
    const h = await harness(t);
    h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, opencode: { enabled: true, selected: ['glm-5'] } } });
    h.setAuth({ codex: 0 });
    h.writeKey('opencode', 'oc_sk_test');
    await h.reconcile();
    fs.rmSync(h.opencodeCatalogFile);
    const before = snapshot(h);
    setUp(h);
    h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol', 'gpt-6-astra'] }, opencode: { enabled: true, selected: ['glm-5'] } } });

    const result = await reconcileReporting(h.inputs);

    assert.match(result.reconcileError, /cannot read OpenCode Go's model list/);
    assert.deepEqual(snapshot(h), before);
    assert.deepEqual(before.agents, ['codex-gpt-6.1-sol.md', 'opencode-glm-5.md']);
  });
}

test('with OpenCode Go not in use, an OpenCode Go list that cannot be read never blocks a reconcile', async (t) => {
  const h = await harness(t);
  h.setOpenCodeCatalog(null);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, opencode: { enabled: true, selected: [] } } });
  h.setAuth({ codex: 0 });
  h.writeKey('opencode', 'oc_sk_test');

  const result = await reconcileReporting(h.inputs);

  assert.deepEqual(result, {});
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md']);
});

function snapshot(h) {
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  return { agents: h.agentFiles(), settings: read(h.settingsFile), discovery: read(h.discoveryFile) };
}

test('OpenCode Go selections held under the opencode-go/ prefix count as the bare name, and a reconcile leaves state.json as it was', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5', 'hy4'] } } });
  h.writeKey('opencode', 'oc_sk_test');
  const before = fs.readFileSync(h.inputs.stateFile, 'utf8');

  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['opencode-glm-5.md', 'opencode-hy4.md']);
  assert.equal(fs.readFileSync(h.inputs.stateFile, 'utf8'), before);
});

test('a reconcile that cannot learn the OpenCode Go Catalog changes nothing on disk, State held under the opencode-go/ prefix included', async (t) => {
  const h = await harness(t);
  h.setOpenCodeCatalog(null);
  h.writeState({ providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'], seen: ['opencode-go/glm-5'] } } });
  h.writeKey('opencode', 'oc_sk_test');
  const before = { state: fs.readFileSync(h.inputs.stateFile, 'utf8'), ...snapshot(h) };

  const result = await reconcileReporting(h.inputs);

  assert.match(result.reconcileError, /cannot read OpenCode Go's model list/);
  assert.deepEqual({ state: fs.readFileSync(h.inputs.stateFile, 'utf8'), ...snapshot(h) }, before);
});

test('files without the minigate marker are never overwritten or deleted', async (t) => {
  const h = await harness(t);
  const mine = '---\nname: mg-codex-gpt-6.1-sol\nmodel: claude-mg-codex-gpt-6.1-sol[1m]\n---\nmy own agent\n';
  const other = '---\nname: notes\n---\nkeep me\n';
  h.writeAgent('codex-gpt-6.1-sol.md', mine);
  h.writeAgent('notes.md', other);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  const result = await h.reconcile();
  assert.equal(h.readAgent('codex-gpt-6.1-sol.md'), mine);
  assert.deepEqual(result.agents.foreign, ['codex-gpt-6.1-sol.md']);

  h.writeState({ providers: {} });
  await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md', 'notes.md']);
  assert.equal(h.readAgent('notes.md'), other);
});

test('an agent name another agent file anywhere under agents/ already uses is not written, and is reported', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol', 'gpt-6-astra'] } } });
  h.setAuth({ codex: 0 });
  await h.reconcile();
  const theirs = path.join(h.claudeDir, 'agents', 'team', 'sol.md');
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.writeFileSync(theirs, '---\nname: mg-codex-gpt-6.1-sol\ndescription: the team\'s own\n---\nours\n');

  const result = await h.reconcile();

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6-astra.md']);
  assert.deepEqual(result.agents.nameTaken, [{ name: 'mg-codex-gpt-6.1-sol', file: path.join('team', 'sol.md') }]);
  assert.deepEqual(result.agents.removed, ['codex-gpt-6.1-sol.md']);
  assert.match(fs.readFileSync(theirs, 'utf8'), /the team's own/);
});

test('the discovery cache lists exactly the target models, under the wired Router URL', async (t) => {
  const h = await harness(t);
  h.writeState({
    providers: {
      codex: { enabled: true, selected: ['gpt-6.1-sol', 'gpt-6-astra', 'opus'] },
      grok: { enabled: false, selected: ['grok-4.7'] },
      kimi: { enabled: true, selected: ['kimi-k3'] },
      opencode: { enabled: true, selected: ['glm-5'] },
    },
  });
  h.setAuth({ codex: 0, grok: 0, kimi: 1 });
  h.writeKey('opencode', 'oc_sk_test');
  const before = Date.now();

  await h.reconcile();

  const cache = h.readJson(h.discoveryFile);
  assert.equal(cache.baseUrl, 'http://127.0.0.1:18764');
  assert.ok(cache.fetchedAt >= before && cache.fetchedAt <= Date.now());
  assert.deepEqual(cache.models, [
    { id: 'claude-mg-codex-gpt-6-astra[1m]', display_name: 'gpt-6-astra (codex)' },
    { id: 'claude-mg-codex-gpt-6.1-sol[1m]', display_name: 'gpt-6.1-sol (codex)' },
    { id: 'claude-mg-opencode-glm-5[1m]', display_name: 'glm-5 (opencode)' },
  ]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.discoveryFile).mode & 0o777, 0o600);
});

test('the discovery cache keeps entries that are not minigate\'s and drops stale claude-mg ones', async (t) => {
  const h = await harness(t);
  h.writeJson(h.discoveryFile, {
    baseUrl: 'http://127.0.0.1:18764',
    fetchedAt: 1,
    models: [
      { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' },
      { id: 'claude-mg-kimi-kimi-k3[1m]', display_name: 'kimi-k3 (kimi)' },
    ],
  });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  await h.reconcile();

  assert.deepEqual(h.readJson(h.discoveryFile).models, [
    { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' },
    { id: 'claude-mg-codex-gpt-6.1-sol[1m]', display_name: 'gpt-6.1-sol (codex)' },
  ]);
});

const WIRING = {
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:18764',
  CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000',
  CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
};

test('the global settings.json is wired to the Router, overwriting earlier wiring and keeping everything else', async (t) => {
  const h = await harness(t, { routerPort: 18764 });
  h.writeJson(h.settingsFile, {
    model: 'opus',
    permissions: { allow: ['Bash(ls)'] },
    env: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999',
      ANTHROPIC_UNIX_SOCKET: '/tmp/model-gateway.sock',
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '0',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
      MY_VAR: 'x',
    },
  });
  h.writeState({ providers: {} });

  await h.reconcile();

  assert.deepEqual(h.readJson(h.settingsFile), {
    model: 'opus',
    permissions: { allow: ['Bash(ls)'] },
    env: { ...WIRING, MY_VAR: 'x' },
  });
});

test('a missing settings.json is created with the wiring', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: {} });

  await h.reconcile();

  assert.equal(fs.readFileSync(h.settingsFile, 'utf8'), `${JSON.stringify({ env: WIRING }, null, 2)}\n`);
});

test('a settings.json and discovery cache keep their mode, and a symlinked settings.json stays a link to the file that changes', { skip: process.platform === 'win32' && 'POSIX modes and symlinks' }, async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });
  const dotfiles = path.join(h.home, 'dotfiles', 'claude-settings.json');
  h.writeJson(dotfiles, { theme: 'dark' });
  fs.chmodSync(dotfiles, 0o600);
  fs.mkdirSync(h.claudeDir, { recursive: true });
  fs.symlinkSync(dotfiles, h.settingsFile);
  h.writeJson(h.discoveryFile, { baseUrl: 'http://elsewhere', models: [] });
  fs.chmodSync(h.discoveryFile, 0o640);

  await h.reconcile();

  assert.equal(fs.lstatSync(h.settingsFile).isSymbolicLink(), true);
  assert.equal(h.readJson(dotfiles).env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18764');
  assert.equal(fs.statSync(dotfiles).mode & 0o777, 0o600);
  assert.equal(fs.statSync(h.discoveryFile).mode & 0o777, 0o640);
});

test('a settings.json that is not valid JSON stops the run before anything on disk changes', async (t) => {
  const h = await harness(t);
  fs.mkdirSync(h.claudeDir, { recursive: true });
  fs.writeFileSync(h.settingsFile, '{ "env": ');
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  await assert.rejects(h.reconcile(), /settings\.json is not valid JSON/);

  assert.equal(fs.readFileSync(h.settingsFile, 'utf8'), '{ "env": ');
  assert.deepEqual(h.agentFiles(), []);
  assert.equal(fs.existsSync(h.discoveryFile), false);
});

test('running twice with the same input changes nothing the second time', async (t) => {
  const h = await harness(t);
  h.writeJson(h.settingsFile, { model: 'opus' });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol', 'gpt-6-astra'] } } });
  h.setAuth({ codex: 0 });
  await h.reconcile();
  const files = [h.settingsFile, h.discoveryFile, ...h.agentFiles().map((file) => `${h.agentsDir}/${file}`)];
  const before = files.map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]);
  await new Promise((resolve) => setTimeout(resolve, 20));

  const second = await h.reconcile();

  assert.deepEqual(second, { agents: { written: [], removed: [], foreign: [], nameTaken: [] }, discovery: 'unchanged', settings: 'unchanged' });
  assert.deepEqual(files.map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]), before);
});

test('when a Provider in use cannot tell its login, nothing on disk changes', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] }, kimi: { enabled: true, selected: ['kimi-k3'] } } });
  h.setAuth({ codex: 0, kimi: 0 });
  await h.reconcile();
  const cache = h.readJson(h.discoveryFile);

  h.setAuth({ codex: 2, kimi: 0 });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  await assert.rejects(h.reconcile(), /cannot tell whether codex is logged in/);

  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md', 'kimi-kimi-k3.md']);
  assert.deepEqual(h.readJson(h.discoveryFile), cache);
});

test('the empty target removes agents, claude-mg discovery entries and the wiring, and nothing else', async (t) => {
  const h = await harness(t);
  h.writeJson(h.settingsFile, { model: 'opus', env: { MY_VAR: 'x' } });
  h.writeJson(h.discoveryFile, { baseUrl: 'http://127.0.0.1:18764', fetchedAt: 1, models: [{ id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' }] });
  h.writeAgent('notes.md', 'keep me\n');
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });
  await h.reconcile();

  h.turnOff();

  assert.deepEqual(h.agentFiles(), ['notes.md']);
  assert.deepEqual(h.readJson(h.discoveryFile).models, [{ id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' }]);
  assert.deepEqual(h.readJson(h.settingsFile), { model: 'opus', env: { MY_VAR: 'x' } });
});

test('the empty target leaves wiring that someone else changed since', async (t) => {
  const h = await harness(t);
  h.writeJson(h.settingsFile, { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000', CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' } });

  h.turnOff();

  assert.deepEqual(h.readJson(h.settingsFile), { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000' } });
});

test('a marked agent whose content went stale is rewritten', async (t) => {
  const h = await harness(t);
  h.writeAgent('codex-gpt-6.1-sol.md', '---\nname: mg-codex-gpt-6.1-sol\n---\n<!-- generated-by: minigate -->\nold\n');
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0 });

  await h.reconcile();

  assert.equal(h.readAgent('codex-gpt-6.1-sol.md'), SOL_AGENT);
});

const CC_2_1_332 = { version: '2.1.332', models: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', fable: 'claude-fable-5-2' } };

function pinsIn(env) {
  return {
    opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL,
    sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    fable: env.ANTHROPIC_DEFAULT_FABLE_MODEL,
  };
}

test('the Opus, Sonnet and Fable pins are the [1m] models the installed Claude Code resolves its aliases to', async (t) => {
  const h = await harness(t);
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });

  await h.reconcile();

  assert.deepEqual(pinsIn(h.readJson(h.settingsFile).env), {
    opus: 'claude-opus-5-5[1m]',
    sonnet: 'claude-sonnet-5-5[1m]',
    fable: 'claude-fable-5-2[1m]',
  });
});

test('a new Claude Code version is probed again and its pins replace the old ones', async (t) => {
  const h = await harness(t);
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });
  await h.reconcile();

  h.setClaude({ version: '2.1.340', models: { ...CC_2_1_332.models, opus: 'claude-opus-5-6', fable: 'claude-fable-5-3' } });
  const result = await h.reconcile();

  assert.equal(result.settings, 'wrote');
  assert.deepEqual(pinsIn(h.readJson(h.settingsFile).env), {
    opus: 'claude-opus-5-6[1m]',
    sonnet: 'claude-sonnet-5-5[1m]',
    fable: 'claude-fable-5-3[1m]',
  });
});

test('an unchanged Claude Code version is not probed again and changes nothing', async (t) => {
  const h = await harness(t);
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });
  await h.reconcile();
  const before = [h.settingsFile, h.pinsFile].map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]);
  const probes = h.claudeCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 20));

  const result = await h.reconcile();

  assert.equal(result.settings, 'unchanged');
  assert.deepEqual(h.claudeCalls().slice(probes), ['--version']);
  assert.deepEqual([h.settingsFile, h.pinsFile].map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]), before);
});

test('the probe sees neither minigate\'s pins nor the user\'s own alias overrides', async (t) => {
  const h = await harness(t);
  const userSettings = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.mkdirSync(path.dirname(userSettings), { recursive: true });
  fs.writeFileSync(userSettings, JSON.stringify({ env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-0[1m]' } }));
  process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'claude-opus-4-0';
  t.after(() => {
    delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL;
    fs.rmSync(userSettings, { force: true });
  });
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });

  await h.reconcile();

  assert.deepEqual(pinsIn(h.readJson(h.settingsFile).env), {
    opus: 'claude-opus-5-5[1m]',
    sonnet: 'claude-sonnet-5-5[1m]',
    fable: 'claude-fable-5-2[1m]',
  });
});

test('an alias the new version could not be probed for keeps its pin and is probed again next time', async (t) => {
  const h = await harness(t);
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });
  await h.reconcile();

  h.setClaude({ version: '2.1.340', models: { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-5' } });
  await h.reconcile();
  assert.equal(pinsIn(h.readJson(h.settingsFile).env).fable, 'claude-fable-5-2[1m]');

  const probes = h.claudeCalls().length;
  h.setClaude({ version: '2.1.340', models: { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-5', fable: 'claude-fable-5-3' } });
  await h.reconcile();

  assert.deepEqual(h.claudeCalls().slice(probes).map((call) => call.split(' ').slice(0, 4).join(' ')), ['--version', '--bare --no-session-persistence --model fable']);
  assert.equal(pinsIn(h.readJson(h.settingsFile).env).fable, 'claude-fable-5-3[1m]');
});

test('when Claude Code cannot be asked, the last detected pins stay; never detected means no pins', async (t) => {
  const h = await harness(t);
  h.writeState({ providers: {} });
  await h.reconcile();
  assert.deepEqual(pinsIn(h.readJson(h.settingsFile).env), { opus: undefined, sonnet: undefined, fable: undefined });

  h.setClaude(CC_2_1_332);
  await h.reconcile();
  h.setClaude({});
  await h.reconcile();

  assert.deepEqual(pinsIn(h.readJson(h.settingsFile).env), {
    opus: 'claude-opus-5-5[1m]',
    sonnet: 'claude-sonnet-5-5[1m]',
    fable: 'claude-fable-5-2[1m]',
  });
});

test('the empty target removes every pin minigate wrote, from any Claude Code version, and the wiring env', async (t) => {
  const h = await harness(t);
  h.setClaude(CC_2_1_332);
  h.writeState({ providers: {} });
  await h.reconcile();
  h.setClaude({ version: '2.1.340', models: { ...CC_2_1_332.models, opus: 'claude-opus-5-6' } });
  await h.reconcile();
  // A settings.json written before the refresh still holds the old Opus pin;
  // the Sonnet value is the user's own.
  const { env } = h.readJson(h.settingsFile);
  h.writeJson(h.settingsFile, { env: { ...env, ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-0', MY_VAR: 'x' } });

  h.turnOff();

  assert.deepEqual(h.readJson(h.settingsFile), { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-0', MY_VAR: 'x' } });
});
