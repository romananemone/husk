## Scenarios

Optional; sits after grilling, before the steps are written: the sheet exists by then with its header, goal,
context and decisions, and the steps are written after the sorting. Describer: **sonnet** (change here and in
`.claude/agents/describer.md`; without subagents, a separate headless session with the same brief);
instructions `scenarios/DESCRIBER.md`. Run it once per item, at the start, only
when the goal changes behaviour seen from outside (user, operator, API client), data or rights; never for a
one-line fix, refactor, docs, CI or configuration, and never again after fixes. Brief = the path of
`scenarios/DESCRIBER.md` and the sheet path, nothing else. An item that changes such behaviour and goes
without it says so in the sheet: `## Scenarios`, one line `skipped: <why>`.

A second run belongs only to a goal that changed or a step added later that brings behaviour seen from
outside: write `new: <what was added>` under `## Scenarios`, one line, then brief the describer the same way.
It writes scenarios for that line only and leaves the sorted ones as they are. A sorted scenario the changed
goal no longer wants is yours to close: `→ rejected: goal changed <date>` in place of its step, and a
finding about nothing but it becomes `skipped (U-NN rejected)`. A scenario sent to a chunk that already had
its full round reopens it when its last round is `PASS` or `PASS_AFTER_FIXES`:
`→ CONTINUE (changed)` on that round's line (`## Review`).

It writes `## Scenarios` in the sheet and sets `Next:` to `orchestrator: sort scenarios`. Sort it yourself, no
review loop: append to each `U-NN` that has no outcome yet either `→ S<N>` (a step still open, or a new one;
never a ticked step) or `→ rejected: <why>`. One sent to a step with `by:` is named in that step's `check:`
with what was seen (`U-04: <observation>`), since no reviewer reads that step. Each `gap:` is a decision by
`Who decides` (`workflow` block; without it every gap is the owner's): yours, or a `Q-NN` to the owner. Send
the owner the list in chat, one line per scenario with its outcome, in the same message as any `Q-NN` of this
phase. No question: do not wait for an answer; a later objection is an ordinary change of a decision. A
`wide:` line is a question to the owner, one item or several, and the steps wait for the answer.

A scenario sent to a step is part of that step's acceptance: the implementer gives it a test or a recorded
run, and with the review block the reviewer asks for it (none: `med`; the opposite shown: `high`). It is not
sacred either. When a chunk's rounds keep coming back to one scenario (a second `CONTINUE` with a finding on
the same `U-NN`), reread it against the goal: if it describes a case neither the goal nor a recorded decision
asks for, replace its `→ S<N>` with `→ deferred: <why>` and move it to the backlog or `Owner TODO`. This one
product decision is yours by the owner's standing word, whatever `Who decides` says of its kind: write it to
`## Decisions` as `(orchestrator, product)` and name it to the owner in the step's report; his objection sends
it to a step still open or a new one. A finding about nothing but that scenario becomes `skipped (U-NN
deferred)`; a deferred scenario is no longer reviewed. This is for a scenario that turned out strange, never a
way past a first finding.
