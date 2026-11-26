## Development

Dependency-free Node (22 or later). No `npm install` needed.

### Layout

- `.claude-plugin/marketplace.json`: minigate's own marketplace; lists the one plugin.
- `plugins/minigate/`: the plugin. Everything Claude Code installs lives here.
  - `.claude-plugin/plugin.json`: plugin manifest.
  - `bin/minigate.js`: gateway entry. `serve` runs the gateway in the foreground; `start` launches it detached unless it is already running; `reconcile` runs the Reconciler against the running gateway's proxy; `pane view|select|deselect|key|logout|enable|disable|turn-off|turn-on` are the `/minigate` pane's commands (JSON on stdout), `pane login` streams the proxy's login flow.
  - `hooks/hooks.json`: the SessionStart hook that runs `minigate start`, and the hooks module `pane.tsx`.
  - `hooks/pane.tsx`: the `/minigate` pane (a Claude Code mod); `types/index.d.ts` declares its `$.state`.
  - `lib/`: gateway modules (`config.js`, `router.js`, `route-log.js`, `context-sentry.js`, `model-limits.js`, `proxy-supervisor.js`, `proxy-installer.js`, `gateway-start.js`, `reconciler.js`, `catalog.js`, ...).
  - `test/`: `node:test` files (`*.test.js`), `isolate-home.js` preload, `support/` harness.

### Lifecycle

Each Claude Code session's SessionStart hook runs `minigate start`. A turned-off minigate (below) is left off. Otherwise it asks `GET /_minigate/health` on the router port; if minigate answers it does nothing, if the port is free it launches `minigate serve` detached and waits for it, and if something else holds the port it fails with that message. The router port is the single-instance lock. Once the gateway is up, `start` launches `minigate reconcile` detached (the session does not wait for it): it waits until the proxy answers and reconciles, which also re-detects the pins after a Claude Code update.

`minigate serve` binds the router, then runs `claude-code-proxy serve --no-monitor` as its child on the proxy port. The binary is the version pinned in `lib/proxy-installer.js` (claude-code-proxy 0.1.49), installed on first use into `<config dir>/proxy/<version>/` from its GitHub release and checked against the SHA-256 pinned next to the version. A proxy that died is started again by the next caller of the supervisor's `ensureRunning()`. Stopping the gateway stops the proxy. The proxy port must be free before the child starts: a proxy left running by a gateway that was killed is found through `proxy.pid` and stopped (only while its command line is still the recorded one), and anything else on the port fails the start. The proxy's environment is built at every start: `CCP_OPENCODE_API_KEY` from `keys/opencode`, and `OPENCODE_API_KEY` removed, so the proxy only ever uses the key minigate holds (its `config.json` is never touched). Admission takes a key-based Provider's login from that start, so a key change counts once the proxy is restarted with it.

The gateway has two modes, set by `"turnedOff"` in State. On, it runs the proxy. Off, it is a relay for the sessions that still hold the Router's URL: the proxy is stopped, Claude models go to Anthropic byte for byte as always, Minigate model ids get a 400 "minigate is turned off" without the proxy being started, and after 30 minutes without a request (`MINIGATE_RELAY_IDLE_MS`) the gateway exits. `minigate serve` applies State's mode at start; `POST /_minigate/apply-state` makes a running gateway apply it again and answers once it is in effect (on: once the proxy runs). `POST /_minigate/proxy/restart` starts the proxy again, so it takes a changed key (callers that arrive meanwhile wait for the new proxy); off, it leaves the proxy stopped. Both paths refuse anything but `POST` and any request with an `Origin` header (403), so a web page cannot reach them.

### Turning minigate off and on

The pane's "Turn off minigate" (`pane turn-off`, `lib/power.js`) runs `reconcile(EMPTY_TARGET)` first, removing the wiring, pins, Generated agents and `claude-mg-*` discovery entries; then it sets `"turnedOff": true` in State and has the gateway apply it, which stops the proxy. Credentials (the proxy's OAuth store, `keys/`) and the choices in State stay. The gateway keeps relaying because a running Claude Code follows a changed `ANTHROPIC_BASE_URL` in `settings.json` but keeps one that was removed: sessions open at turn-off still send to the Router until they restart, and keep working on Claude models. While State is turned off, `reconcileState()` is the empty target without asking the proxy or any Provider, `minigate start` starts nothing, and `pane view` shows only "Turn on minigate". Nothing turns minigate back on except that button (`pane turn-on`): it clears the mark, starts the gateway if it has exited, has it apply State (waiting until the proxy runs) and reconciles, so the previous selection, wiring and pins come back without a login. The `/model` list changes after a restart, either way.

### Reconciler

`lib/reconciler.js` makes Claude Code's config dir (`CLAUDE_CONFIG_DIR`, else `~/.claude`) match a target. `reconcileState()` builds the target from State, the Catalog (the proxy's `GET /v1/models`, `lib/catalog.js`) and Provider auth: every Catalog model that is Selected, of an enabled Provider that is logged in. `reconcile(target)` then writes, for each target model, a Generated agent `agents/minigate/<provider>-<model>.md` (name `mg-<provider>-<model>`, `model: claude-mg-<provider>-<model>`, marker line `<!-- generated-by: minigate -->`), its `claude-mg-*` entry in `cache/gateway-models.json`, and the wiring in `settings.json` (`env.ANTHROPIC_BASE_URL` = the router URL, `env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY` = `1`). Files without the marker, other discovery entries and other settings are never touched; an unchanged file is not rewritten, and a rewritten one keeps its mode and stays behind its symlink. A model whose agent name another file anywhere under `agents/` already uses gets no agent; the pane reports it. `reconcile(EMPTY_TARGET)` removes all of it again, and removes a wiring key only while it still holds minigate's value. If `settings.json` is not valid JSON, or a Provider in use cannot report its login, the run stops before anything is written.

### The `/minigate` pane

Typing `/minigate` opens a focused pane (an `immediate` command whose handler returns `{}`: no turn, no transcript row, no tokens). The mod has no Node APIs, so it only draws: it runs `node bin/minigate.js pane view` through `$.process` to get every Provider with its login status and its Catalog models (`[x]`/`[ ]`, `new` for a model no earlier view showed), and `pane select|deselect <provider> <native model id>` when a row is pressed. Those commands live in `lib/pane-commands.js`: a view records the models it shows as `seen` in State; a selection change updates `providers.<p>.selected` and runs the Reconciler. Both write State atomically and keep every field they do not own. The Router reads State on every request, so routing follows at once; the `/model` list only after a restart, which the pane announces (`restart required`, also on the status line under the prompt) and leaves to the user. A Reconciler that cannot run (a login that cannot be checked, the proxy down) is shown in the pane; the State change stays. The pane runs one command at a time, detached, so it stays usable while the model list loads. Arrow keys walk the rows even when the list is taller than the pane.

Each Provider heading has an Enable/Disable button (`pane enable|disable <provider>`: State only, the credential and the Selected models stay; a disabled Provider's agents and discovery entries go and its requests are refused, and Enable brings the selection back). An OAuth Provider (Codex, Grok, Kimi, Cursor) also has Login, which turns into Logout once logged in. Login runs `pane login <provider>`: the proxy's `<provider> auth device` for Codex and Grok (a URL and code, works over SSH) or `<provider> auth login` for Kimi and Cursor (the browser), with no TTY, `NO_COLOR=1` and `TERM=dumb`, its output passed through as it comes as plain lines (escape sequences and control characters removed). The pane draws it under the heading and offers Stop, which ends the proxy's flow too; after a successful login it runs `pane enable <provider>`, so a Login enables the Provider. `pane login` itself writes nothing, since a device flow waits minutes and State writes must stay in the pane's one-at-a-time queue. A key-based Provider (OpenCode Go) has an `Input` for its key and, once logged in, a Logout button. The key goes to `pane key <provider>` on stdin, never as an argument; it writes `keys/<provider>` (mode 600 in a 700 folder; on Windows the folder gets an owner-only ACL), enables the Provider, asks the gateway to restart the proxy and reconciles. Logout (`pane logout <provider>`) deletes the credential (the key file, or the proxy's `auth logout` for an OAuth Provider) and the Provider's Selected models, restarts the proxy and reconciles; other Providers are untouched (ADR 0002). Every one of these writes State, which also drops the gateway's cached login answer, so open sessions follow on the next request. Nothing at session start looks at Providers, so one that is not logged in gives no warning. The `Input` shows the key while it is typed and other mods' `ui.input` hooks can see it; it never reaches the transcript or the model.

### Request transforms

A request for a minigate model passes through `lib/request-transforms.js` before it goes to the proxy; Claude requests never do. Each transform is pure and deterministic, so the same request always reaches the proxy as the same bytes and the providers' prompt caches keep hitting.

| Transform              | Default        | What it does                                                                                                                                                                                                                                                                                                              |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveDeferredTools` | every provider | resolves Claude Code's tool search, which only Claude models understand: each `tool_reference` block becomes the text `Tool reference: <name>`, the tools referenced anywhere in the conversation are sent without `defer_loading`, and the other deferred tools are left out. minigate does not set `ENABLE_TOOL_SEARCH` |
| `stripPlanTools`       | every provider | removes the `EnterPlanMode` and `ExitPlanMode` tools (an approved ExitPlanMode from a non-Claude model downgrades the permission mode)                                                                                                                                                                                    |
| `cleanToolSchemas`     | `codex`        | drops Unicode property escapes (`\p{..}`) from negated character classes in tool schema patterns, which Codex rejects; a schema it cannot clean safely is refused with a 400 and nothing is sent                                                                                                                          |
| `clampEffort`          | every provider | the Effort clamp, below                                                                                                                                                                                                                                                                                                   |

### Effort clamp

`output_config.effort` is the caller's choice; `lib/effort-clamp.js` only moves a level the model does not support: to the next supported level above it, else to the model's highest (levels, low to high: `none minimal low medium high xhigh max`). A model that supports none of them gets the request without an effort. What a model does not support comes from two places:

- the provider's table, where it has one: the OpenCode Go catalog's `capabilities.reasoning.effort` (the same hourly fetch as the context limit, `lib/opencode-models.js`), so the first request already goes out clamped;
- what the proxy rejected before. A proxy 400 whose message names the sent level and "effort" (claude-code-proxy 0.1.49: `Invalid output_config.effort: <level>`, or OpenCode Go's `... does not support reasoning effort <level>; use high, xhigh, or max`) is held back: the sent level, or every level the message does not list, is written to `learned.json`, and the same request goes out again at the next level in the clamp's order, until one is accepted or none is left. The client only sees the final answer. The next request for that model goes out right first time.

The route log records `requestedEffort` and the applied `effort` of each proxy request.

### Context sentry

Claude Code does not know a non-Claude model's context window, so `lib/context-sentry.js` watches it on the proxy path; Claude requests never reach it. Once the previous turn of the same session (and agent) on the same model used more input tokens than the model's limit minus 40000, the next `/v1/messages` request is answered with 413 `request_too_large` "Prompt is too long ... (N tokens > M tokens)" instead of going to the provider, and Claude Code compacts. It fires once per crossing and arms again when a turn comes back under the trigger; the compaction request is always let through. Limits come only from where the provider reports one (`lib/model-limits.js`): the OpenCode Go model catalog (`limit.context`, fetched once an hour) and the Grok CLI's `~/.grok/models_cache.json` (`context_window`, read only). Other models have no limit and no sentry.

Whatever the limit, a genuine overflow error from the proxy reaches Claude Code as 413 "Prompt is too long", so it compacts instead of failing. The proxy reports overflow differently per provider: Codex as 413 `request_too_large`, Kimi, Grok and Cursor as 502 `api_error`, OpenCode Go as the upstream's 4xx; for the last two groups the message wording decides. The route log marks these with `contextOverflow: true` and the proxy's `upstreamStatus`, and a sentry refusal with result `context_sentry`.

### Install locally

```
claude plugin marketplace add <path-to-this-repo>
claude plugin install minigate@minigate
```

### Environment overrides

| Variable                       | Default                                          |
| ------------------------------ | ------------------------------------------------ |
| `MINIGATE_ROUTER_PORT`         | `18764` (`0` picks a free port)                  |
| `MINIGATE_PROXY_PORT`          | `18765`                                          |
| `MINIGATE_ANTHROPIC_UPSTREAM`  | `https://api.anthropic.com`                      |
| `MINIGATE_CONFIG_DIR`          | `~/.config/minigate`                             |
| `MINIGATE_PROXY_RELEASE_URL`   | the pinned version's GitHub release download URL |
| `MINIGATE_OPENCODE_MODELS_URL` | `https://opencode.ai/inference/go/v1/models`     |

Files in the config dir:

- `state.json`: State, read on every request: `{"providers": {"<provider>": {"enabled": true, "selected": ["<native-model-id>"], "seen": ["<native-model-id>"]}}, "turnedOff": true}`; `turnedOff` is present only while minigate is turned off. Catalog models not in `seen` are shown as new. OAuth login status is kept until this file is written again, or for 60 s. An optional `"transforms": {"<name>": true|false}` in a provider's entry turns a Request transform on or off for that provider. Only the mod writes this file; the gateway never does.
- `learned.json`: what the gateway learned at runtime, written only by the gateway (atomic replace): `{"unsupportedEfforts": {"<provider>": {"<native-model-id>": ["max", ...]}}}`, the effort levels the proxy rejected for a model. The gateway reads it once when it starts; deleting it while the gateway is stopped makes minigate learn again. An unreadable file counts as empty and is replaced on the next change.
- `keys/<provider>`: the key of a key-based provider (`opencode`); the provider counts as logged in when the running proxy was started with a non-empty file (the pane, without a proxy of its own, reads the file).
- `proxy.pid`: the gateway's proxy child (pid, command line, port), so the next gateway can stop it after a crash.
- `proxy/<version>/`: the installed proxy binary, which also answers `auth status` for OAuth providers.
- `logs/routes.jsonl`: the route log (rotated to `routes.jsonl.1` at 5 MB). The gateway's own output goes to `logs/gateway.log` and the proxy's to `logs/proxy.log` (each rotated to `.1` past 1 MB when a process starts).

### Tests

Every test command loads the preload, which points HOME, USERPROFILE and CLAUDE_CONFIG_DIR at a temp folder and sets the router and proxy ports to `0` and the Anthropic upstream, proxy release URL and OpenCode Go catalog URL to a dead local port, so no test can touch the real `~/.claude`, a running gateway, the real API or GitHub. Installer tests use a fake local release server (`test/support/fake-release.js`); gateway tests put the fake proxy (`test/support/fake-proxy.js`) where the installer would put the binary.

```
# one file (or several)
node --require ./plugins/minigate/test/isolate-home.js --test plugins/minigate/test/claude-passthrough.test.js
# full suite
npm test
```

The pane's own tests (`test/pane.test.tsx`) run in Claude Code's mod test kit, which mounts the pane with a seeded view and spawns nothing: `claude plugin test plugins/minigate`. `npm test` does not run them.

Router tests run at Seam 1: `test/support/router.js` starts a real Router on an ephemeral port facing a fake Anthropic upstream and a fake proxy (`test/support/fake-upstream.js`, or a real proxy supervisor running `test/support/fake-proxy.js`), a fake OpenCode Go model catalog and a fake `claude-code-proxy` CLI for `auth status` (`test/support/fake-proxy-cli.js`), with its own State file, key folder and Grok model cache. It sends exact bytes and inspects what each fake received and the route log.

Reconciler tests run at Seam 2: `test/support/reconciler.js` gives each test a temp Claude config dir, State file and key folder, a fake proxy serving `GET /v1/models` and the fake proxy CLI, runs the Reconciler and reads the agents, discovery cache and `settings.json` it left on disk.
