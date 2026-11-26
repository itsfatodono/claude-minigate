'use strict';

// Every transform must be deterministic and add nothing that varies per
// request: the providers' prompt caches key on these bytes.
const { PROVIDERS } = require('./providers.js');
const { cleanToolSchemas, ToolSchemaRefusedError } = require('./tool-schema-cleanup.js');
const { clampEffort } = require('./effort-clamp.js');

class TransformRefusal extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

// Non-Claude models call these spuriously, and an approved ExitPlanMode leaves the
// session in acceptEdits instead of restoring its mode (anthropics/claude-code#39973).
const PLAN_TOOLS = new Set(['EnterPlanMode', 'ExitPlanMode']);

function stripPlanTools(payload) {
  if (!Array.isArray(payload.tools)) return payload;
  const tools = payload.tools.filter((t) => !PLAN_TOOLS.has(t?.name));
  return tools.length === payload.tools.length ? payload : { ...payload, tools };
}

// Only Claude models resolve `defer_loading` and `tool_reference`; this sends what
// a Claude model would see: the referenced tools loaded, the other deferred ones left out.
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

// The proxy moves `role: "system"` turns, which misses the prompt cache; as user text in
// place, each request extends the last. Dropped `tool_addition` blocks name Claude-only tools.
function systemTurnsAsUserText(payload) {
  if (!Array.isArray(payload.messages) || !payload.messages.some((m) => m?.role === 'system')) return payload;
  const messages = [];
  for (const message of payload.messages) {
    if (message?.role !== 'system') {
      messages.push(message);
      continue;
    }
    const notices = systemText(message.content).map((text) => ({ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }));
    if (notices.length === 0) continue;
    const previous = messages.at(-1);
    if (previous?.role === 'user') messages[messages.length - 1] = { ...previous, content: [...asBlocks(previous.content), ...notices] };
    else messages.push({ role: 'user', content: notices });
  }
  return { ...payload, messages };
}

function systemText(content) {
  if (typeof content === 'string') return content ? [content] : [];
  if (!Array.isArray(content)) return [];
  return content.filter((block) => block?.type === 'text' && block.text).map((block) => block.text);
}

function asBlocks(content) {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content;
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

// Applied in this order.
const TRANSFORMS = [
  { name: 'resolveDeferredTools', apply: resolveDeferredTools },
  { name: 'systemTurnsAsUserText', apply: systemTurnsAsUserText },
  { name: 'stripPlanTools', apply: stripPlanTools },
  { name: 'cleanToolSchemas', apply: cleanSchemas },
  { name: 'clampEffort', apply: clampEffort },
];

function isOn(transform, { model, providerState }) {
  const chosen = providerState?.transforms?.[transform.name];
  return typeof chosen === 'boolean' ? chosen : PROVIDERS[model.provider].transforms.includes(transform.name);
}

// Never mutates `payload`.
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
