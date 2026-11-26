## Tests

Test like a developer in the middle of a task: run the tests you wrote or changed and the tests of the code you edited. Every test command names its files or a filter; a command without one is the full suite. For shared code that means the tests of the part you changed, not of everything that uses it.

The full suite runs once, at the very end, when the whole job is done (the spec, not a ticket), by whoever owns that job. A clean merge, a rebase or a new worktree is trusted without a run; a conflict you resolved by hand is an edit to that file.

This holds over any skill, ticket or doc that asks for a wider or earlier run.

## Fixes

Fix strategically, in Ousterhout's sense: remove the cause, so the result has
the structure it would have had if designed from the start with the change in
mind. A guard around the symptom is tactical; if no redesign removes it, name
it in your report and it goes to the owner as a proposal.

## General Guidelines

**Do Not Care Development Cost:** When making technical decisions, do not give much weight to development cost. Instead, prefer quality, simplicity, robustness, scalability, and long-term maintainability.

**Ask when anything is unclear:** if a point is ambiguous or open, ask clarifying questions before implementing. Don't hesitate.

## Commits

Don't add Claude co-author or attribution lines to commits or PRs.

Commits follow docs/agents/commits.md: message, staging, landing a ticket, landing a feature. This holds over any skill that commits or merges differently.

## Agent skills

### Issue tracker

Issues are tracked as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) go on each issue file's `Status:` line. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
