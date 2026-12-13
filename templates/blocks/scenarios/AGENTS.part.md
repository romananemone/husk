## Scenarios

Optional; sits after grilling, before the steps are written. Describer: **sonnet** (change here and in
`.claude/agents/describer.md`); instructions `scenarios/DESCRIBER.md`. Run it once per item, at the start, only
when the goal changes behaviour seen from outside (user, operator, API client), data or rights; never for a
one-line fix, refactor, docs, CI or configuration, and never again after fixes. Brief = the path of
`scenarios/DESCRIBER.md` and the sheet path, nothing else. An item that changes such behaviour and goes
without it says so in the sheet: `## Scenarios`, one line `skipped: <why>`.

A second run belongs only to a goal that changed or a step added later that brings behaviour seen from
outside: write `new: <what was added>` under `## Scenarios`, one line, then brief the describer the same way.
It writes scenarios for that line only and leaves the sorted ones as they are.

It writes `## Scenarios` in the sheet and sets `Next:` to `orchestrator: sort scenarios`. Sort it yourself, no
review loop: append to each `U-NN` either `→ S<N>` (it becomes that step's check, recorded and reproduced like
any check) or `→ rejected: <why>`. Each `gap:` is a decision by `Who decides` (`workflow` block; without it
every gap is the owner's): yours, or a `Q-NN` to the owner. Send the owner the list in chat, one line per
scenario with its outcome, in the same message as any `Q-NN` of this phase. No question: do not wait for an
answer; a later objection is an ordinary change of a decision. A `wide:` line is a question to the owner:
one item or several.

A scenario sent to a step is part of that step's acceptance: with the review block, the reviewer asks for the
test or the run that shows each `U-NN` of the chunk. It is not sacred either. When a chunk's rounds keep
coming back to one scenario (a second `CONTINUE` with a finding on the same `U-NN`), reread it against the
goal: if it describes a case the goal does not need, replace its `→ S<N>` with `→ deferred: <why>`, write the
decision as `(orchestrator, product)`, and move it to the backlog or `Owner TODO`. A deferred scenario is no
longer reviewed. This is for a scenario that turned out strange, never a way past a first finding.
