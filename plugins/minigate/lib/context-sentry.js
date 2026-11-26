'use strict';

// A 413 "Prompt is too long" is what makes Claude Code compact.
const { StringDecoder } = require('node:string_decoder');
const { PROVIDERS } = require('./providers.js');

const HEADROOM = 40000;
// Claude Code's compaction system prompt; the proxy detects compaction by the same text.
const COMPACTION_MARKER = 'You are a helpful AI assistant tasked with summarizing conversations';
const MAX_SESSIONS = 1000;

function createContextSentry({ limits }) {
  const sessions = new Map();

  function sessionOf(key) {
    let state = sessions.get(key);
    if (state) {
      sessions.delete(key);
    } else {
      state = { usage: 0, fired: false };
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    }
    sessions.set(key, state);
    return state;
  }

  async function check({ model, path, headers, request }) {
    const { provider } = model;
    const limit = await limits.limitOf(model);
    const watch = { overflow: (status, body) => normalizeOverflow(provider, limit, status, body), usage: () => null };
    const key = sessionKey(headers, model);
    const trigger = limit === null ? 0 : limit - HEADROOM;
    if (!key || trigger <= 0 || path !== '/v1/messages' || isCompaction(request)) return { watch };

    const state = sessionOf(key);
    if (!state.fired && state.usage > trigger) {
      state.fired = true;
      return { refusal: overflowError(`Prompt is too long for the ${provider} context window; compact and retry. (${state.usage} tokens > ${trigger} tokens)`) };
    }
    watch.usage = (contentType) => usageObserver(contentType, (usage) => {
      state.usage = usage;
      // Compaction brought the session back down: the next crossing fires again.
      if (usage < trigger - Math.min(HEADROOM, trigger * 0.25)) state.fired = false;
    });
    return { watch };
  }

  return { check };
}

// A subagent shares its parent's session id; keying by agent too keeps one
// agent's crossing from refusing a sibling that has nothing of its own to compact.
function sessionKey(headers, model) {
  const session = headers['x-claude-code-session-id'];
  if (!session) return null;
  return JSON.stringify([session, headers['x-claude-code-agent-id'] ?? null, model.provider, model.nativeModel]);
}

function isCompaction(request) {
  const system = request?.system;
  const text = typeof system === 'string'
    ? system
    : Array.isArray(system) ? system.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n') : '';
  return text.includes(COMPACTION_MARKER);
}

// No "(N tokens > M tokens)" part: Claude Code sizes its compaction by it, and
// the proxy's errors give no request size, so a guessed one would size it wrong.
function normalizeOverflow(provider, limit, status, body) {
  let error;
  try {
    error = JSON.parse(body.toString('utf8'))?.error;
  } catch {
    return null;
  }
  if (typeof error?.message !== 'string' || !PROVIDERS[provider].isOverflow(status, error)) return null;
  const known = limit === null ? '' : ` (limit ${limit} tokens)`;
  return overflowError(`Prompt is too long for the ${provider} context window; compact and retry.${known} ${provider} said: ${error.message}`);
}

// The same shape as an admission or transform refusal.
function overflowError(message) {
  return { reason: 'context_sentry', status: 413, errorType: 'request_too_large', message };
}

function inputTokens(usage) {
  return ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
    .reduce((total, field) => total + (Number.isFinite(usage?.[field]) ? usage[field] : 0), 0);
}

function usageObserver(contentType, record) {
  const streamed = String(contentType ?? '').toLowerCase().includes('text/event-stream');
  const decoder = new StringDecoder('utf8');
  let text = '';
  const note = (usage) => {
    const tokens = inputTokens(usage);
    if (tokens > 0) record(tokens);
  };
  const event = (line) => {
    if (!line.startsWith('data:')) return;
    try {
      const data = JSON.parse(line.slice(5));
      if (data?.type === 'message_start') note(data.message?.usage);
      if (data?.type === 'message_delta') note(data.usage);
    } catch {}
  };
  return {
    write(chunk) {
      text += decoder.write(chunk);
      if (!streamed) return;
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) event(line.trim());
    },
    end() {
      text += decoder.end();
      if (streamed) {
        event(text.trim());
        return;
      }
      try {
        note(JSON.parse(text)?.usage);
      } catch {}
    },
  };
}

module.exports = { createContextSentry };
