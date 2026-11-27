# A gateway running older code is replaced at once

A session start that finds a minigate gateway on the router port compares the gateway's Code identity, which the gateway reports on its health path, with its own. The session replaces the gateway when its own code supersedes it: its plugin version is higher, or the versions are equal and the hashes differ. It stops that gateway (SIGTERM, then SIGKILL) and starts its own, even while that gateway is serving other sessions. A gateway whose health answer carries no Code identity is from before this decision and is always replaced. A gateway with a higher version is left alone.

Rationale: a gateway keeps the code it was started with for as long as it runs, while the pane and the Reconciler run the code on disk. After the change in ADR 0003, a gateway started before it looked up OpenCode Go models as `opencode-go/<model>` in a State the new pane had written as `<model>`, and refused every one as not selected. The plugin's version did not change across that commit, so the version alone cannot tell a stale gateway apart; the hash can. The version gives the order: a session still open from before an update runs `minigate start` again on resume, clear or compaction, and without an order it would put the old code back.

The replacement is immediate rather than a handoff that lets the old gateway finish its open requests. A handoff has to move the proxy's port between two gateways and hold the new gateway's non-Claude requests until the old one drains. This happens only when the code changes, and a cut stream costs a retry. A stale gateway costs every request it routes wrongly.

## Consequences

- A stream another open session has in flight on the old gateway is cut when a new session starts on newer code.
- Two installs with the same version and different code, such as a checkout and an installed copy used side by side, replace each other's gateway at every session start.
- After a downgrade, the newer gateway keeps running until it is stopped by hand.
- A turned-off gateway that only relays Claude models is replaced when minigate is turned on again, not at session start.
