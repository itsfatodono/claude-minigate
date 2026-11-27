# Configuration

Everything here is optional; minigate runs on the defaults.

## Environment variables

| Variable                       | Default                                          |
| ------------------------------ | ------------------------------------------------ |
| `MINIGATE_ROUTER_PORT`         | `18764` (`0` picks a free port)                  |
| `MINIGATE_PROXY_PORT`          | `18765`                                          |
| `MINIGATE_ANTHROPIC_UPSTREAM`  | `https://api.anthropic.com`                      |
| `MINIGATE_CONFIG_DIR`          | `~/.config/minigate`                             |
| `MINIGATE_PROXY_RELEASE_URL`   | the pinned version's GitHub release download URL |
| `MINIGATE_OPENCODE_BASE_URL`   | `https://opencode.ai/inference/go`: OpenCode Go, whose Catalog is read from `<base>/v1/models` |
| `MINIGATE_RELAY_IDLE_MS`       | `1800000`: how long a turned-off gateway waits for a request before it exits |

## Config dir

- `state.json`: your choices (enabled Providers, Selected models, models already seen, whether minigate is turned off). Only the pane writes it.
- `learned.json`: effort levels the gateway found a model rejects. Delete it while the gateway is stopped to make minigate learn again.
- `opencode-catalog.json`: the last OpenCode Go Catalog minigate could read, with when it was read. It stands in while OpenCode Go's Catalog can't be read, and the gateway takes each model's context limit and effort levels from it. Deleting it is safe; the next read writes it again.
- `keys/<provider>`: the key of a key-based Provider (OpenCode Go), owner-only.
- `proxy/<version>/`: the installed claude-code-proxy.
- `proxy.pid`: the gateway's proxy, so a later gateway can stop it after a crash.
- `logs/routes.jsonl`: one line per routed request. `logs/gateway.log` and `logs/proxy.log` hold the processes' own output.

## Nested subagents

Claude Code lets subagents nest only three layers deep, whatever the model; set `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` in the `env` of your Claude Code `settings.json` (e.g. `"6"`) to go deeper.
