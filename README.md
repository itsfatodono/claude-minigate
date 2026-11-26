# Claude Minigate

A lightweight local gateway that brings non-Claude models (Codex, Kimi, Grok, Cursor, OpenCode Go, and later OpenRouter) into Claude Code's `/model` list and subagents.

## Install

Needs Node 22 or later; there are no dependencies to install.

```
claude plugin marketplace add <path-to-this-repo>
claude plugin install minigate@minigate
```

Each Claude Code session starts the gateway if it isn't running. Type `/minigate` to log in to Providers and pick models; `/model` lists them after a restart.

Every setting is optional; see [CONFIGURATION.md](CONFIGURATION.md) to change ports, upstreams or the config dir.

## Known issues

- **Loading a tool through tool search misses the prompt cache once.** That one request is billed at full price; later calls to the tool aren't. DeepSeek and StepFun aren't affected.
