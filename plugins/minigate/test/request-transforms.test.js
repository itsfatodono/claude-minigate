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

// A pattern Claude Code really sends, in the Artifact tool.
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
    opencode: { enabled: true, selected: ['glm-5'] },
  });
  h.setAuth({ codex: 0, kimi: 0, grok: 0, cursor: 0 });
  h.writeKey('opencode', 'oc_sk_test-key');
  const models = ['claude-mg-codex-gpt-6.1-sol', 'claude-mg-kimi-kimi-k3', 'claude-mg-grok-grok-5', 'claude-mg-cursor-composer-2', 'claude-mg-opencode-glm-5'];

  for (const model of models) await h.send({ body: body(model, [tool('Read'), deferred('NotebookEdit')]) });

  const upstream = [...h.proxy.requests, ...h.opencodeMessages()];
  assert.equal(upstream.length, models.length);
  assert.deepEqual(upstream.map((r) => JSON.parse(r.body).tools), models.map(() => [tool('Read')]));
});

const systemTurn = (...content) => ({ role: 'system', content });
const reminder = (text) => ({ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` });
const toolAddition = (name) => ({ type: 'tool_addition', tool: { type: 'tool_reference', name } });

const KIMI = { kimi: { enabled: true, selected: ['kimi-k3'] } };

test('a system turn reaches a Kimi model as user text where Claude Code put it', async (t) => {
  const h = await harness(t, KIMI);
  const request = {
    model: 'claude-mg-kimi-kimi-k3',
    max_tokens: 8,
    messages: [
      { role: 'user', content: 'hi' },
      systemTurn({ type: 'text', text: 'Docs tools are ready', cache_control: { type: 'ephemeral' } }, toolAddition('Docs')),
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'step1' }] },
      { role: 'system', content: 'An MCP server failed to connect' },
    ],
  };

  await h.send({ body: JSON.stringify(request) });

  assert.deepEqual(JSON.parse(h.proxy.requests[0].body).messages, [
    { role: 'user', content: [{ type: 'text', text: 'hi' }, reminder('Docs tools are ready')] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'step1' }, reminder('An MCP server failed to connect')] },
  ]);
});

test('a system turn changes nothing before it, so each Kimi request extends the one before', async (t) => {
  const h = await harness(t, KIMI);
  const first = [{ role: 'user', content: 'hi' }, systemTurn({ type: 'text', text: 'Docs tools are ready' })];
  const second = [
    ...first,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'step1' }] },
    { role: 'system', content: 'An MCP server failed to connect' },
  ];
  // Claude Code sends an earlier system turn as a plain string on later requests.
  const third = second.map((m, i) => (i === 1 ? { role: 'system', content: 'Docs tools are ready' } : m));

  for (const messages of [first, second, third]) {
    await h.send({ body: JSON.stringify({ model: 'claude-mg-kimi-kimi-k3', max_tokens: 8, messages }) });
  }

  const [a, b, c] = h.proxy.requests.map((r) => JSON.parse(r.body).messages);
  assert.deepEqual(b.slice(0, a.length), a);
  assert.deepEqual(c, b);
});

// Measured against the real OpenCode Go (ticket 06): its cache reads on later requests are the
// same with system turns in place as with them turned into user text, so it gets them as sent.
test('a system turn reaches an OpenCode Go model as Claude Code sent it, in place', async (t) => {
  const h = await harness(t, { opencode: { enabled: true, selected: ['kimi-k3'] } });
  h.writeKey('opencode', 'oc_sk_test-key');
  const messages = [
    { role: 'user', content: 'hi' },
    systemTurn({ type: 'text', text: 'Docs tools are ready', cache_control: { type: 'ephemeral' } }, toolAddition('Docs')),
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'step1' }] },
    { role: 'system', content: 'An MCP server failed to connect' },
  ];

  await h.send({ body: JSON.stringify({ model: 'claude-mg-opencode-kimi-k3', max_tokens: 8, messages }) });

  assert.equal(h.opencodeMessages()[0].body.toString('utf8'), JSON.stringify({ model: 'kimi-k3', max_tokens: 8, messages }));
});

test('system turns become user text for Kimi only, and are left to the proxy for the other proxy Providers', async (t) => {
  const h = await harness(t, {
    kimi: { enabled: true, selected: ['kimi-k3'] },
    codex: { enabled: true, selected: ['gpt-6.1-sol'] },
    grok: { enabled: true, selected: ['grok-5'] },
    cursor: { enabled: true, selected: ['composer-2'] },
  });
  h.setAuth({ codex: 0, kimi: 0, grok: 0, cursor: 0 });
  const messages = [{ role: 'user', content: 'hi' }, { role: 'system', content: 'An MCP server failed to connect' }];
  const models = ['claude-mg-kimi-kimi-k3', 'claude-mg-codex-gpt-6.1-sol', 'claude-mg-grok-grok-5', 'claude-mg-cursor-composer-2'];

  for (const model of models) await h.send({ body: JSON.stringify({ model, max_tokens: 8, messages }) });

  const [kimi, ...others] = h.proxy.requests.map((r) => JSON.parse(r.body).messages);
  assert.deepEqual(kimi, [{ role: 'user', content: [{ type: 'text', text: 'hi' }, reminder('An MCP server failed to connect')] }]);
  assert.deepEqual(others, models.slice(1).map(() => messages));
});
