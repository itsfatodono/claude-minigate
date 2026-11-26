'use strict';

// OpenCode Go keeps a prompt cache per session, so the main agent and each
// subagent get one of their own. Only a hash leaves the machine, never
// Claude Code's raw session or agent id.
const crypto = require('node:crypto');

// Without a session id every request of this process shares one session.
const PROCESS_SEED = crypto.randomBytes(16).toString('hex');

function opencodeSessionHeaders(clientHeaders) {
  const sessionId = single(clientHeaders['x-claude-code-session-id']) ?? PROCESS_SEED;
  const agentId = single(clientHeaders['x-claude-code-agent-id']);
  const hashed = crypto.createHash('sha256').update(agentId ? `${sessionId}:${agentId}` : sessionId).digest('hex');
  return ['x-opencode-session', `ses_${hashed.slice(0, 32)}`];
}

function single(value) {
  const first = Array.isArray(value) ? value[0] : value;
  return first ? first : null;
}

module.exports = { opencodeSessionHeaders };
