'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startHarness } = require('./support/router.js');

const tool = (name, input_schema = { type: 'object', properties: {} }) => ({ name, description: `${name} tool`, input_schema });
const PLAN_TOOLS = [tool('EnterPlanMode'), tool('ExitPlanMode')];
const body = (model, tools) => JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], tools });

async function harness(t, providers) {
  const h = await startHarness();
  t.after(h.close);
  h.writeState({ providers });
  h.setAuth({ codex: 0, kimi: 0 });
  return h;
}

const forwardedTools = (h, i = 0) => JSON.parse(h.proxy.requests[i].body).tools;

test('plan-mode tools never reach a non-Claude model; the other tools arrive in order', async (t) => {
  const h = await harness(t, { kimi: { enabled: true, selected: ['kimi-k3'] } });

  await h.send({ body: body('claude-mg-kimi-kimi-k3', [tool('Read'), ...PLAN_TOOLS, tool('Bash')]) });

  assert.deepEqual(forwardedTools(h), [tool('Read'), tool('Bash')]);
});

// A pattern Claude Code really sends (the Artifact tool); Codex rejects
// Unicode property escapes, and inside a negated class dropping them only
// widens what the class admits.
const ARTIFACT_PATTERN = String.raw`^(?!__.*__$)[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}"\\./[\]]{1,200}$`;
const ARTIFACT_CLEANED = String.raw`^(?!__.*__$)[^"\\./[\]]{1,200}$`;
const withPattern = (pattern) => ({ type: 'object', properties: { filename: { type: 'string', pattern } }, required: ['filename'] });

test('a tool schema Codex rejects is rewritten to one it accepts; the others arrive unchanged', async (t) => {
  const h = await harness(t, { codex: { enabled: true, selected: ['gpt-6.1-sol'] } });
  const escapedLiteral = withPattern(String.raw`^\\p{Cc}$`);

  await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', [tool('Artifact', withPattern(ARTIFACT_PATTERN)), tool('Literal', escapedLiteral), tool('Read')]) });

  assert.deepEqual(forwardedTools(h), [tool('Artifact', withPattern(ARTIFACT_CLEANED)), tool('Literal', escapedLiteral), tool('Read')]);
});

test('a tool schema that cannot be cleaned without changing its meaning is refused and nothing is forwarded', async (t) => {
  const h = await harness(t, { codex: { enabled: true, selected: ['gpt-6.1-sol'] } });

  for (const [pattern, reason] of [[String.raw`[\p{L}]+`, 'positive-character-class'], [String.raw`^\p{L}+$`, 'property-outside-negated-character-class']]) {
    const res = await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', [tool('Read'), tool('Named', withPattern(pattern))]) });
    const { error } = JSON.parse(res.body);
    assert.equal(res.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.equal(error.message, `minigate: the tool schema of Named cannot be cleaned for codex at /tools/1/input_schema/properties/filename/pattern (${reason}); nothing was sent.`);
    assert.equal(res.headers['x-should-retry'], 'false');
  }
  assert.equal(h.proxy.requests.length, 0);
  assert.deepEqual(h.routeLog().map((r) => r.result), ['invalid_tool_schema', 'invalid_tool_schema']);
});

test('schema cleanup is on for Codex only, plan-mode strip for every Provider', async (t) => {
  const h = await harness(t, { kimi: { enabled: true, selected: ['kimi-k3'] } });
  const tools = [tool('Artifact', withPattern(ARTIFACT_PATTERN)), tool('Positive', withPattern(String.raw`[\p{L}]+`))];

  const res = await h.send({ body: body('claude-mg-kimi-kimi-k3', [...tools, ...PLAN_TOOLS]) });

  assert.equal(res.status, 200);
  assert.deepEqual(forwardedTools(h), tools);
});

test('State turns each transform on or off for one Provider', async (t) => {
  const h = await harness(t, {
    codex: { enabled: true, selected: ['gpt-6.1-sol'], transforms: { stripPlanTools: false, cleanToolSchemas: false } },
    kimi: { enabled: true, selected: ['kimi-k3'], transforms: { cleanToolSchemas: true } },
  });
  const tools = [tool('Artifact', withPattern(ARTIFACT_PATTERN)), ...PLAN_TOOLS];

  await h.send({ body: body('claude-mg-codex-gpt-6.1-sol', tools) });
  await h.send({ body: body('claude-mg-kimi-kimi-k3', tools) });

  assert.deepEqual(forwardedTools(h, 0), tools);
  assert.deepEqual(forwardedTools(h, 1), [tool('Artifact', withPattern(ARTIFACT_CLEANED))]);
});

test('the same request transformed twice reaches the proxy as the same bytes, with the session header unchanged', async (t) => {
  const h = await harness(t, { codex: { enabled: true, selected: ['gpt-6.1-sol'] } });
  const request = {
    headers: ['X-Claude-Code-Session-Id', '7a0c1f4e-session', 'Content-Type', 'application/json'],
    body: body('claude-mg-codex-gpt-6.1-sol[1m]', [tool('Read'), ...PLAN_TOOLS, tool('Artifact', withPattern(ARTIFACT_PATTERN))]),
  };

  await h.send(request);
  await h.send(request);

  const [first, second] = h.proxy.requests;
  assert.equal(first.body.toString('utf8'), body('gpt-6.1-sol', [tool('Read'), tool('Artifact', withPattern(ARTIFACT_CLEANED))]));
  assert.deepEqual(second.body, first.body);
  assert.deepEqual([first.headers['x-claude-code-session-id'], second.headers['x-claude-code-session-id']], ['7a0c1f4e-session', '7a0c1f4e-session']);
});

test('a Claude request is never transformed: its bytes reach Anthropic exactly as sent', async (t) => {
  const h = await harness(t, { codex: { enabled: true, selected: ['gpt-6.1-sol'] } });
  const sent = body('claude-opus-5-5[1m]', [...PLAN_TOOLS, tool('Artifact', withPattern(ARTIFACT_PATTERN)), tool('Positive', withPattern(String.raw`[\p{L}]+`))]);

  const res = await h.send({ body: sent });

  assert.equal(res.status, 200);
  assert.equal(h.anthropic.requests[0].body.toString('utf8'), sent);
  assert.equal(h.proxy.requests.length, 0);
});

// Claude Code's tool search: tools it has not loaded yet arrive with
// `defer_loading`, and the ToolSearch result names the ones to load with
// `tool_reference` blocks, which only Claude models understand.
const deferred = (name) => ({ ...tool(name), defer_loading: true });
const toolSearchResult = (...names) => ({
  role: 'user',
  content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: names.map((tool_name) => ({ type: 'tool_reference', tool_name })) }],
});

test('a tool search result reaches a non-Claude model as text, with exactly the tools it named loaded', async (t) => {
  const h = await harness(t, { kimi: { enabled: true, selected: ['kimi-k3'] } });
  const request = {
    model: 'claude-mg-kimi-kimi-k3',
    max_tokens: 8,
    messages: [{ role: 'user', content: 'find the notebook tool' }, toolSearchResult('NotebookEdit')],
    tools: [tool('Read'), deferred('NotebookEdit'), deferred('WebFetch'), { ...tool('Bash'), defer_loading: false }],
  };

  await h.send({ body: JSON.stringify(request) });

  const forwarded = JSON.parse(h.proxy.requests[0].body);
  assert.deepEqual(forwarded.messages[1].content, [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Tool reference: NotebookEdit' }] },
  ]);
  assert.deepEqual(forwarded.tools, [tool('Read'), tool('NotebookEdit'), tool('Bash')]);
});

test('deferred tools are resolved for every Provider, and none is sent before a tool search names it', async (t) => {
  const h = await harness(t, {
    codex: { enabled: true, selected: ['gpt-6.1-sol'] },
    kimi: { enabled: true, selected: ['kimi-k3'] },
    grok: { enabled: true, selected: ['grok-5'] },
    cursor: { enabled: true, selected: ['composer-2'] },
    opencode: { enabled: true, selected: ['opencode-go/glm-5'] },
  });
  h.setAuth({ codex: 0, kimi: 0, grok: 0, cursor: 0 });
  h.writeKey('opencode', 'oc_sk_test-key');
  const models = ['claude-mg-codex-gpt-6.1-sol', 'claude-mg-kimi-kimi-k3', 'claude-mg-grok-grok-5', 'claude-mg-cursor-composer-2', 'claude-mg-opencode-glm-5'];

  for (const model of models) await h.send({ body: body(model, [tool('Read'), deferred('NotebookEdit')]) });

  assert.deepEqual(h.proxy.requests.map((r) => JSON.parse(r.body).tools), models.map(() => [tool('Read')]));
});
