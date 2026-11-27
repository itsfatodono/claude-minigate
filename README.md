# Claude Minigate

Just a simple local gateway that brings non-Claude models (Codex, Kimi, Grok, Cursor, OpenCode Go, and later OpenRouter) into Claude Code's `/model` list. Gives you the ability to use nested subagents, even with non-Claude models.

## What is different

Why another one when there are dozens of proxies out there?

- True nested subagent calls. Different models from different providers can call each other as subagents, e.g. Codex -> Claude -> Grok ...
- Reach other providers at the same time without giving up your Claude Code subscription models.
- Interactive UI
- Only the models you need are listed. Using a proxy doesn't mean you have to see hundreds of models in the picker all the time.
- Cares about your tokens and proper caching.
- Doesn't turn tool search off, fixes it. Non-Claude models can use it too.

## Install

Needs Node 22 or later; there are no dependencies to install.

```
claude plugin marketplace add itsfatodono/claude-minigate
claude plugin install minigate@minigate
```

Each Claude Code session starts the gateway. Type `/minigate` to log in to Providers and pick models; `/model` lists them after a restart.

Every setting is optional; see [CONFIGURATION.md](CONFIGURATION.md) to change ports, upstreams or the config dir.

## Known issues

- **Loading a tool through tool search misses the prompt cache once.** Only the that one request is billed at full price; later calls to the tool aren't. DeepSeek and StepFun aren't affected.
