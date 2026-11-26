'use strict';

// The chain a request for a Minigate model passes through before it goes to
// the proxy. Every transform is pure and deterministic: the same payload
// always yields the same output and nothing that varies per request is
// added, because the providers' prompt caches key on those bytes. Claude
// requests never come here.
const { PROVIDERS } = require('./providers.js');
const { cleanToolSchemas, ToolSchemaRefusedError } = require('./tool-schema-cleanup.js');
const { clampEffort } = require('./effort-clamp.js');

// A transform throws this to stop the request; the client gets the error and
// nothing is sent.
class TransformRefusal extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

// Non-Claude models call the plan-mode tools spuriously, and an approved
// ExitPlanMode downgrades the session's permission mode to acceptEdits
// instead of restoring it (anthropics/claude-code#39973).
const PLAN_TOOLS = new Set(['EnterPlanMode', 'ExitPlanMode']);

function stripPlanTools(payload) {
  if (!Array.isArray(payload.tools)) return payload;
  const tools = payload.tools.filter((t) => !PLAN_TOOLS.has(t?.name));
  return tools.length === payload.tools.length ? payload : { ...payload, tools };
}

// Claude Code's tool search sends tools it has not loaded yet with
// `defer_loading` and names the ones to load in `tool_reference` blocks inside
// a tool result; only Claude models resolve those. Here each reference becomes
// text, the tools it names are sent loaded and the other deferred tools are
// left out, which is what a Claude model would see.
function resolveDeferredTools(payload) {
  const referenced = new Set();
  const messages = Array.isArray(payload.messages) ? payload.messages.map((message) => withReferencesAsText(message, referenced)) : payload.messages;
  const tools = Array.isArray(payload.tools) ? payload.tools.flatMap((tool) => loadedTool(tool, referenced)) : payload.tools;
  const messagesChanged = Array.isArray(messages) && messages.some((message, i) => message !== payload.messages[i]);
  const toolsChanged = Array.isArray(tools) && (tools.length !== payload.tools.length || tools.some((tool, i) => tool !== payload.tools[i]));
  if (!messagesChanged && !toolsChanged) return payload;
  return { ...payload, messages, tools };
}

function withReferencesAsText(message, referenced) {
  if (!Array.isArray(message?.content)) return message;
  const content = referencesAsText(message.content, referenced);
  return content === message.content ? message : { ...message, content };
}

// References are found at the top level of a message and inside tool results.
function referencesAsText(content, referenced) {
  let changed = false;
  const next = content.map((block) => {
    if (block?.type === 'tool_reference' && typeof block.tool_name === 'string') {
      referenced.add(block.tool_name);
      changed = true;
      return { type: 'text', text: `Tool reference: ${block.tool_name}` };
    }
    if (block?.type !== 'tool_result' || !Array.isArray(block.content)) return block;
    const inner = referencesAsText(block.content, referenced);
    if (inner === block.content) return block;
    changed = true;
    return { ...block, content: inner };
  });
  return changed ? next : content;
}

function loadedTool(tool, referenced) {
  if (tool === null || typeof tool !== 'object' || !Object.hasOwn(tool, 'defer_loading')) return [tool];
  if (tool.defer_loading === true && !referenced.has(tool.name)) return [];
  const { defer_loading: _loaded, ...rest } = tool;
  return [rest];
}

function cleanSchemas(payload, { model }) {
  let tools;
  try {
    tools = cleanToolSchemas(payload.tools);
  } catch (error) {
    if (!(error instanceof ToolSchemaRefusedError)) throw error;
    throw new TransformRefusal('invalid_tool_schema', `the tool schema of ${error.toolName} cannot be cleaned for ${model.provider} at ${error.pointer} (${error.reasonCode}); nothing was sent.`);
  }
  return tools === payload.tools ? payload : { ...payload, tools };
}

// In order of application; which run by default is the Provider's (providers.js).
const TRANSFORMS = [
  { name: 'resolveDeferredTools', apply: resolveDeferredTools },
  { name: 'stripPlanTools', apply: stripPlanTools },
  { name: 'cleanToolSchemas', apply: cleanSchemas },
  { name: 'clampEffort', apply: clampEffort },
];

// State's `providers.<provider>.transforms.<name>: true|false` overrides the default.
function isOn(transform, { model, providerState }) {
  const chosen = providerState?.transforms?.[transform.name];
  return typeof chosen === 'boolean' ? chosen : PROVIDERS[model.provider].transforms.includes(transform.name);
}

// `payload` is never mutated. `context` is { model, providerState, effortLevels, unsupportedEfforts }.
// Returns { payload }, or { refusal } when a transform refuses the request.
function transformRequest(payload, context) {
  try {
    const transforms = TRANSFORMS.filter((transform) => isOn(transform, context));
    return { payload: transforms.reduce((current, transform) => transform.apply(current, context), payload) };
  } catch (error) {
    if (!(error instanceof TransformRefusal)) throw error;
    return { refusal: { reason: error.reason, status: 400, errorType: 'invalid_request_error', message: `minigate: ${error.message}` } };
  }
}

module.exports = { transformRequest };
