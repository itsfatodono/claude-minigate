# Claude Minigate

A lightweight local gateway that brings non-Claude models (Codex, Kimi, Grok, Cursor, OpenCode Go, and later OpenRouter) into Claude Code's `/model` list and subagents.

## Install

Needs Node 22 or later; there are no dependencies to install.

```
claude plugin marketplace add <path-to-this-repo>
claude plugin install minigate@minigate
```

Each Claude Code session starts the gateway if it isn't running. Type `/minigate` to log in to Providers and pick models; `/model` lists them after a restart.

## Configuration

| Variable                       | Default                                          |
| ------------------------------ | ------------------------------------------------ |
| `MINIGATE_ROUTER_PORT`         | `18764` (`0` picks a free port)                  |
| `MINIGATE_PROXY_PORT`          | `18765`                                          |
| `MINIGATE_ANTHROPIC_UPSTREAM`  | `https://api.anthropic.com`                      |
| `MINIGATE_CONFIG_DIR`          | `~/.config/minigate`                             |
| `MINIGATE_PROXY_RELEASE_URL`   | the pinned version's GitHub release download URL |
| `MINIGATE_OPENCODE_MODELS_URL` | `https://opencode.ai/inference/go/v1/models`     |
| `MINIGATE_RELAY_IDLE_MS`       | `1800000`: how long a turned-off gateway waits for a request before it exits |

In the config dir:

- `state.json`: your choices (enabled Providers, Selected models, models already seen, whether minigate is turned off). Only the pane writes it.
- `learned.json`: effort levels the gateway found a model rejects. Delete it while the gateway is stopped to make minigate learn again.
- `keys/<provider>`: the key of a key-based Provider (OpenCode Go), owner-only.
- `proxy/<version>/`: the installed claude-code-proxy.
- `proxy.pid`: the gateway's proxy, so a later gateway can stop it after a crash.
- `logs/routes.jsonl`: one line per routed request. `logs/gateway.log` and `logs/proxy.log` hold the processes' own output.

## Known issues

- **Loading a tool through tool search misses the prompt cache once.** That one request is billed at full price; later calls to the tool aren't. DeepSeek and StepFun aren't affected.
- **New OpenCode Go models may not be added to the list until the protocol they speak is documented or verified.** The proxy accepts only those models, so a new one appears after a proxy release adds it and minigate moves to that release.
