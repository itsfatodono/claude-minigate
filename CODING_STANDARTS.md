## Fixes

Fixes are strategic, in John Ousterhout's sense (_A Philosophy of Software Design_): a fix removes the cause, so the design that made the defect possible changes and the defect cannot be written again. A fix that guards the symptom (a check, a retry, a delay, a pin, a special case, an alias, a window left open) is _tactical_ and is a finding. A guard on top of a guard is the clearest one.

- A finding names its cause, the design that allowed the defect, not a recipe. When the cause is the design, the finding asks for the redesign of the smallest unit that holds both needs. It is done when that unit has the structure it would have had if it had been designed from the start with that change in mind.
- A guard that no redesign inside that unit can replace goes to the owner as a proposal. It does not ship as "narrowed".
- A guard whose reason is gone (an alias kept to dodge a migration that has since landed) is a finding.

## Comments

The default is no comment. Write one only when a reader of the code on screen would get something wrong without it: a reason, a constraint, a trap (units, what null means, ordering, a platform quirk). A comment that fails this test is a finding however short it is: delete it, don't shorten it.

- What the code already shows gets no comment, even a contract callers rely on: names, types, an early return, a throw, a `?? null`, a check in the caller, an error's class name. `/// The user's email.` above `String email` is a finding. A comment that defines what a name means asks for a better name.
- One or two lines, never longer than the code it sits on. When the why needs more, the code usually needs a better name or a split.
- No history: "used to be", "changed from", "now we", fix and ticket stories go in the commit message. The comments must not reveal that the code was ever different.
- A doc comment on a public member states what callers can rely on beyond the signature and body, not how it is built.
- A diff that changes behaviour fixes or deletes the comments it made wrong.

### Examples

Bad: a real contract, but the body already shows it.

```js
// Returns null when the user is not found.
function findUser(id) {
  return users.get(id) ?? null;
}
```

Good: a trap no line of code reveals.

```js
// Seconds, not milliseconds: the upstream's `expires_in`.
const expiresAt = Date.now() + body.expires_in * 1000;
```

Bad: describes the widget, tells its history, and buries the one reason in the last line.

```dart
/// The two answers a transcription needs, side by side under the player:
/// which language to decode in, and whether to look for speakers at all.
/// They used to be a full-width card wrapping a Material dropdown, which
/// took more room on the screen than it earned. [Wrap] rather than a row
/// because the embedded side sheet gets narrow enough to need two lines.
```

Good: only the reason.

```dart
/// [Wrap], not a row: the embedded side sheet can be too narrow for one line.
```
