'use strict';

// Decides whether a Minigate model id may be used right now: its Provider is
// enabled and logged in and the model is Selected. There is no fallback to
// another Provider (ADR 0002).
const { decodeModelId } = require('./model-id.js');
const { readState, isEnabled, isSelected, StateUnreadableError } = require('./state.js');

// Resolves to { model: { provider, nativeModel }, providerState } when admitted,
// or to a refusal: { reason, status, errorType, message, model? }.
async function admit(id, { stateFile, auth }) {
  const decoded = decodeModelId(id);
  if (!decoded) return refuse('unknown_model', 400, `"${id}" is not a model minigate offers.`);
  const model = { provider: decoded.provider, nativeModel: decoded.nativeModel };
  const { provider, nativeModel } = model;

  let state;
  try {
    state = await readState(stateFile);
  } catch (error) {
    if (!(error instanceof StateUnreadableError)) throw error;
    return refuse('state_unreadable', 500, `cannot read its State, so no minigate model can be used: ${error.message}`, model, 'api_error');
  }
  if (state.turnedOff) return refuse('turned_off', 400, `minigate is turned off; turn it on in /minigate to use ${id}.`, model);
  if (!isEnabled(state, provider)) return refuse('provider_disabled', 400, `the ${provider} provider is disabled; enable it in /minigate to use ${id}.`, model);
  if (!isSelected(state, provider, nativeModel)) return refuse('not_selected', 400, `${nativeModel} from ${provider} is not a Selected model; select it in /minigate to use it.`, model);

  const login = await auth.status(provider, state.stamp);
  if (login.status === 'absent') return refuse('not_logged_in', 400, `not logged in to ${provider}; log in from /minigate to use ${id}.`, model);
  if (login.status === 'unavailable') return refuse('proxy_unavailable', 502, login.detail, model, 'api_error');
  if (login.status === 'error') return refuse('auth_check_failed', 500, `could not check the ${provider} login: ${login.detail}`, model, 'api_error');
  return { model, providerState: state.providers[provider] };
}

// Refusals are invalid_request_error, never authentication_error: Claude Code
// would take a 401 as its own Anthropic login failing.
function refuse(reason, status, message, model, errorType = 'invalid_request_error') {
  return { reason, status, errorType, message: `minigate: ${message}`, model };
}

module.exports = { admit };
