# claude-minigate: Conversation Summary, Problems and Open Questions

This file summarizes the conversation about model-gateway. Facts verified by code review and assumptions not yet verified are marked separately.

---

## 1. The user's 3 problems

### Problem 1: Auth / Logout / Visibility
- Once you log in to Codex, you cannot log out. `model-gateway` has no `logout` command.
- Codex models show up in the `/model` list even when unused.
- The same problem likely applies to other providers too.

**Verified root cause:**
- The `refreshModels()` function in `plugins/model-gateway/lib/request-worker.js` writes `claude-gpt-*` models from the proxy or a hard-coded list to `/v1/models` and the discovery cache even without Codex auth.
- For Grok, `DEFAULT_GROK_MODELS` is also advertised without an auth check.
- The `setup` command doesn't proceed to the wiring step without ChatGPT sign-in. That is a blocker for someone who only uses OpenCode Go.

**Target behavior:** No model from a provider that isn't logged in or has been logged out should appear in the `/model` list or produce a warning at session start.

### Problem 2: Giving a subagent a model and effort
- It isn't possible to change a general-purpose agent's model or effort from within a skill or context. Each model needs its own agent file.
- The user's proposal: choose which providers and models to use during setup, and generate a general-purpose agent for each.

**Verified facts:**
- The `Agent` tool's `model` parameter is a fixed enum (`sonnet`, `opus`, `haiku`, `fable`). A gateway id can't be put there. This is written in `SKILL.md`.
- The approach of an agent file with `model: claude-<...>` in its frontmatter is described in `SKILL.md`. However, SKILL.md states explicitly that this hasn't been verified end to end.
- The sidequest route marker mechanism (`[sidequest-route model=... effort=...]`) only works in the Codex branch (`request-worker.js`, around line 2536).

### Problem 3: Interactive management
- Can an interactive screen open when `/<plugin>` is typed?
- Possible route: a Skill opens a menu using the `AskUserQuestion` tool (with `multiSelect` and `preview` support). This route stays within Claude Code's own interface.
- Alternative: the user runs `! node ... ui` and a full-screen TUI opens. However, typing `/command` doesn't open a TTY automatically.

---

## 2. Verified technical facts

### claude-code-proxy (raine/claude-code-proxy)
- Version on the machine: **0.1.47** (`~/.claude/model-gateway/bin/claude-code-proxy --version`).
- Subcommands: `codex`, `kimi`, `cursor`, `grok`, `serve`, `monitor`, `models`.
- For `kimi`, `cursor` and `grok` only the `auth` subcommand is visible. No auth command is visible in the CLI for `opencode`. This area hasn't been verified yet.
- The running proxy returns **125 models** in its `/v1/models` output. Provider breakdown: codex, cursor, grok, kimi, opencode.
- The list also includes real Claude model ids: `claude-opus-5-5`, `claude-sonnet-5`, `claude-haiku-4-5`, `claude-fable-5`, plus the aliases `opus`, `sonnet`, `haiku`, `fable`. These come labeled `codex`.
- Most model ids don't start with `claude-`. Claude Code doesn't include these ids in the `/model` picker.

**Unverified claim:** The claim that "claude-code-proxy routes real Claude requests to Codex" rests only on the `/v1/models` list. Where a real `opus` request goes hasn't been tested. No firm conclusion should be drawn until that test is done.

### model-gateway
- Architecture: Claude Code → `127.0.0.1:18764` (Node shim) → for Codex, `127.0.0.1:18765` (claude-code-proxy). OpenCode Go and Grok are handled directly on the Node side.
- Real Claude requests are passed through to `api.anthropic.com`.
- Discovery cache: since Claude Code doesn't fetch `/v1/models` with OAuth, model-gateway writes the models into the cache file under `~/.claude/` itself.
- Context Sentry (`synthetic-413`): triggers `/compact` for Codex and Grok before the context limit is exceeded.
- Strips plan mode tools (`EnterPlanMode`, `ExitPlanMode`) from requests going to Codex.
- File sizes: `commands.js` about 3000 lines, `request-worker.js` about 2800 lines.

---

## 3. Planned scope of claude-minigate

### Lessons to keep (from model-gateway)
1. Real Claude passthrough: `claude-opus-*`, `claude-sonnet-*`, `claude-haiku-*`, `claude-fable-*` requests go to `api.anthropic.com` without touching the proxy.
2. `[1m]` pins: so that Opus, Sonnet and Fable don't drop to 200k.
3. Discovery cache and the `claude-<provider>-<model>[1m]` naming.
4. Stripping plan mode tools and tool schema cleanup for Codex.
5. A lightweight context sentry.

### Problems to solve
| Problem | Minigate's approach |
|---|---|
| No logout | Per-provider login / logout commands |
| Unused models are visible | Only logged-in and enabled models are written to discovery |
| Subagent model/effort | Generate general-purpose agents for selected models; a deselected model's agent file is deleted |
| Interactive management | A `/minigate` menu (provider connection, model selection, effort setting) |
| Bloat | Only the necessary code; no RC-compat, OTLP, Windows process scanning or legacy compatibility |

### Providers to support
Codex, OpenCode Go, Kimi, Grok, Cursor. Auth and the proxy side will go through `claude-code-proxy` as much as possible. How auth works for OpenCode Go inside `claude-code-proxy` hasn't been verified yet.

---

## 4. Open questions (awaiting answers)

1. **Location:** Should `claude-minigate` be a new standalone repo (`/Users/fth/Projects/claude-minigate`), or `plugins/claude-minigate` inside `claude-toolshed`?
2. **Agent file location:** Global `~/.claude/agents/`, per-project `.claude/agents/`, or should both be selectable?
3. **Gateway model id in agent frontmatter:** This route hasn't been verified end to end. Should a small test be done first?
4. **OpenCode Go auth:** There seems to be no auth command for OpenCode in `claude-code-proxy`. Should minigate use `claude-code-proxy`'s existing route for this provider, or keep model-gateway's existing `opencode-go-key` approach?
5. **Real Claude path:** Minigate should be built so that it never sends Claude ids to the proxy. Do you approve this decision?
6. **Logout scope:** Should `logout` delete only the credential, or also remove the related models and agent files?

---

## 5. Limits of this file

- Items marked "unverified" above must not be implemented without a real test.
- Whether `claude-code-proxy` routes real Claude requests to Codex, whether subagent frontmatter works with a gateway id, and the OpenCode auth path should each be tested as a separate spike.

---

## 6. Decisions (2026-11-16)

1. **Location:** Separate repo (`/Users/fth/Projects/claude-minigate`).
2. **Agent files:** Global `~/.claude/agents/`.
3. **Gateway id in agent frontmatter:** Works, verified in active use (confirmed by the user, 2026-11-16). Agent files will be generated with `model: claude-mg-<provider>-<model>`.
4. **OpenCode Go:** Through `claude-code-proxy`. The proxy offers no login flow; the key is read from the `CCP_OPENCODE_API_KEY` / `OPENCODE_API_KEY` env variable or the `opencode.apiKey` config key (verified in the proxy docs). Minigate's "login" step would be writing this key into the proxy config.
   - **OpenRouter:** `claude-code-proxy` 0.1.47 (latest release, 2026-10-25), its README and recent commits have no OpenRouter. If it is to be supported, either a new proxy version has to come out, or minigate passes through directly to OpenRouter's own Anthropic-compatible endpoint (unverified).
5. **Claude passthrough:** Claude ids go directly to `api.anthropic.com` and never enter the proxy.
6. **Logout:** Deletes the provider's models and agent files. The same model can be offered by more than one provider (e.g. OpenCode Go and OpenRouter). Proposal: ids include the provider (`claude-openrouter-...`, `claude-opencode-...`), logout removes only that provider's ids, and there is no silent fallback to another provider (billing differs: subscription vs. pay-per-token).

### Addendum (2026-11-16)
- **Naming:** `claude-mg-<provider>-<model>[1m]` (e.g. `claude-mg-codex-gpt-6.1-sol`). The model part must not contain `opus`/`sonnet`/`haiku`/`fable`: Claude Code may pick behavior by model family by searching for these words in the id. This is unverified, but not worth the risk.
- **Question 5 verified (model-gateway):** `request-worker.js` doesn't send Claude ids to the proxy. Only `claude-gpt-*`, `claude-codex-*` and `claude-codex-auto` go to the proxy (`pins.js` codexBaseFromId, `/^gpt-/`). Grok and OpenCode Go stay on the Node side, and everything else is passed through to `api.anthropic.com`. All of the ~89k Claude requests in `request-routes.jsonl` show `backend: anthropic`. The proxy registers ids like `claude-opus-*` as codex aliases in its own registry. So minigate too must never send Claude ids to the proxy and must always send the provider's native id to the proxy.

---

## 7. User notes (2026-11-16)

1. **Selection screen:** An interactive UI. Models are selected or disabled one by one; providers are enabled/disabled.
2. **New models:** The user expects not to run into the problem of new models not showing up in the list.
   - Note: The catalog comes from the `claude-code-proxy models` output, and the proxy only registers models it has verified. When a new model is added upstream, a proxy update is needed for it to enter the list. Minigate should keep the proxy up to date and refresh the catalog on every startup.
   - Proposal: A newly arrived model is added to the list with a "new" label and turned off. If it came turned on, the /model picker would fill up with 100+ models.
3. **No fixed Claude pins will be written to settings.json.** Hand-written ids such as `ANTHROPIC_DEFAULT_OPUS/SONNET/FABLE_MODEL` go stale with updates. (Today model-gateway detects and writes these per CLI version via `detected-pins.json`.)
4. **`_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL`:** Deferred, not on the agenda for now.
5. **The effort clamp will be kept as is.** The rule in model-gateway (`opencodego-backend.js` `mapEffort`): if the requested level is supported it stays as is; if not, it goes up to the next supported level, and if there is none above, the model's highest level is used (e.g. max → high).
   - Note: Today this rule is only applied for OpenCode Go. On Codex and Grok, effort goes to the proxy or upstream as is. Since everything will go through the proxy in Minigate, the rule should be applied in minigate, before the proxy, for all providers. That requires knowing the supported effort levels per model.

---

## 8. claude-code-proxy 0.1.47 facts (2026-11-16, read-only review)

- **Catalog:** `models` only produces plain text (`provider: id, id, ...`); there is no `--json` option. `GET /v1/models` returns 125 entries; each entry has only `id`, `display_name` (in the form "gpt-5.5 (codex)"), `object` and `type`. No effort level or context window information. The provider only appears inside `display_name`.
- **Disabling providers:** The proxy has no such setting. Models from all providers are listed even without login. Minigate has to do the filtering.
- **Auth:** codex, kimi, cursor and grok have `auth login|device|status|logout` commands. `status` output is text; the result is read from the exit code (0 = present, 1 = absent, 2 = error). On macOS, credentials for Codex and Cursor are in the Keychain (`claude-code-proxy.codex` and `.cursor`), and for Kimi and Grok in `~/.config/claude-code-proxy/<provider>/auth.json`. If `CCP_CONFIG_DIR` is set, all of them are written to files. OpenCode has no login; the key is provided via `CCP_OPENCODE_API_KEY`, `OPENCODE_API_KEY` or `opencode.apiKey`.
- **Config:** `~/.config/claude-code-proxy/config.json` (JSON). Port, bind address, `aliasProvider` and provider-specific URLs and settings live here. There is no enable/disable key.
- **Effort (upstream `main` source; 25 commits ahead of v0.1.47, may not be identical):**
  - Codex: the value passes through as is; the proxy doesn't clamp.
  - Kimi and Grok: the proxy clamps itself (e.g. on Grok, max becomes xhigh or high depending on the model).
  - OpenCode: varies by model. On some models an unsupported level returns an **error** (glm, mimo); on others effort is dropped.
  - Cursor: effort is part of the model alias.
- **Updates:** No self-update or version check command. model-gateway downloads the binary from the GitHub release itself.

---

## 9. Round 1 decisions (2026-11-16)

1. **Platform:** Whatever model-gateway supports: macOS, Linux and Windows. There are test machines for Linux and Windows reachable over SSH.
2. **Language:** Node, dependency-free. We don't write claude-code-proxy; we download the latest release from upstream.
3. **Distribution:** A standalone plugin marketplace with its own `marketplace.json`.
4. **Disable and Logout:** Disable provider keeps the credential and removes the models and Generated agents. Logout additionally deletes the credential. Disable model removes only that model and its agent.
5. **Selection screen:** No browser. It must open inside Claude Code, without leaving Claude Code. Ideally a solution that spends no AI tokens. (A suitable mechanism is being researched.)
6. **Coexistence with model-gateway:** No checks. Minigate writes its own settings and overwrites whatever something else wrote. The user manages the switchover themselves.
7. **toolshed branch:** Not Minigate's concern.
8. **Claude pins:** Detected and written automatically for each Claude Code version. No hand-written fixed values.
9. **Catalog:** Read from the proxy's `/v1/models` response. The provider is extracted from `display_name`. Login status comes from the `auth status` exit code, and for OpenCode from whether the key exists. Only entries that are logged in, whose provider is enabled and whose model is selected are written to the `/model` list.
10. **Effort clamp:** If a provider gives a table of supported levels (e.g. the OpenCode catalog), the clamp uses the table. If not, the clamp is learned from the error: one of the allowed levels in the error message is picked according to the rule, the request is resent and the result is cached.

---

## 10. Token-free UI inside Claude Code: research result (2026-11-16)

The only mechanism that meets these requirements is a **mod** (a plugin with a JavaScript hooks module). Docs: https://code.claude.com/docs/en/plugins/mods/overview.md, `interface.md`, `api.md`, `reference.md`.
- The handler of a command registered with `$.command.register({ name: 'minigate', immediate: true })` runs without opening a Claude turn. The handler must return `{}`; otherwise the returned text goes into the transcript and context.
- `$.ui.open({ id, focus: true, closeOnEscape: true })` opens a pane beside the transcript or above the prompt. Keyboard Tab, up/down arrows, Enter and single-key hotkeys can be used. (Verified by ticket 02, 2026-11-25: once the content is taller than the pane, the arrow keys scroll instead of moving focus; a `ui.scroll` hook turns them into focus moves.) Elements: `Box`, `Text`, `Button`, `Input`, `Select`, `Markdown`. There is no Checkbox element; it will be done with Button rows labeled `[x] model`.
- Limits: a tree can have at most 20k elements (100+ models is not a problem). When beside the transcript, the pane takes at most 45% of the terminal width. Mods don't load with `claude -p`, `--safe-mode` or `disableAllHooks`. Mods are on by default since version 2.1.287.
- Commands can be run with `$.process.run`, but there is **no TTY** (verified by ticket 02: `tty`, `[ -t 0 ]` and `stty` fail and stdin is closed; long-running commands use `$.process.spawn`, since `$.process.run` waits for all output and times out). Interactive CLI logins won't work; logins that use a browser or device flow will.
- Example: https://github.com/anthropics/claude-code/tree/main/mods/diff
- Unsuitable: settings hooks (no TTY, they only produce text), `!` mode (output goes into context, Claude replies, no TTY), markdown commands and skills (they open an LLM turn), a TUI via Ctrl+Z (Claude Code leaves the screen).

---

## 11. Round 3 decisions (2026-11-16)

18. **Selection screen:** Mod command `/minigate` (`immediate: true`, returns `{}`, spends no tokens). The pane has provider headings, `[x]`/`[ ]` model rows under them, and Enable/Disable, Login and Logout buttons per provider.
19. **Login:** For providers that support `auth device` (Codex, Grok), the code and URL are shown in the pane. For Kimi and Cursor, `auth login` opens the browser. OpenCode and OpenRouter keys are entered in the pane's `Input` field. To be verified in the first prototype: the entered key must not get into the transcript or context.
20. **Selection state:** A single JSON file, `~/.config/minigate/state.json`. The mod writes it, the gateway reads it. What the gateway learns at runtime (unsupported effort levels) goes to its own file, `~/.config/minigate/learned.json`, which only the gateway writes (decision 2026-11-25).
21. **Restart:** When the selection changes, the pane shows a "restart required" warning. Quitting or restarting Claude Code is the user's job; minigate doesn't do it.
22. **Selection also determines routing:** A deselected model means "don't use it". Its agent file is deleted, and the gateway rejects requests to that id with a clear error. This has a cost: if that model is in use in an open session, the session starts getting errors without waiting for a restart.
23. **No model comes selected on a newly enabled provider.** The user selects the models themselves, and Generated agents are created according to that selection. (This is the same principle as the "new models come turned off" rule in section 7.)

## 12. Round 4 decisions (2026-11-16)

11. **Proxy version:** Replaces the "always latest" decision in section 9 item 2. We choose and pin the proxy version, and the proxy is updated together with the plugin release. No auto-update.
13. **No Remote Control support.** Wiring is only done in the global `settings.json`.
14. **Ports:** Same as model-gateway's (shim 18764, proxy 18765). (Consistent with section 9 item 6: there is no check for whether another process holds the port; it is overwritten.) Updated 2026-11-26: a held port cannot be taken over without killing its holder, so minigate refuses and names the holder. Only a proxy minigate itself started (recorded in `proxy.pid`, command line matching) is stopped.
15. **Credentials:** The proxy manages OAuth credentials. Keys for key-based providers live in minigate's own file (mode 600) and are passed to the proxy through an env variable. All providers the proxy supports are included: Codex, Kimi, Grok, Cursor and OpenCode Go.
17. **Observability:** No OTLP. Only a size-capped JSONL route log is kept.
12. **No guardian:** The SessionStart hook starts minigate, and minigate starts the proxy as a child process and restarts it if it dies.
- **Purpose of Generated agents:** Not billing. The purpose is to make a model callable as a nested subagent.
16. **Generated agent:** A single agent is created for each Selected model id: `~/.claude/agents/mg-<provider>-<model>.md`. The frontmatter has `model: claude-mg-<provider>-<model>` and a default `effort`. If the same model is selected from two providers, two agents are created. The caller can change effort with the `Agent` tool's `effort` parameter.
25. **Agent content:** General-purpose. The `description` field states the model and provider. No tool restrictions.
26. **Agent files:** All live in the `~/.claude/agents/minigate/` folder (e.g. `~/.claude/agents/minigate/codex-gpt-6.1-sol.md`). Claude Code scans this folder recursively (docs: sub-agents, "scans ... recursively"). An agent's identity comes from the `name` field in its frontmatter, not from the folder. So `name: mg-<provider>-<model>` must be unique across the whole agent tree. Every file carries the `<!-- generated-by: minigate -->` marker; minigate only deletes or overwrites files that carry this marker.
27. **Lessons to carry over:** The `[1m]` suffix, plan-mode strip, tool schema cleanup and context sentry. All can be turned on and off per provider.
   - **Prompt caching** must be checked. The proxy manages the cache itself; on Codex `prompt_cache_key` = session id (`src/providers/codex/translate/request.rs:579`). Kimi, OpenCode and Grok also have cache code. Minigate's responsibility is not to break the cache:
     - Claude Code's session header is forwarded unchanged.
     - Tool schema cleanup and plan-mode strip are deterministic: the same input yields exactly the same output on every request.
     - Nothing that varies from request to request (timestamp, counter, etc.) is added to the system prompt or tools.
   - **Acceptance test:** For every provider, the second request in the same session must have `cache_read_input_tokens > 0`.
28. **Turn off minigate button:** Deletes the wiring, pins, marked agent files and `claude-mg-*` entries in the discovery cache, and stops the processes. Credentials are kept.
24. **No effort selection.** There is no per-model effort setting in the pane. This changes item 16: no `effort` is written to Generated agents' frontmatter. Effort is decided by the caller (the `Agent` tool's `effort` parameter) or Claude Code's default. The effort clamp is applied in every case.
29. **Claude-named aliases are hidden:** The proxy's entries named `opus`, `sonnet`, `haiku` or `fable` (e.g. Codex's aliases) are removed from the catalog. Rationale: Claude Code 2.1.325 searches for these words inside the id (`ia()` for family detection, plus the discovery filter and Opus-specific checks). So such an id may drop out of the `/model` list, or Claude Code may treat it like a Claude model. The real `gpt-*` models are already in the list under their own names.
