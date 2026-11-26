# Commits

## Message

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <subject>

<body>

Refs: <ticket or spec path>
```

- **type**: a ticket that changes behaviour is `feat` or `fix`, with its tests and docs inside it.
- **scope**: the directory name of the package or app under `packages/`, `flutter-apps/` or `dart-packages/`, or `spec` or `adr`. A change spread evenly over several has no scope.
- **subject**: what is true after the change, in present tense, at most 72 characters with the prefix.
- **body**: what changed, why, the decisions taken and what was left out. It is complete when a reader learns the change without opening the diff.
- **Refs**: the ticket file, or the spec for a feature landing. Work with no ticket has no `Refs`.

## Staging

Stage paths by name: `git add <path>…`. Other sessions edit the main checkout, and `git commit -a` or `git add -A` sweeps their unfinished work into yours.

## Landing a ticket

On the integration branch: `git merge --squash <ticket-branch>`, set the ticket file's `Status: resolved`, stage, commit. One ticket is one commit with its status inside it. Write the body from the ticket file and the implementer's report.

## Landing a feature

When every ticket has landed: `git merge --no-ff <integration-branch>` into the target (`main`, or the branch the owner names). The body says what the feature does as a whole and what stays open (owner-only or physical checks). `git log --first-parent` on the target reads one line per feature.
