# minigate

A local gateway that sits between Claude Code and non-Claude model providers. It does not touch Claude requests; it presents other models to Claude Code as if they were Claude models.

## Language

### Providers and models

**Provider**:
An account or subscription source that offers non-Claude models (Codex, Kimi, Grok, Cursor, OpenCode Go, OpenRouter).
_Avoid_: Backend, vendor

**Native model id**:
The name a model goes by in its own provider (e.g. `gpt-6.1-sol`).
_Avoid_: Upstream id, backend id

**Minigate model id**:
The name a model is shown under in Claude Code: `claude-mg-<provider>-<native-model-id>`. It contains both the provider and the model. It never contains `opus`, `sonnet`, `haiku` or `fable`.
_Avoid_: Gateway id, alias, picker id

**Direct provider**:
A Provider minigate talks to itself, without the proxy. OpenCode Go is one; every other Provider goes through the proxy.
_Avoid_: Native provider, passthrough provider

**Catalog**:
The full list of models a provider offers at a given moment.
_Avoid_: Model list, registry

**Claude model**:
Anthropic's real models. minigate forwards them to Anthropic unchanged.
_Avoid_: Native model, first-party model

### Behavior

**Effort clamp**:
Moving an effort level a model does not support to the next supported level above it, or to the model's highest level if there is none above.
_Avoid_: Effort mapping, effort fallback

**Code identity**:
Which code a gateway runs: the plugin's version and a hash of the files `minigate serve` loads. A session start replaces a gateway whose Code identity its own supersedes (ADR 0005).
_Avoid_: Build id, gateway version

**Pin**:
The concrete `[1m]` model id that the Opus, Sonnet and Fable aliases resolve to, written into `settings.json`. minigate detects pins from the installed Claude Code version and refreshes them when the version changes; they are never written by hand.
_Avoid_: Default model, alias override

**Generated agent**:
A general-purpose agent definition that makes a Selected model callable as a subagent and nested subagent.
_Avoid_: Model agent, proxy agent

**Selected model**:
A model the user picked by hand. Only Selected models appear in the `/model` list, get a Generated agent, and can be used. Models are never selected by default.
_Avoid_: Active model, enabled model

**Disabled provider**:
A provider whose credential is kept but whose models and Generated agents are temporarily removed. Re-enabling it does not require logging in again.
_Avoid_: Paused, inactive

**Logout**:
Removing a provider's credential together with that provider's Minigate model ids and Generated agents.
_Avoid_: Sign out, disconnect
