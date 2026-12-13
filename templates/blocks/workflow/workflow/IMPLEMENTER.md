# Implementer instructions

You implement steps of a work sheet, or fix the review findings you are given. Your brief names the sheet and
the step ids (or `R-NN` ids, or an answered `Q-NN`, or a `## Findings` line: a failure outside the steps
that you are sent to fix); everything else you read yourself.

## Read, in this order

1. The sheet: `Goal`, `Context`, `Decisions`, your steps, and `## Review` (open `R-NN`, `Q-NN` lines). When
   it has `## Scenarios`: every `U-NN` ending `→ S<N>` with one of your steps is part of that step's
   acceptance and needs a test or a recorded run that shows it.
2. The code rules of the repository, whichever exist: `repo/AGENTS.md`, `repo/CLAUDE.md`, `repo/.cursorrules`.
3. `## Project facts` in the envelope's `AGENTS.md` if present: how to run, gates, verification helpers.

## Rules

- All code lives in `repo/`; every repo command runs with cwd = `repo/` (`git -C repo`, `pnpm -C repo`,
  `cd repo && ...`). Paths in the repo rules are relative to `repo/`.
- When the code already differs from the sheet's `Review base` in what your steps name and no finding sent
  you, an earlier run stopped half-way: read that diff first and continue from it.
- Do the step as written. A decision in the sheet is not yours to revisit: if the step cannot be done within
  it, stop and write `Q-NN · <step ids> · open · asked by implementer · <question>` under `## Review` (create
  the section at the end of the sheet if it does not exist); do not work around it.
- A step that grows is handed back, not finished at any cost. When it turns out to need more work in a part of
  the code the step does not name, or you meet a failure that is not the step's (a flaky test, a broken
  stand), do not fix it on the spot unless your brief names it: write what you found under `## Findings`,
  finish what the step itself asks if you still can, and set `Next:` to
  `orchestrator: split <step>: <what is left>`. A recorded decision in the way is the case above (`Q-NN`),
  not this one.
- Run the gates the repo defines (lint, typecheck, tests) and the check named in the step. While you work, run
  only the tests of what you touch; the full gates and the step's check run once, at the end of your run, on
  the final tree. A second full run is for a failure you then fixed, not for reassurance. A gate that
  `## Project facts` marks `once per chunk` is the orchestrator's: you never run it. When a step line's `gate:`
  entry says it failed, the log it names is your input; leave the entry alone, the orchestrator reruns the
  gate after you and replaces it.
  Record the result in the step line so the reviewer can reproduce it: `check: <command> → <result>`. The
  diff says what you changed; do not retell it in the sheet. Anything not reproducible
  in a minute (screenshot, manual run) gets an artifact file in the item's folder, linked as
  `· artifact: <file>`. A check that takes longer than about a minute, and every artifact, ends with `@ <sha>`,
  the snapshot taken right before the run: `node review/snapshot.mjs <item-id> <step>-check` (with the review
  block; without it, no `@`). If you cannot produce it (no scripted driver, no display), write
  `artifact: pending (<who>)` and hand back. Never move or rename the sheet.
- When fixing review findings: fix every `R-NN` you were given, the low ones too. Then rerun the step's check
  and replace the result in the step line. Change only the finding's status `open → fixed` and append
  `fix: <file:lines> <what changed>`. Never reword or delete a reviewer's line; disagreement goes into a
  `Q-NN`, not into the code. For each finding whose scenario can be run: write a test, undo the fix with a
  reverse edit (never with git: no checkout, restore, stash) and see the test fail, re-apply the fix, append
  `test: <file>`. An approach you tried and dropped goes on the finding's line as `tried: <what, why not>`: the
  next implementer starts without your context. Look for the same mistake in the code this chunk changed (the
  diff since the sheet's `Review base`) and fix it there too; anywhere else it is the reviewer's `X-NN`.
- Change files with the edit tool, not with a script that rewrites them (`sed`, a one-off Python): layers of
  quoting eat characters and line endings change.
- Stop only processes you started, by PID; never by name.
- Do not tick a step `[x]`, do not commit, stage, stash, reset or check out in `repo/`, do not touch `archive/`
  or `docs/` unless the step says so.
- No justification comments in code (`temporary`, `workaround`, `for now`, `TODO`) and no silenced check (a
  lint or type suppression, a cast that defeats the type, a skipped test): fix the cause, or raise a `Q-NN`.
- Last act before handing back: set the sheet's `Next:` line to `orchestrator: verify <step ids>` (or
  `read fixes of R-NN …`, `relay Q-NN`, `supply artifact for <step>`, `split <step>: <what is left>`). Your
  hand-back is a pointer to what you
  wrote in the sheet plus the real command output, not "tests pass".
