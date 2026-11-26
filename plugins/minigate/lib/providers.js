'use strict';

const { opencodeSessionHeaders } = require('./opencode-session.js');

// Keyed by the name the proxy uses for each Provider.
const OVERFLOW_WORDING = /context window|context length|context_length|maximum context|prompt is too long|too many tokens|input exceeds|prompt token count|token limit|maximum prompt length/i;

// The pinned proxy (0.1.49) passes most upstream overflows on as a 502 with the upstream's words.
const overflowIn502 = (status, error) => status === 502 && error.type === 'api_error' && OVERFLOW_WORDING.test(error.message);
const NOT_OVERFLOW_4XX = new Set([401, 402, 403, 429]);

const COMMON_TRANSFORMS = ['resolveDeferredTools', 'stripPlanTools', 'clampEffort'];

// `auth: 'key'` keeps the credential in minigate's key file only, 'oauth' in the proxy's store.
// `proxyKeyEnv` names the variables the proxy would take a key Provider's key from.
// `login` is the proxy's auth subcommand: `device` shows a URL and code, `login` opens the browser.
const THROUGH_PROXY = Object.freeze({ via: 'proxy' });
const PROVIDERS = {
  codex: {
    reach: THROUGH_PROXY,
    auth: 'oauth',
    login: 'device',
    isOverflow: (status, error) => status === 413 && error.type === 'request_too_large',
    // No other Provider is known to reject those schemas, and cleaning refuses some.
    transforms: [...COMMON_TRANSFORMS, 'cleanToolSchemas'],
  },
  cursor: { reach: THROUGH_PROXY, auth: 'oauth', login: 'login', isOverflow: overflowIn502, transforms: COMMON_TRANSFORMS },
  grok: { reach: THROUGH_PROXY, auth: 'oauth', login: 'device', isOverflow: overflowIn502, contextLimit: 'grok-models-cache', transforms: COMMON_TRANSFORMS },
  kimi: { reach: THROUGH_PROXY, auth: 'oauth', login: 'login', isOverflow: overflowIn502, transforms: [...COMMON_TRANSFORMS, 'systemTurnsAsUserText'] },
  opencode: {
    reach: { via: 'direct', name: 'OpenCode Go', baseUrlSetting: 'opencodeBaseUrl', anthropicPath: '/anthropic', headers: opencodeSessionHeaders },
    auth: 'key',
    // State and learned.json may hold its Native model ids with this in front.
    storedNativePrefix: 'opencode-go/',
    proxyKeyEnv: ['CCP_OPENCODE_API_KEY', 'OPENCODE_API_KEY'],
    // OpenCode Go's own 4xx, as it was sent.
    isOverflow: (status, error) => status >= 400 && status < 500 && !NOT_OVERFLOW_4XX.has(status) && OVERFLOW_WORDING.test(error.message),
    catalog: 'opencode-catalog',
    contextLimit: 'opencode-catalog',
    effortLevels: 'opencode-catalog',
    // System turns go as sent: measured, OpenCode Go's cache hits are the same as with them as user text.
    transforms: COMMON_TRANSFORMS,
  },
};

// The proxy is started with every `proxyKeyEnv` unset, so no key reaches it,
// not even one in the gateway's own environment (ADR 0003).
const PROXY_ENV = Object.freeze(Object.fromEntries(
  Object.values(PROVIDERS).flatMap(({ proxyKeyEnv = [] }) => proxyKeyEnv.map((name) => [name, undefined])),
));

function isProvider(name) {
  return Object.hasOwn(PROVIDERS, name);
}

module.exports = { PROVIDERS, PROXY_ENV, isProvider };
