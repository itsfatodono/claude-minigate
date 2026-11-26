# Model ids are provider-scoped and there is no silent fallback

The same model can be offered by more than one provider (e.g. Kimi is on both OpenCode Go and OpenRouter). So every Minigate model id includes the provider (`claude-mg-<provider>-<model>`). Logout removes only that provider's ids. When a provider goes away, requests are not silently redirected to another provider.

Rationale: providers bill differently (subscription vs. pay-per-token). A silent fallback would make the user spend money without knowing it. And if the same id went to one provider today and another tomorrow, both behavior and cost would become unpredictable.
