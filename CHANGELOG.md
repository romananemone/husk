# Changelog

One entry per version, newest first. A change to `templates/` or to what `husk.mjs` does raises the version in
`package.json` and gets a line here; `node check-templates.mjs` fails when the two disagree. An envelope's
`husk.json` records the version its files were last brought to (`templates`), written by `husk apply --force`.

- **patch** (0.2.x): wording, a fix that asks nothing of an envelope beyond `husk apply --force`.
- **minor** (0.x.0): a new rule, block or command; or an envelope has something to do by hand, named under
  **By hand**.

## 0.2.0 — 2026-12-13

The first numbered version: everything since `0.1.0` (2026-10-30), which was never recorded in an envelope.

- A work item is a folder `work/<id>-<slug>/` with `SHEET.md`; the single-file sheet is gone from the rules.
- Blocks: `review`, `workflow`, `project-facts`, `guard`, `scenarios`, `lint`, `backlog`; `husk add`,
  `husk remove`, `husk blocks`, `apply --dry-run`.
- Review: snapshots pinned under `refs/husk/`, the verdict table, closure rounds, `(table)`, `(owner)`,
  `(approach)`, `(changed)`; closed rounds move to `review-closed.md`.
- The reviewer acts on a silenced check, an unconfirmed library call and a swallowed error; style the
  repository's formatter or linter decides is not a finding.
- `husk new --worktree` undoes what it made when it fails and names what it could not remove.
- `husk version`; `husk apply` reports the envelope's recorded version against this one.

**By hand:** a single-file sheet moves to `work/<id>-<slug>/SHEET.md` (README, upgrade step).
