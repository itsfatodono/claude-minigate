# Claude models never reach the proxy

Claude model requests are forwarded directly to `api.anthropic.com` and never pass through claude-code-proxy. The proxy always receives a Native model id, never a Minigate model id or a Claude id.

Rationale: the proxy registers ids such as `claude-opus-*`, `claude-sonnet-*` and `fable` in its own registry as Codex aliases. If a Claude request lands on the proxy, it goes to Codex. Also, a request that never reaches the proxy does not route the Anthropic OAuth token through a third-party binary, and features such as prompt caching, beta headers and 1M context stay intact. model-gateway's live traffic follows the same rule: all of roughly 89k Claude requests show `backend: anthropic`.
