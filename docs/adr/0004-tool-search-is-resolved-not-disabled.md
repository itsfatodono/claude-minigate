# Tool search is resolved for non-Claude models, not turned off

Claude Code's tool search sends unloaded tools with `defer_loading` and names the ones to load in `tool_reference` blocks, which only Claude models understand. minigate resolves this per request for Minigate models (each reference becomes text, the referenced tools are sent loaded, the other deferred tools are left out) instead of setting `ENABLE_TOOL_SEARCH`, because that setting is session-wide and would turn tool search off for Claude models too.

## Consequences

- A tool loaded through tool search joins the leading tool list, so the request after its first load misses the provider's prompt cache once. It is the one place where a Request transform changes bytes before the newest message.
