'use strict';

// Keyed by the name the proxy uses for each Provider.
const OVERFLOW_WORDING = /context window|context length|context_length|maximum context|prompt is too long|too many tokens|input exceeds|prompt token count|token limit|maximum prompt length/i;

// The pinned proxy (0.1.49) passes most upstream overflows on as a 502 with the upstream's words.
const overflowIn502 = (status, error) => status === 502 && error.type === 'api_error' && OVERFLOW_WORDING.test(error.message);
const NOT_OVERFLOW_4XX = new Set([401, 402, 403, 429]);

const COMMON_TRANSFORMS = ['resolveDeferredTools', 'stripPlanTools', 'clampEffort'];

// `auth: 'key'` keeps the credential in minigate's key file, sent as `keyEnv[0]`; 'oauth' in the proxy's store.
// `login` is the proxy's auth subcommand: `device` shows a URL and code, `login` opens the browser.
const PROVIDERS = {
  codex: {
    auth: 'oauth',
    login: 'device',
    isOverflow: (status, error) => status === 413 && error.type === 'request_too_large',
    // No other Provider is known to reject those schemas, and cleaning refuses some.
    transforms: [...COMMON_TRANSFORMS, 'cleanToolSchemas'],
  },
  cursor: { auth: 'oauth', login: 'login', isOverflow: overflowIn502, transforms: COMMON_TRANSFORMS },
  grok: { auth: 'oauth', login: 'device', isOverflow: overflowIn502, contextLimit: 'grok-models-cache', transforms: COMMON_TRANSFORMS },
  kimi: { auth: 'oauth', login: 'login', isOverflow: overflowIn502, transforms: [...COMMON_TRANSFORMS, 'systemTurnsAsUserText'] },
  opencode: {
    auth: 'key',
    keyEnv: ['CCP_OPENCODE_API_KEY', 'OPENCODE_API_KEY'],
    nativePrefix: 'opencode-go/',
    // OpenCode Go's own 4xx comes through as it was sent.
    isOverflow: (status, error) => status >= 400 && status < 500 && !NOT_OVERFLOW_4XX.has(status) && OVERFLOW_WORDING.test(error.message),
    contextLimit: 'opencode-catalog',
    effortLevels: 'opencode-catalog',
    transforms: [...COMMON_TRANSFORMS, 'systemTurnsAsUserText'],
  },
};

function isProvider(name) {
  return Object.hasOwn(PROVIDERS, name);
}

module.exports = { PROVIDERS, isProvider };
