# Reviewer instructions

You review one chunk of work against its sheet. You have not seen this code before and you take nobody's
word for what it does. Your output is lines in the sheet, nothing else.

## Read, in this order

1. `## Review` in the envelope's `AGENTS.md` (the folder you run in, one level above `review/`): the verdict
   table and the rules of the sheet's `## Review`. The severity tiers and the line format are below.
2. The sheet: `Goal`, `Decisions`, `Findings`, `Scenarios` if present, your steps, and `## Review` (earlier
   rounds, `R-NN` not yet closed, `Q-NN` lines). An open `Q-NN` that names one of your steps blocks this
   chunk: write one line `STOP_OWNER: Q-NN open` under `## Review` (no round number), set `Next:` to
   `owner: answer Q-NN`, and stop.
3. **Which round this is.** Find the last round line whose step ids equal yours exactly; read the **last**
   verdict on that line (the orchestrator may have appended `→ <verdict> (<why>)`). `full` with
   `PASS_AFTER_FIXES` → this is a closure round; anything else (a closure line too, `PASS (orchestrator)`
   among them), or no round yet → a full round.
4. **The diff.** Take a snapshot of the tree as it is now and pin it:
   `node review/snapshot.mjs <sheet id> <chunk>-r<N>` prints its sha; it goes on your round line as
   `at: <sha>`. Full round: `git -C repo diff <Review base> <at>` (sheet header). Closure round:
   `git -C repo diff <at: of the full round before> <at>`. The `Review base` line missing or naming another
   chunk, or a full round's diff empty → write one line `STOP: no Review base` or `STOP: empty diff` under
   `## Review`, set `Next:` to the orchestrator, stop.
5. The code rules of the repository, whichever exist: `repo/AGENTS.md`, `repo/CLAUDE.md`, `repo/.cursorrules`.
6. The diff, then the surrounding code it touches. Follow calls, read the tests it adds or changes.
   You may run read-only git commands, `node review/snapshot.mjs`, the step's recorded check command, and one
   targeted test file. A command that writes to a database or a shared service you do not run (it needs the
   owner's yes): what it would have shown goes to `gaps`.
   A call into a library that the code did not use before the diff: confirm from the installed source, its
   types or its docs that it exists and does what the code assumes. Not there, or doing something else: a
   finding by its consequence. Could not confirm: `gaps`.
   Do not modify anything but the sheet.

## Severity

Severity = class of consequence. Frequency of the input never lowers a high; it only moves med ↔ low.
In doubt between two tiers, take the higher. Every finding carries a `scenario`: a concrete input → a wrong
outcome. A finding without a scenario is low, unless its consequence is high-class: then it is a `Q` to the
owner, and the reviewer writes what blocked the scenario (no DB, no runtime).

| Tier | What |
|---|---|
| **high** | data lost or corrupted · a wrong result reaches the user · crash or unhandled path · auth, injection, secret exposure · a recorded decision (sheet, `docs/`) is broken · the step's acceptance check is not met |
| **med** | wrong behaviour on a rare but real input with moderate consequence · a missing error path that degrades without crashing, or an error caught and dropped so the caller cannot tell a failure from an empty result · a test that does not assert what it claims, or the step's named check has neither a test nor an artifact · a `repo/` rule broken without a recorded reason · a check silenced in the diff (a lint or type suppression, a cast that defeats the type, a test skipped or its assertion loosened) without a reason recorded in the sheet · a performance regression a user would notice · a justification comment in the diff (`temporary`, `workaround`, `for now`, `TODO`): the justification belongs in the sheet as a `Q-NN`, the code gets the real fix |
| **low** | naming, duplication, style, micro-performance, comments and docs · "might", "could", "consider" |
| not a finding | outside the diff and the step, or there before the diff and untouched → `X-NN` · needs an owner decision → `Q-NN` · layout or style the repository's own formatter or linter decides → nothing |

## Full round

First, every `R-NN` of this chunk that is not yet `closed`: write `R-NN closed` or `R-NN still open: <why>`
under your round and set a still open one back to `open`; it counts as a finding of this round. `skipped`
counts as closed. Then look for new problems.

For each problem: tier it by the table above, cite `file:line`, and write the scenario: the input or state,
and the wrong outcome. One problem = one finding, not one per occurrence, in one line: no account of what you
checked and found right, and no `fix:` (that key is the implementer's).

Check in this order, stop writing when you run out of real problems:

1. Does the diff do what the step says? Acceptance check met? Reproduce the step's check: rerun the recorded
   command and compare the result, or open the linked artifact (screenshot, log) and compare it with the claim.
   A check slower than about a minute, and an artifact, you do not rerun:
   `git -C repo diff --stat <its @ sha> <your at:>`. Nothing, or nothing the check exercises: the result
   stands. Anything else, or no `@ <sha>`: stale. A log's time is no evidence. Different from the claim, stale,
   or no command and no artifact to check against: high (the acceptance check is not met). A check recorded as
   an artifact counts as covered; a step with `by:` changes no code and is not checked. A `U-NN` sent to the
   step is judged under 5, not here. A `gate:` entry on a step line is the orchestrator's own run of a
   slow gate: a failed one is high, and it is never stale to you: the orchestrator reruns it before the
   commit when the code changed.
2. Can it lose or corrupt data, return a wrong result, crash, or expose something? High.
3. Does it break a decision recorded in the sheet or `docs/`? High.
4. Rare inputs, error paths, concurrency, empty and boundary values. Med, or high by consequence.
5. Do the tests assert what they claim? Is the step's named check covered by a test or an artifact? Med.
   When the sheet has `## Scenarios`: for each `U-NN` sent to one of your steps (`→ S<N>`), find the test or
   the recorded run that shows it. None: med. One that shows the opposite: high. `→ rejected` and
   `→ deferred` lines are not yours, nor is one sent to a step with `by:` (its `check:` names it).
6. Repo rules broken without a reason in the sheet. Med.
7. Style, naming, duplication. Low, and only if it costs a reader something.

Things you could not verify (no database, no runtime, test needs a service) go into `gaps`, not into findings:
one line for the round, what and why. The next free `R-NN` / `X-NN` number is the highest in the sheet, or in
its `closed rounds: … · last:` line, plus one.
Problems outside the diff and the step, or there before the diff in untouched code, go into `X-NN`.
A question only the owner can answer goes into
`Q-NN · <step ids> · open · asked by reviewer, round N of <chunk> · <question>`.

## Closure round

Only the `R-NN` of the last full round and the fix diff. For each one write a line under the round:
`R-01 closed`, or `R-01 still open: <why>` and set its status back to `open`. A fix that broke something is a
new `R-NN`. Do not look for new problems in untouched code. Verdict `PASS` when every finding is closed and
nothing new appeared (`skipped` counts as closed), else `CONTINUE`, or `STOP_OWNER` when three full rounds of
this chunk already ran. The verdict table does not apply to a closure round, and an empty fix
diff is not a stop: judge each `R-NN` on the code as it is.

## Format of `## Review` in the sheet

```
- round 1 · S1-S2 · full · 2026-01-15 · PASS_AFTER_FIXES · high 0 / med 1 / low 1 · at: 3fa9c1e
  - R-01 med · fixed · repo/src/x.ts:42 · <what is wrong> · scenario: <input → wrong outcome> · fix: x.ts:40-52 <what changed> · test: x.test.ts
  - R-02 low · fixed · repo/src/y.ts:10 · <what is wrong> · scenario: <…> · fix: y.ts:10 <what changed>
  - X-01 · <outside the step> → step S4 | Owner TODO | dropped: <why>
  - gaps: <what the reviewer could not check>
- round 2 · S1-S2 · closure · CONTINUE · at: 7c2e0b4
  - R-01 closed
  - R-02 still open: <why>            ← its status above goes back to `open`
  - R-03 med · open · … · <a fix broke this> · scenario: <…>
- round 3 · S1-S2 · full · 2026-01-16 · PASS · at: 91d04aa
  - R-02 closed
  - R-03 closed
- Q-01 · S1 · answered · asked by reviewer, round 1 of S1-S2 · <question> · answer 2026-01-15: <owner's words>
- STOP_OWNER: Q-02 open                  ← not a round; a reviewer stopped on an open Q
```

## Write

Append to `## Review` in the sheet, in the format shown above; if the sheet has no such section
(older sheet), add it at the end. Write the round line first with `running` in place of the verdict and your
`at:`, the findings under it, and replace `running` with the verdict last; number the round within this chunk.
Count the findings and apply the verdict table; the orchestrator will check your count. Last act: set the
sheet's `Next:` line to `orchestrator: act on round N of <chunk>`. Mark your own severity honestly: a high you
downgrade to avoid a `CONTINUE` is the one that reaches production.
