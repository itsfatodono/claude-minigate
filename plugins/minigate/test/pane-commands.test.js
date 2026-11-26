'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');
const { startReconcilerHarness, openCodeModel } = require('./support/reconciler.js');
const { readPaneView, setModelSelected, logIn } = require('../lib/pane-commands.js');

async function harness(t, options) {
  const h = await startReconcilerHarness(options);
  t.after(h.close);
  return h;
}

const MODELS = [
  ['gpt-6-astra', 'codex'],
  ['gpt-6.1-sol', 'codex'],
  ['opus', 'codex'],
  ['grok-4.7', 'grok'],
  ['opencode-go/glm-5', 'opencode'],
];
const OPENCODE_MODELS = [openCodeModel('glm-5')];

test('the pane view lists every Provider with its login status and its Catalog models as selected or not, new or not', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6.1-sol'], seen: ['gpt-6.1-sol'] } } });
  h.setAuth({ codex: 0, grok: 1, kimi: 2 });
  h.writeKey('opencode', 'oc_sk_test');

  const view = await readPaneView(h.inputs);

  assert.equal(view.proxyCatalogError, undefined);
  assert.deepEqual(view.providers, [
    {
      provider: 'codex', auth: 'oauth', enabled: true, login: { status: 'present' },
      models: [
        { nativeModel: 'gpt-6-astra', id: 'claude-mg-codex-gpt-6-astra[1m]', selected: false, isNew: true },
        { nativeModel: 'gpt-6.1-sol', id: 'claude-mg-codex-gpt-6.1-sol[1m]', selected: true, isNew: false },
      ],
    },
    { provider: 'cursor', auth: 'oauth', enabled: false, login: { status: 'absent' }, models: [] },
    {
      provider: 'grok', auth: 'oauth', enabled: false, login: { status: 'absent' },
      models: [{ nativeModel: 'grok-4.7', id: 'claude-mg-grok-grok-4.7[1m]', selected: false, isNew: true }],
    },
    { provider: 'kimi', auth: 'oauth', enabled: false, login: { status: 'error', detail: '`claude-code-proxy kimi auth status` exited with 2' }, models: [] },
    {
      provider: 'opencode', auth: 'key', enabled: false, login: { status: 'present' },
      models: [{ nativeModel: 'glm-5', id: 'claude-mg-opencode-glm-5[1m]', selected: false, isNew: true }],
    },
  ]);
});

test('models shown once are not new the next time; State keeps every field the pane does not own', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({
    other: 'kept',
    providers: { codex: { enabled: true, selected: [], seen: ['gone-model'], transforms: { clampEffort: false } } },
  });

  const first = await readPaneView(h.inputs);
  const second = await readPaneView(h.inputs);

  assert.deepEqual(first.providers[0].models.map((m) => m.isNew), [true, true]);
  assert.deepEqual(second.providers.flatMap((p) => p.models.map((m) => m.isNew)), [false, false, false, false]);
  assert.deepEqual(h.readStateFile(), {
    other: 'kept',
    providers: {
      codex: { enabled: true, selected: [], seen: ['gone-model', 'gpt-6-astra', 'gpt-6.1-sol'], transforms: { clampEffort: false } },
      grok: { seen: ['grok-4.7'] },
      opencode: { seen: ['glm-5'] },
    },
  });
});

test('OpenCode Go models seen or Selected under the opencode-go/ prefix are seen and Selected, and the next State write keeps them bare', async (t) => {
  const h = await harness(t);
  h.writeState({ other: 'kept', providers: { opencode: { enabled: true, selected: ['opencode-go/glm-5'], seen: ['opencode-go/glm-5', 'opencode-go/hy4', 'hy4'], transforms: { clampEffort: false } } } });
  h.writeKey('opencode', 'oc_sk_test');

  const view = await readPaneView(h.inputs);

  assert.deepEqual(view.providers.find((p) => p.provider === 'opencode').models, [
    { nativeModel: 'glm-5', id: 'claude-mg-opencode-glm-5[1m]', selected: true, isNew: false },
    { nativeModel: 'hy4', id: 'claude-mg-opencode-hy4[1m]', selected: false, isNew: false },
  ]);

  await setModelSelected({ ...h.inputs, provider: 'opencode', nativeModel: 'hy4', selected: true });

  const written = h.readStateFile();
  assert.equal(written.other, 'kept');
  assert.deepEqual(written.providers.opencode, { enabled: true, selected: ['glm-5', 'hy4'], seen: ['glm-5', 'hy4'], transforms: { clampEffort: false } });
});

test('a view with nothing new leaves state.json untouched', async (t) => {
  const h = await harness(t, { models: [['gpt-6-astra', 'codex']], opencodeModels: [openCodeModel('glm-5')] });
  h.writeState({ providers: { codex: { seen: ['gpt-6-astra'] }, opencode: { seen: ['glm-5'] } } });
  const before = fs.statSync(h.inputs.stateFile);

  await readPaneView(h.inputs);

  const after = fs.statSync(h.inputs.stateFile);
  assert.deepEqual([after.ino, after.mtimeMs], [before.ino, before.mtimeMs]);
});

test('selecting a row writes State and reconciles; deselecting it takes the agent away again', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6-astra'], seen: ['gpt-6-astra'], transforms: { clampEffort: false } } } });
  h.setAuth({ codex: 0 });

  const selected = await setModelSelected({ ...h.inputs, provider: 'codex', nativeModel: 'gpt-6.1-sol', selected: true });

  assert.deepEqual(selected, { selected: ['gpt-6-astra', 'gpt-6.1-sol'] });
  assert.deepEqual(h.readStateFile(), {
    providers: { codex: { enabled: true, selected: ['gpt-6-astra', 'gpt-6.1-sol'], seen: ['gpt-6-astra'], transforms: { clampEffort: false } } },
  });
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6-astra.md', 'codex-gpt-6.1-sol.md']);

  const deselected = await setModelSelected({ ...h.inputs, provider: 'codex', nativeModel: 'gpt-6-astra', selected: false });

  assert.deepEqual(deselected, { selected: ['gpt-6.1-sol'] });
  assert.deepEqual(h.agentFiles(), ['codex-gpt-6.1-sol.md']);
  assert.deepEqual(h.readJson(h.discoveryFile).models.map((m) => m.id), ['claude-mg-codex-gpt-6.1-sol[1m]']);
});

test('selecting a model of a Provider never seen before creates its entry without enabling it', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });

  const result = await setModelSelected({ ...h.inputs, provider: 'grok', nativeModel: 'grok-4.7', selected: true });

  assert.deepEqual(result, { selected: ['grok-4.7'] });
  assert.deepEqual(h.readStateFile(), { providers: { grok: { selected: ['grok-4.7'] } } });
  assert.deepEqual(h.agentFiles(), []);
});

test('a Reconciler that cannot run is reported, and the State change stays so routing follows it', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({ providers: { codex: { enabled: true, selected: ['gpt-6-astra', 'gpt-6.1-sol'] } } });
  h.setAuth({ codex: 2 });

  const result = await setModelSelected({ ...h.inputs, provider: 'codex', nativeModel: 'gpt-6-astra', selected: false });

  assert.deepEqual(result.selected, ['gpt-6.1-sol']);
  assert.match(result.reconcileError, /cannot tell whether codex is logged in/);
  assert.deepEqual(h.readStateFile().providers.codex.selected, ['gpt-6.1-sol']);
});

test('selecting a model whose agent name another agent file uses says which file holds it', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({ providers: { codex: { enabled: true } } });
  h.setAuth({ codex: 0 });
  fs.mkdirSync(path.join(h.claudeDir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(h.claudeDir, 'agents', 'sol.md'), '---\nname: mg-codex-gpt-6.1-sol\n---\nmine\n');

  const result = await setModelSelected({ ...h.inputs, provider: 'codex', nativeModel: 'gpt-6.1-sol', selected: true });

  assert.deepEqual(result, { selected: ['gpt-6.1-sol'], agentsNotWritten: [`mg-codex-gpt-6.1-sol: the name is taken by ${path.join('agents', 'sol.md')}`] });
  assert.deepEqual(h.agentFiles(), []);
});

test('a row that can have no Minigate model id is refused before State changes', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });

  await assert.rejects(setModelSelected({ ...h.inputs, provider: 'codex', nativeModel: 'opus', selected: true }), /opus/);
  await assert.rejects(setModelSelected({ ...h.inputs, provider: 'openrouter', nativeModel: 'x', selected: true }), /openrouter/);
  assert.equal(fs.existsSync(h.inputs.stateFile), false);
});

test('a proxy that does not answer still shows the Providers, with the reason and no models', async (t) => {
  const h = await harness(t);
  await h.proxy.close();

  const view = await readPaneView(h.inputs);

  assert.match(view.proxyCatalogError, /cannot read the Catalog from the proxy/);
  assert.deepEqual(view.providers.map((p) => [p.provider, p.models.length]), [['codex', 0], ['cursor', 0], ['grok', 0], ['kimi', 0], ['opencode', 0]]);
});

const modelsOf = (view, provider) => view.providers.find((p) => p.provider === provider).models.map((m) => m.nativeModel);
const opencodeOf = (view) => view.providers.find((p) => p.provider === 'opencode');

test('when OpenCode Go\'s list cannot be read, the pane shows the last list it read, with when it was read', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: [openCodeModel('glm-5'), openCodeModel('hy4')] });
  const before = Date.now();
  const live = await readPaneView(h.inputs);
  const after = Date.now();
  h.setOpenCodeCatalog(null);

  const view = await readPaneView(h.inputs);

  assert.equal(opencodeOf(live).catalogCopy, undefined);
  assert.equal(view.proxyCatalogError, undefined);
  assert.deepEqual(modelsOf(view, 'opencode'), ['glm-5', 'hy4']);
  assert.deepEqual(modelsOf(view, 'codex'), ['gpt-6-astra', 'gpt-6.1-sol']);
  const { readAt, reason } = opencodeOf(view).catalogCopy;
  assert.ok(readAt >= before && readAt <= after, `${readAt} not in [${before}, ${after}]`);
  assert.match(reason, /cannot read OpenCode Go's model list/);
});

test('a failed read of OpenCode Go\'s list leaves the last good copy as it was, and the next good read replaces it', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: [openCodeModel('glm-5')] });
  await readPaneView(h.inputs);
  const firstCopy = fs.readFileSync(h.opencodeCatalogFile);
  h.setOpenCodeCatalog(null);
  await readPaneView(h.inputs);
  const afterFailure = fs.readFileSync(h.opencodeCatalogFile);
  h.setOpenCodeCatalog([openCodeModel('hy4')]);
  const before = Date.now();
  await readPaneView(h.inputs);
  h.setOpenCodeCatalog({ not: 'a list' });

  const view = await readPaneView(h.inputs);

  assert.deepEqual(afterFailure, firstCopy);
  assert.deepEqual(modelsOf(view, 'opencode'), ['hy4']);
  assert.ok(opencodeOf(view).catalogCopy.readAt >= before);
});

test('with no copy of OpenCode Go\'s list, the pane says so for OpenCode Go only and lists the other Providers\' models', async (t) => {
  const h = await harness(t, { models: MODELS });
  h.setOpenCodeCatalog(null);

  const view = await readPaneView(h.inputs);

  assert.equal(view.proxyCatalogError, undefined);
  assert.match(opencodeOf(view).catalogError, /cannot read OpenCode Go's model list/);
  assert.deepEqual(view.providers.map((p) => [p.provider, p.models.length, p.catalogError !== undefined]), [
    ['codex', 2, false], ['cursor', 0, false], ['grok', 1, false], ['kimi', 0, false], ['opencode', 0, true],
  ]);
  assert.equal(fs.existsSync(h.opencodeCatalogFile), false);
});

test('OpenCode Go is logged in exactly when its key file holds a key, with no proxy to ask', async (t) => {
  const h = await harness(t, { models: MODELS });
  await h.proxy.close();
  const opencodeLogin = async () => (await readPaneView(h.inputs)).providers.find((p) => p.provider === 'opencode').login;

  const none = await opencodeLogin();
  h.writeKey('opencode', ' \n');
  const blank = await opencodeLogin();
  h.writeKey('opencode', 'oc_sk_test');
  const saved = await opencodeLogin();

  assert.deepEqual([none, blank, saved], [{ status: 'absent' }, { status: 'absent' }, { status: 'present' }]);
  assert.equal(h.authCalls().some((call) => call.startsWith('opencode')), false);
});

function output() {
  const chunks = [];
  const stream = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); } });
  return { stream, text: () => chunks.join('') };
}

test('Codex and Grok log in with the device flow, its URL and code passed through as they come; State is left to the pane', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.writeState({ providers: { codex: { enabled: true } } });
  const before = fs.statSync(h.inputs.stateFile);

  for (const provider of ['codex', 'grok']) {
    const out = output();
    await logIn({ auth: h.inputs.auth, provider, stdout: out.stream, stderr: out.stream });
    assert.match(out.text(), new RegExp(`Visit: https://auth.example.test/${provider}/device\nEnter code: FAKE-12345`));
  }

  assert.deepEqual(h.authCalls(), ['codex auth device', 'grok auth device']);
  assert.equal(fs.statSync(h.inputs.stateFile).ino, before.ino);
  assert.deepEqual(await Promise.all(['codex', 'grok'].map((p) => h.inputs.auth.status(p, 'any'))), [{ status: 'present' }, { status: 'present' }]);
});

test('the login flow runs with colours and terminal control turned off', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });

  await logIn({ auth: h.inputs.auth, provider: 'codex', stdout: output().stream, stderr: output().stream });

  assert.deepEqual(h.loginEnv(), { NO_COLOR: '1', TERM: 'dumb' });
});

test('Kimi and Cursor log in with the proxy\'s browser login', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });

  for (const provider of ['kimi', 'cursor']) await logIn({ auth: h.inputs.auth, provider, stdout: output().stream, stderr: output().stream });

  assert.deepEqual(h.authCalls(), ['kimi auth login', 'cursor auth login']);
});

test('a login that fails says so, with the proxy\'s reason passed through', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });
  h.setAuth({ codex: 2 });
  const err = output();

  await assert.rejects(logIn({ auth: h.inputs.auth, provider: 'codex', stdout: output().stream, stderr: err.stream }), /codex login did not complete: exit 2/);
  assert.match(err.text(), /device authorization expired/);
});

test('OpenCode has no OAuth login', async (t) => {
  const h = await harness(t, { models: MODELS, opencodeModels: OPENCODE_MODELS });

  await assert.rejects(logIn({ auth: h.inputs.auth, provider: 'opencode', stdout: output().stream, stderr: output().stream }), /opencode has no OAuth login/);
  assert.deepEqual(h.authCalls(), []);
});
