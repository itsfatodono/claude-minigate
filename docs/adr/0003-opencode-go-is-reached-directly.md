# OpenCode Go is reached directly, not through the proxy

OpenCode Go requests go from the Router straight to OpenCode Go's Anthropic Messages endpoint, and its Catalog comes only from OpenCode Go's own model list. The proxy never sees an OpenCode Go request or key.

Rationale: OpenCode Go already speaks the Anthropic Messages protocol for every model it offers, so there is nothing to translate. The proxy accepts only the OpenCode Go models built into its release and refuses the rest locally, so its list fell behind: it offered models OpenCode Go had dropped and could not reach new ones (Gemini, hy4, qwen4-max) that the Anthropic endpoint serves. The other Providers stay on the proxy, which does real work for them: OAuth logins and protocol translation.

## Consequences

- An OpenCode Go model can be used as soon as OpenCode Go lists it, without a proxy release.
- How a model behaves on OpenCode Go's Anthropic endpoint is OpenCode Go's translation, not the proxy's per-model protocol choice.
- Request transforms that existed because of the proxy's translation have to be measured again on this path before they are kept.
