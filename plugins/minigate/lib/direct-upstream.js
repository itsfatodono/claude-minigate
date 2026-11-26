'use strict';

// What a Direct provider receives: only the headers of the Anthropic Messages
// protocol from Claude Code, never its credentials, cookies or `x-claude-code-*`
// headers, plus the Provider's key and whatever headers the Provider requires.
const { version } = require('../.claude-plugin/plugin.json');

const FORWARDED = new Set(['content-type', 'accept', 'anthropic-version', 'anthropic-beta']);
const DEFAULTS = [['content-type', 'application/json'], ['anthropic-version', '2023-06-01']];
const USER_AGENT = `minigate/${version}`;

// `clientReq.url` lands under `<base><anthropicPath>`, so `/v1/messages/count_tokens` keeps its own path.
function directUpstream({ reach, baseUrl, key, clientReq }) {
  const target = new URL(baseUrl.replace(/\/+$/, '') + reach.anthropicPath + clientReq.url);
  const headers = [];
  const raw = clientReq.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) {
    if (FORWARDED.has(raw[i].toLowerCase())) headers.push(raw[i], raw[i + 1]);
  }
  for (const [name, value] of DEFAULTS) {
    if (clientReq.headers[name] == null) headers.push(name, value);
  }
  headers.push('authorization', `Bearer ${key}`, ...reach.headers(clientReq.headers), 'user-agent', USER_AGENT);
  return { name: reach.name, target, headers };
}

module.exports = { directUpstream };
