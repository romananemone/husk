// Tests of the scripts that blocks install into an envelope: the guard hook, the sheet lint, the snapshot.
// Each script finds its envelope from its own path, so it is copied into a throwaway envelope first.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const BLOCKS = join(dirname(fileURLToPath(import.meta.url)), "..", "templates", "blocks");
const ROOT = mkdtempSync(join(tmpdir(), "husk-blocks-"));
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
after(() => rmSync(ROOT, { recursive: true, force: true }));

let counter = 0;
function envelope(block) {
  const dir = join(ROOT, `env${++counter}`);
  mkdirSync(dir);
  cpSync(join(BLOCKS, block, block), join(dir, block), { recursive: true });
  return dir;
}
const node = (script, args = [], input) => {
  const r = spawnSync(process.execPath, [script, ...args], { env: ENV, encoding: "utf8", input });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

// ---- guard ------------------------------------------------------------------------------------

function guard(dir, command) {
  const r = node(join(dir, "guard", "guard.mjs"), [], JSON.stringify({ tool_name: "Bash", tool_input: { command } }));
  assert.equal(r.code, 0, r.err);
  return r.out.trim() ? JSON.parse(r.out).hookSpecificOutput.permissionDecision : "pass";
}

test("guard denies what hits more than the agent's own work", () => {
  const dir = envelope("guard");
  for (const c of [
    "taskkill /F /IM node.exe",
    "pkill -f vite",
    "killall node",
    "Stop-Process -Name node -Force",
    "Get-Process node | Stop-Process",
    "kill $(pgrep node)",
    "docker rm -f $(docker ps -aq)",
    "docker system prune -af",
  ]) assert.equal(guard(dir, c), "deny", c);
});

test("guard asks before what git cannot bring back", () => {
  const dir = envelope("guard");
  for (const c of [
    "git stash",
    "git -C repo reset --hard HEAD~1",
    "git checkout -- src/a.ts",
    "git restore src/a.ts",
    "git clean -fd",
    "rm -rf /c/other/project",
    "rm -rf ../sibling",
    "Remove-Item -Recurse -Force C:\\other",
  ]) assert.equal(guard(dir, c), "ask", c);
});

test("guard lets ordinary commands through", () => {
  const dir = envelope("guard");
  for (const c of [
    "git status",
    "git stash list",
    "git checkout main",
    "git restore --staged src/a.ts",
    "kill 12345",
    "taskkill /PID 4242 /F",
    "rm -rf node_modules",
    `rm -rf ${dir.replaceAll("\\", "/")}/repo/.next`,
    `Remove-Item -Recurse -Force ${dir}\\repo\\dist`,
    "docker rm my-container",
  ]) assert.equal(guard(dir, c), "pass", c);
});

test("guard asks when its patterns cannot be read, and is silent without a command", () => {
  const dir = envelope("guard");
  assert.equal(node(join(dir, "guard", "guard.mjs"), [], JSON.stringify({ tool_input: { file_path: "x" } })).out, "");
  writeFileSync(join(dir, "guard", "patterns.json"), "{broken");
  assert.equal(guard(dir, "git status"), "ask");
});

test("every guard pattern compiles and carries a reason", () => {
  const patterns = JSON.parse(readFileSync(join(BLOCKS, "guard", "guard", "patterns.json"), "utf8"));
  for (const kind of ["deny", "ask"]) {
    assert.ok(patterns[kind].length > 0);
    for (const rule of patterns[kind]) {
      assert.doesNotThrow(() => new RegExp(rule.pattern, "i"));
      assert.ok(rule.why);
    }
  }
});

// ---- lint -------------------------------------------------------------------------------------

const SHEET = `# 001 — x

Status: active
Opened: 2026-01-01
Next: orchestrator: go

## Goal

g

## Steps

- [x] S1 — a · check: npm test → 3 passed · sha: abc1234
- [ ] S2 — b · check: pending

## Review

- round 1 · S2 · full · 2026-01-02 · PASS_AFTER_FIXES · high 0 / med 0 / low 1 · at: abc1234
  - R-01 low · fixed · repo/a.ts:1 · wrong · scenario: x → y · fix: a.ts:1 z
`;

function lint(text, files = {}) {
  const dir = envelope("lint");
  const item = join(dir, "work", "001-x");
  mkdirSync(item, { recursive: true });
  writeFileSync(join(item, "SHEET.md"), text);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(item, name), content);
  const r = node(join(dir, "lint", "sheet.mjs"));
  return { ...r, rules: [...r.out.matchAll(/^.+?:\d+ ([\w-]+): /gm)].map((m) => m[1]) };
}

test("lint passes a sheet in the template's form", () => {
  const r = lint(SHEET);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /SHEET\.md: ok/);
});

test("lint finds no sheets in an empty envelope", () => {
  const dir = envelope("lint");
  const r = node(join(dir, "lint", "sheet.mjs"));
  assert.equal(r.code, 0);
  assert.match(r.out, /no sheets found/);
});

test("lint reports each broken rule by its name", () => {
  const cases = {
    header: SHEET.replace("Status: active\n", ""),
    "step-line": SHEET.replace("S2 — b", `S2 — ${"b".repeat(700)}`),
    line: SHEET.replace("\ng\n", `\n${"g".repeat(1600)}\n`),
    size: SHEET + `\n## Findings\n\n${"- a finding line of ordinary length that repeats\n".repeat(800)}`,
    placeholder: SHEET.replace("check: npm test → 3 passed", "check: <command → result once done>"),
    id: SHEET + "  - R-01 low · open · repo/b.ts:2 · again · scenario: x → y\n",
    running: SHEET + "- round 2 · S2 · full · 2026-01-03 · running\n",
    "closed-rounds": SHEET.replace("- [ ] S2", "- [x] S2"),
    "sha-later": SHEET.replace("Status: active", "Status: done").replace("sha: abc1234", "sha: later"),
    check: SHEET.replace(" · check: npm test → 3 passed", ""),
    gate: SHEET.replace("sha: abc1234", "gate: pnpm e2e → FAILED · sha: abc1234"),
    scenario: SHEET + "\n## Scenarios\n\n- U-01 · owner opens x → sees y → S9\n",
  };
  // A check may say where its command is written.
  assert.equal(lint(SHEET.replace("check: npm test → 3 passed", "check (command in steps/S1.md): 3 passed")).code, 0);
  // Scenario ids are unique like the others, and a scenario sent to a real step is fine.
  assert.ok(lint(SHEET + "\n## Scenarios\n\n- U-01 · a → b → S2\n- U-01 · c → d → rejected: no\n").rules.includes("id"));
  assert.equal(lint(SHEET + "\n## Scenarios\n\n- U-01 · a → b → S1, S2\n- U-02 · c → d → rejected: no\ngap: e → D-01\n").code, 0);
  // A ticked step needs a result, not an empty field or a promise of one.
  assert.deepEqual(lint(SHEET.replace("check: npm test → 3 passed", "check:")).rules, ["check"]);
  assert.deepEqual(lint(SHEET.replace("check: npm test → 3 passed", "check: pending")).rules, ["check"]);
  // What follows the last arrow is the outcome: a rejected scenario whose text names a step is not sent to it.
  assert.equal(lint(SHEET + "\n## Scenarios\n\n- U-01 · buyer reads model → S20 → rejected: outside\n").code, 0);
  // An answer copied to Decisions is a reference; the same step id twice is a duplicate.
  assert.equal(lint(SHEET.replace("## Steps", "## Decisions\n\n- Q-01 · yes, as asked\n\n## Steps") + "- Q-01 · S2 · answered · asked by reviewer · q · answer: yes\n").code, 0);
  assert.ok(lint(SHEET.replace("- [ ] S2", "- [ ] S1")).rules.includes("id"));
  // `pending` alone is a promise; as the first word of a result or of a file name it is not.
  assert.equal(lint(SHEET.replace("check: npm test → 3 passed", "check: pending orders displayed")).code, 0);
  assert.equal(lint(SHEET.replace("sha: abc1234", "artifact: pending-orders.png · sha: abc1234"), { "pending-orders.png": "x" }).code, 0);
  assert.deepEqual(lint(SHEET.replace("sha: abc1234", "artifact: ok.png, pending (owner) · sha: abc1234"), { "ok.png": "x" }).rules, ["artifact"]);
  assert.deepEqual(lint(SHEET.replace("check: npm test → 3 passed", "check: pending @ abc1234")).rules, ["check"]);
  assert.deepEqual(lint(SHEET.replace("check: npm test → 3 passed", "check: Pending")).rules, ["check"]);
  assert.equal(lint(SHEET.replace("check: npm test → 3 passed", "by: owner · check: pending, then approved by owner")).code, 0);
  // The step's own words may hold `check:`; the result is the last one.
  assert.equal(lint(SHEET.replace("S1 — a", "S1 — show the status check: pending, then done")).code, 0);
  assert.deepEqual(lint(SHEET.replace("S1 — a · check: npm test → 3 passed", "S1 — add an integrity check: compare rows · check: pending")).rules, ["check"]);
  assert.equal(lint(SHEET.replace("sha: abc1234", "artifact: pending/shot.png · sha: abc1234")).rules.includes("artifact"), true);
  // A note after the step, with an arrow of its own or without, does not hide where the scenario is sent.
  for (const tail of ["S9, see Q-01 → answered", "S9 [x → y]", "S2-S3"]) assert.deepEqual(lint(SHEET + `\n## Scenarios\n\n- U-01 · a → b → ${tail}\n`).rules, ["scenario"], tail);
  for (const tail of ["S3-compatible URL is returned", "rejected: goal changed 2026-01-02, was → S9", "S1-S2"]) assert.equal(lint(SHEET + `\n## Scenarios\n\n- U-01 · a → b → ${tail}\n`).code, 0, tail);
  assert.deepEqual(lint(SHEET.replace("sha: abc1234", "artifact: pending — waiting for owner · sha: abc1234")).rules, ["artifact"]);
  // A scenario not sorted yet may describe an outcome that starts like a step id.
  assert.equal(lint(SHEET + "\n## Scenarios\n\n- U-01 · operator opens storage → S3 bucket listed\n- U-02 · a → b → S2 (fallback → S9)\n").code, 0);
  for (const tail of ["S9 (A → B)", "S9 — manual", "S9 (fallback → S2)"]) assert.deepEqual(lint(SHEET + `\n## Scenarios\n\n- U-01 · a → b → ${tail}\n`).rules, ["scenario"]);
  assert.deepEqual(lint(SHEET + "\n## Scenarios\n\n- U-01 · submit bad form → rejected with 403 → S9\n").rules, ["scenario"]);
  // Only a `Q-NN` may be repeated under Decisions.
  assert.ok(lint(SHEET.replace("## Steps", "## Decisions\n\n  - R-01 low · open · a.ts:1 · copy · scenario: x → y\n\n## Steps")).rules.includes("id"));
  for (const [rule, text] of Object.entries(cases)) {
    const r = lint(text);
    assert.equal(r.code, 1, `${rule}: ${r.out}`);
    assert.ok(r.rules.includes(rule), `${rule} expected, got ${r.rules.join(", ") || "none"}`);
  }
});

test("lint checks that a named artifact exists and is not empty", () => {
  const text = SHEET.replace("check: pending", "check: seen · artifact: shot.png, logs/run.log @ abc1234 (run 1: old.log)");
  assert.deepEqual(lint(text).rules, ["artifact", "artifact"]);
  // An open step may name the file it plans to make; a ticked one, or one with its `@ <sha>`, is checked.
  assert.equal(lint(SHEET.replace("check: pending", "check: pending · artifact: planned.png")).code, 0);
  assert.deepEqual(lint(SHEET.replace("sha: abc1234", "artifact: gone.png · sha: abc1234")).rules, ["artifact"]);
  // The name may stand in backticks or be followed by a description.
  assert.deepEqual(lint(SHEET.replace("check: pending", "artifact: `s2.png` @ abc1234")).rules, ["artifact"]);
  assert.deepEqual(lint(SHEET.replace("check: pending", "artifact: s3.png — the login page @ abc1234")).rules, ["artifact"]);
  assert.deepEqual(lint(SHEET.replace("check: pending", "artifact: `login screen.png` @ abc1234")).rules, ["artifact"]);
  assert.equal(lint(SHEET.replace("check: pending", "artifact: `login screen.png` @ abc1234"), { "login screen.png": "x" }).code, 0);
  // Another item's file and a folder of that name are not this item's artifact.
  assert.match(lint(SHEET.replace("check: pending", "artifact: ../other/shot.png @ abc1234")).out, /outside the item's folder/);
  const folder = envelope("lint");
  mkdirSync(join(folder, "work", "001-x", "shot.png"), { recursive: true });
  writeFileSync(join(folder, "work", "001-x", "SHEET.md"), SHEET.replace("check: pending", "artifact: shot.png @ abc1234"));
  assert.match(node(join(folder, "lint", "sheet.mjs")).out, /shot\.png is named as an artifact and is not beside the sheet/);
  const dir = envelope("lint");
  const item = join(dir, "work", "001-x");
  mkdirSync(join(item, "logs"), { recursive: true });
  writeFileSync(join(item, "SHEET.md"), text);
  writeFileSync(join(item, "shot.png"), "x");
  writeFileSync(join(item, "logs", "run.log"), "");
  const empty = node(join(dir, "lint", "sheet.mjs"));
  assert.match(empty.out, /logs\/run\.log is named as an artifact and is empty/);
  writeFileSync(join(item, "logs", "run.log"), "x");
  assert.equal(node(join(dir, "lint", "sheet.mjs")).code, 0);
  assert.equal(lint(SHEET.replace("check: pending", "artifact: pending (owner)")).code, 0);
  // A ticked step cannot still wait for its artifact; a name in backticks is read whole, brackets and all.
  assert.deepEqual(lint(SHEET.replace("sha: abc1234", "artifact: pending (owner) · sha: abc1234")).rules, ["artifact"]);
  assert.deepEqual(lint(SHEET.replace("check: pending", "artifact: `login (2).png` @ abc1234")).rules, ["artifact"]);
  assert.deepEqual(lint(SHEET.replace("check: pending", "artifact: `transcript` @ abc1234")).rules, ["artifact"]);
  assert.equal(lint(SHEET.replace("check: pending", "artifact: `login (2).png` @ abc1234"), { "login (2).png": "x" }).code, 0);
});

test("lint finds the snapshot pins left on a done sheet before it moves to the archive", () => {
  const dir = envelope("lint");
  const item = join(dir, "work", "001-x");
  const repo = join(dir, "repo");
  mkdirSync(item, { recursive: true });
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: ENV, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  git("update-ref", `refs/husk/${dir.split(/[\\/]/).pop()}/001-x/S1`, "HEAD");
  const done = SHEET.replace("Status: active", "Status: done");
  writeFileSync(join(item, "SHEET.md"), SHEET);
  assert.equal(node(join(dir, "lint", "sheet.mjs")).code, 0, "an active item keeps its pins");
  writeFileSync(join(item, "SHEET.md"), done);
  assert.match(node(join(dir, "lint", "sheet.mjs")).out, /pins: 1 snapshot pin\(s\) left/);
  // Refs that cannot be read are a problem, not a clean sheet.
  rmSync(join(repo, ".git"), { recursive: true, force: true });
  assert.match(node(join(dir, "lint", "sheet.mjs")).out, /pins: could not read the snapshot pins/);
});

test("lint treats an unknown section as a note, and a missing sheet as an error of its own", () => {
  const r = lint(SHEET + "\n## Run locally\n\nx\n");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 note\(s\)/);
  const dir = envelope("lint");
  assert.equal(node(join(dir, "lint", "sheet.mjs"), [join(dir, "nope.md")]).code, 2);
});

// ---- snapshot ---------------------------------------------------------------------------------

function snapshotEnvelope() {
  const dir = envelope("review");
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: ENV, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repo, "tracked.txt"), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  const snap = (...args) => {
    const r = node(join(dir, "review", "snapshot.mjs"), args);
    assert.equal(r.code, 0, r.err);
    return r.out.trim();
  };
  return { repo, git, snap };
}

test("snapshot holds the tree as it is, untracked files included, and touches nothing", () => {
  const { repo, git, snap } = snapshotEnvelope();
  writeFileSync(join(repo, "tracked.txt"), "two\n");
  writeFileSync(join(repo, "new.txt"), "new\n");
  const before = git("status", "--porcelain");
  const sha = snap();
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.equal(git("show", `${sha}:tracked.txt`), "two");
  assert.equal(git("show", `${sha}:new.txt`), "new");
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(readFileSync(join(repo, "tracked.txt"), "utf8"), "two\n");
  assert.equal(readFileSync(join(repo, "new.txt"), "utf8"), "new\n");
  assert.equal(git("diff", "--cached", "--name-only"), "", "the real index holds nothing new");
  assert.equal(git("for-each-ref", "refs/husk"), "", "no pin without an item id");
});

test("a pin is never moved: a taken label gets .2, the same tree gets nothing new", () => {
  const { repo, git, snap } = snapshotEnvelope();
  const refs = () => git("for-each-ref", "--format=%(refname) %(objectname)", "refs/husk").split("\n").filter(Boolean);
  const first = snap("001-x", "S1");
  assert.equal(refs().length, 1);
  assert.match(refs()[0], new RegExp(`/001-x/S1 ${first}$`));
  // A later second, or another identity in the environment, must not change the sha of an unchanged tree.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
  assert.equal(snap("001-x", "S1"), first);
  const other = spawnSync(process.execPath, [join(repo, "..", "review", "snapshot.mjs"), "001-x", "S1"], {
    env: { ...ENV, GIT_AUTHOR_NAME: "bot", GIT_AUTHOR_EMAIL: "bot@ci", GIT_COMMITTER_NAME: "ci", GIT_COMMITTER_EMAIL: "ci@ci", GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2002-02-02T00:00:00Z" },
    encoding: "utf8",
  });
  assert.equal(other.stdout.trim(), first);
  assert.equal(refs().length, 1);

  writeFileSync(join(repo, "tracked.txt"), "changed\n");
  const second = snap("001-x", "S1");
  assert.notEqual(second, first);
  assert.equal(refs().length, 2);
  assert.ok(refs().some((r) => r.endsWith(`/001-x/S1 ${first}`)), "the first pin stays where it was");
  assert.ok(refs().some((r) => r.endsWith(`/001-x/S1.2 ${second}`)));
});

test("--drop removes the pins of one item only", () => {
  const { git, snap } = snapshotEnvelope();
  snap("001-x", "S1");
  snap("001-x", "S1-r1");
  snap("002-y", "S1");
  assert.match(snap("--drop", "001-x"), /dropped 2 pin\(s\) of 001-x/);
  const left = git("for-each-ref", "--format=%(refname)", "refs/husk").split("\n").filter(Boolean);
  assert.equal(left.length, 1);
  assert.match(left[0], /\/002-y\/S1$/);
});
