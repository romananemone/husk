## Lint: sheet limits checked by a script

`node lint/sheet.mjs [<sheet>...]` (no argument = every sheet under `work/`) reads sheets and prints
`<path>:<line> <rule>: <message>`, then one summary line per sheet; exit 1 when any sheet has a problem. It
checks the sheet limits of the base rules and the sheet's format; the rules are listed at the top of the
script. A `note` is not a problem. The orchestrator runs it before every hand-off and, with `Status: done`
set and the pins dropped, before the move to archive, and fixes the output before the brief goes out. It
edits nothing.
