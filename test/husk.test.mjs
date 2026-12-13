// Smoke tests of the CLI: each runs husk.mjs as a process against folders in the system temp directory.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HUSK = join(dirname(fileURLToPath(import.meta.url)), "..", "husk.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "husk-test-"));
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@localhost",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@localhost",
};
after(() => rmSync(ROOT, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
function husk(...args) {
  const r = spawnSync(process.execPath, [HUSK, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const read = (dir, rel) => readFileSync(join(dir, rel), "utf8");

let counter = 0;
// A code repository with one commit, then an envelope made around it by `wrap`.
function envelope() {
  const dir = join(ROOT, `e${++counter}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "code.txt"), "code\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const r = husk("wrap", dir);
  assert.equal(r.code, 0, r.err);
  return dir;
}

test("wrap moves the code to repo/ and commits a clean envelope", () => {
  const dir = envelope();
  assert.equal(read(dir, "repo/code.txt"), "code\n");
  for (const f of ["AGENTS.md", "husk.json", "work/_TEMPLATE.md", "archive/INDEX.md", ".gitmodules"]) assert.ok(existsSync(join(dir, f)), f);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.match(git(dir, "ls-files", "-s", "repo"), /^160000 /);
});

test("apply on a fresh envelope writes nothing", () => {
  const dir = envelope();
  const files = git(dir, "ls-files").split("\n").filter((f) => f !== "repo");
  const stamp = () => files.map((f) => statSync(join(dir, f)).mtimeMs).join();
  const before = stamp();
  for (const flags of [[], ["--force"]]) {
    const r = husk("apply", dir, ...flags);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out, /^(wrote|updated|added)/m);
  }
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(stamp(), before, "no file was rewritten");
});

test("add puts a block's files and section in, remove takes them out again", () => {
  const dir = envelope();
  const before = read(dir, "AGENTS.md");
  assert.equal(husk("add", "review", dir).code, 0);
  assert.match(read(dir, "AGENTS.md"), /<!-- husk:block review -->[\s\S]*<!-- \/husk:block review -->/);
  assert.ok(existsSync(join(dir, "review", "REVIEWER.md")));
  assert.deepEqual(JSON.parse(read(dir, "husk.json")).blocks, ["review"]);

  assert.equal(husk("remove", "review", dir).code, 0);
  assert.equal(read(dir, "AGENTS.md"), before);
  assert.ok(!existsSync(join(dir, "review")));
  assert.deepEqual(JSON.parse(read(dir, "husk.json")).blocks, []);
});

test("remove keeps a block file the owner edited", () => {
  const dir = envelope();
  husk("add", "review", dir);
  writeFileSync(join(dir, "review", "REVIEWER.md"), "mine\n");
  const r = husk("remove", "review", dir);
  assert.match(r.out, /kept\s+review[\\/]REVIEWER\.md \(edited locally\)/);
  assert.equal(read(dir, "review/REVIEWER.md"), "mine\n");
});

test("apply --force refreshes husk text and never the owner's", () => {
  const dir = envelope();
  husk("add", "project-facts", dir);
  husk("add", "review", dir);
  const agents = read(dir, "AGENTS.md");
  const facts = "<!-- husk:block project-facts -->\n## Project facts\n\nmine\n<!-- /husk:block project-facts -->";
  const edited = agents
    .replace("## Layout", "## Layout EDITED")
    .replace(/<!-- husk:block project-facts -->[\s\S]*<!-- \/husk:block project-facts -->/, facts) + "\n## My own section\n\nkeep me\n";
  assert.notEqual(edited, agents);
  writeFileSync(join(dir, "AGENTS.md"), edited);
  writeFileSync(join(dir, "docs", "README.md"), "my docs\n");
  writeFileSync(join(dir, "archive", "INDEX.md"), "my index\n");
  writeFileSync(join(dir, "review", "REVIEWER.md"), "stale\n");

  assert.equal(husk("apply", dir).code, 0);
  assert.match(read(dir, "AGENTS.md"), /## Layout EDITED/, "without --force nothing is replaced");
  assert.equal(read(dir, "review/REVIEWER.md"), "stale\n");

  const r = husk("apply", dir, "--force");
  assert.equal(r.code, 0, r.err);
  const now = read(dir, "AGENTS.md");
  assert.doesNotMatch(now, /## Layout EDITED/);
  assert.ok(now.includes(facts), "the project-facts section is the owner's");
  assert.match(now, /## My own section\n\nkeep me/);
  assert.equal(read(dir, "docs/README.md"), "my docs\n");
  assert.equal(read(dir, "archive/INDEX.md"), "my index\n");
  assert.equal(read(dir, "review/REVIEWER.md"), readFileSync(join(dirname(HUSK), "templates", "blocks", "review", "review", "REVIEWER.md"), "utf8"));
});

test("a file that differs from its template only in line endings is not a difference", () => {
  const dir = envelope();
  husk("add", "review", dir);
  const file = join(dir, "review", "REVIEWER.md");
  writeFileSync(file, readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"));
  const agents = read(dir, "AGENTS.md").replace(/\r?\n/g, "\r\n");
  writeFileSync(join(dir, "AGENTS.md"), agents);
  const r = husk("apply", dir, "--force");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /kept\s+review[\\/]REVIEWER\.md/);
  assert.doesNotMatch(r.out, /wrote\s+review[\\/]REVIEWER\.md|differs|updated/);
  assert.match(readFileSync(file, "utf8"), /\r\n/, "the file keeps its line endings");
  assert.equal(read(dir, "AGENTS.md"), agents);
  // Removing a section from a CRLF file leaves no stray blank lines and no mixed endings.
  assert.equal(husk("remove", "review", dir).code, 0);
  assert.ok(!existsSync(file), "the CRLF copy of an unchanged template is removed");
  assert.doesNotMatch(read(dir, "AGENTS.md"), /[^\r]\n|(\r\n){3}/);
});

test("a block name is matched exactly, whatever the file system does with case", () => {
  const dir = envelope();
  const r = husk("add", "Project-Facts", dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /no block Project-Facts/);
  assert.deepEqual(JSON.parse(read(dir, "husk.json")).blocks, []);
});

test("add of a block already listed leaves husk.json as the owner formatted it", () => {
  const dir = envelope();
  husk("add", "lint", dir);
  const compact = JSON.stringify(JSON.parse(read(dir, "husk.json")));
  writeFileSync(join(dir, "husk.json"), compact);
  assert.match(husk("add", "lint", dir, "--dry-run").out, /kept\s+husk\.json/);
  assert.equal(husk("add", "lint", dir).code, 0);
  assert.equal(read(dir, "husk.json"), compact);
});

test("an owner's base seed is never read, so one that cannot be read does not stop apply", () => {
  const dir = envelope();
  rmSync(join(dir, "docs", "README.md"));
  mkdirSync(join(dir, "docs", "README.md"));
  const r = husk("apply", dir, "--force");
  assert.equal(r.code, 0, r.err);
  assert.ok(statSync(join(dir, "docs", "README.md")).isDirectory(), "the owner's entry is as it was");
});

test("a worktree that git made and then reported as failed is undone too", () => {
  const source = join(ROOT, "source-hook");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  // Another worktree whose folder is gone for now (a drive not plugged in): its registration is not this call's.
  git(source, "worktree", "add", "-q", "-b", "elsewhere", join(ROOT, "wt-away"));
  rmSync(join(ROOT, "wt-away"), { recursive: true, force: true });
  writeFileSync(join(source, ".git", "hooks", "post-checkout"), `#!/bin/sh\necho ran > "${join(ROOT, "hook-ran").replaceAll("\\", "/")}"\nexit 1\n`, { mode: 0o755 });
  rmSync(join(ROOT, "hook-ran"), { force: true });
  const dir = join(ROOT, "wt-hook");
  const r = husk("new", dir, "--worktree", source, "--branch", "feat-hook");
  assert.equal(r.code, 1, r.out);
  assert.ok(existsSync(join(ROOT, "hook-ran")), "git got as far as the checkout: the worktree and the branch existed");
  assert.match(r.err, /left nothing behind/);
  assert.ok(!existsSync(dir));
  assert.equal(git(source, "branch", "--list", "feat-hook"), "");
  assert.equal(git(source, "worktree", "list").split("\n").length, 2, "the absent worktree keeps its registration");
});

test("a failed new names the registration and the branch it could not remove", () => {
  const source = join(ROOT, "source-lock");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  // A locked worktree is not removed, and its branch, still checked out there, cannot be deleted.
  writeFileSync(join(source, ".git", "hooks", "post-checkout"), `#!/bin/sh\ngit worktree lock "$(pwd)"\nexit 1\n`, { mode: 0o755 });
  const r = husk("new", join(ROOT, "wt-lock"), "--worktree", source, "--branch", "feat-lock");
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /left behind: the worktree registration of .*wt-lock.* in .*source-lock, branch feat-lock in /);
  assert.doesNotMatch(r.err, /maybe/);
  assert.notEqual(git(source, "branch", "--list", "feat-lock"), "");
});

test("add --dry-run says that husk.json would change", () => {
  const dir = envelope();
  assert.match(husk("add", "lint", dir, "--dry-run").out, /wrote\s+husk\.json \(adds lint/);
});

test("new on a drive that does not exist fails instead of hanging", { skip: process.platform !== "win32" }, () => {
  const letter = [..."QRSTUVWXYZ"].find((l) => !existsSync(`${l}:\\`));
  if (!letter) return;
  const r = spawnSync(process.execPath, [HUSK, "new", `${letter}:\\jobs\\a`, "--clone", join(ROOT, "no-such-repo")], { cwd: ROOT, env: ENV, encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 1, `signal ${r.signal}`);
});

test("apply --dry-run reports and writes nothing", () => {
  const dir = envelope();
  husk("add", "review", dir);
  writeFileSync(join(dir, "AGENTS.md"), read(dir, "AGENTS.md").replace("## Layout", "## Layout EDITED"));
  writeFileSync(join(dir, "review", "REVIEWER.md"), "stale\n");
  rmSync(join(dir, "work", "_TEMPLATE.md"));
  const agents = read(dir, "AGENTS.md");

  const r = husk("apply", dir, "--force", "--dry-run");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^dry run:/);
  assert.match(r.out, /updated AGENTS\.md base region/);
  assert.match(r.out, /wrote\s+review[\\/]REVIEWER\.md/);
  assert.equal(read(dir, "AGENTS.md"), agents);
  assert.equal(read(dir, "review/REVIEWER.md"), "stale\n");
  assert.ok(!existsSync(join(dir, "work", "_TEMPLATE.md")));
});

test("add --dry-run leaves the envelope as it was", () => {
  const dir = envelope();
  const r = husk("add", "lint", dir, "--dry-run");
  assert.equal(r.code, 0, r.err);
  assert.ok(!existsSync(join(dir, "lint")));
  assert.deepEqual(JSON.parse(read(dir, "husk.json")).blocks, []);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("--dry-run is refused for a command that cannot honour it", () => {
  const r = husk("remove", "review", "--dry-run");
  assert.equal(r.code, 1);
  assert.match(r.err, /--dry-run works with apply and add only/);
});

test("an option without its value is refused", () => {
  for (const argv of [["new", "x", "--clone"], ["new", "x", "--worktree", "--branch", "b"]]) {
    const r = husk(...argv);
    assert.equal(r.code, 1);
    assert.match(r.err, /needs a value/);
  }
  assert.ok(!existsSync(join(ROOT, "x")));
});

test("new --clone that fails leaves no folder behind", () => {
  const dir = join(ROOT, "failed-clone");
  const r = husk("new", dir, "--clone", join(ROOT, "no-such-repo"));
  assert.equal(r.code, 1);
  assert.match(r.err, /left nothing behind/);
  assert.ok(!existsSync(dir));
});

test("new that fails before the worktree is made leaves the source repository as it was", () => {
  const source = join(ROOT, "source-rollback");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  const branches = git(source, "branch", "--list");

  // An unknown profile is refused before anything is made.
  const dir = join(ROOT, "deep", "er", "wt-bad");
  const r = husk("new", dir, "--worktree", source, "--profile", "typo");
  assert.equal(r.code, 1);
  assert.match(r.err, /no template profile typo/);
  assert.ok(!existsSync(join(ROOT, "deep")));
  assert.equal(git(source, "branch", "--list"), branches);

  // A worktree that cannot be added (git refuses the branch name) removes the folders this call made.
  const blocked = join(ROOT, "deep3", "wt");
  const r2 = husk("new", blocked, "--worktree", source, "--branch", "bad..name");
  assert.equal(r2.code, 1);
  assert.match(r2.err, /left nothing behind/);
  assert.ok(!existsSync(join(ROOT, "deep3")), "the parent folder made by this call is removed too");
  assert.equal(git(source, "branch", "--list"), branches);
  assert.equal(git(source, "worktree", "list").split("\n").length, 1);
});

test("new that fails while building the envelope empties a folder that was empty before", () => {
  const source = join(ROOT, "source-empty-dir");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  const dir = join(ROOT, "was-empty");
  mkdirSync(dir);
  // `git init` of the envelope is refused: the default branch name is not a valid one.
  const env = { ...ENV, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "init.defaultBranch", GIT_CONFIG_VALUE_0: "bad..name" };
  const r = spawnSync(process.execPath, [HUSK, "new", dir, "--worktree", source, "--branch", "feat-empty"], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /left nothing behind/);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(git(source, "branch", "--list", "feat-empty"), "");
  assert.equal(git(source, "worktree", "list").split("\n").length, 1);
});

test("an initial commit that git refuses leaves the envelope built and staged", () => {
  const dir = join(ROOT, "unsigned");
  mkdirSync(dir);
  writeFileSync(join(dir, "code.txt"), "code\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  // Signing is demanded and the signing program does not exist: every commit from here on is refused.
  const env = { ...ENV, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "true", GIT_CONFIG_KEY_1: "gpg.program", GIT_CONFIG_VALUE_1: "no-such-gpg-program" };
  const r = spawnSync(process.execPath, [HUSK, "wrap", dir], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /the initial commit was refused/);
  assert.ok(existsSync(join(dir, "AGENTS.md")));
  assert.equal(read(dir, "repo/code.txt"), "code\n");
  const staged = git(dir, "status", "--porcelain");
  for (const f of ["AGENTS.md", ".gitmodules", "husk.json", "repo"]) assert.match(staged, new RegExp(`^A  ${f.replace(".", "\\.")}$`, "m"), f);
});

test("new --clone of a repository without commits leaves nothing behind", () => {
  const empty = join(ROOT, "empty-remote");
  mkdirSync(empty);
  git(empty, "init", "-q");
  const dir = join(ROOT, "from-empty");
  const r = husk("new", dir, "--clone", empty);
  assert.equal(r.code, 1);
  assert.match(r.err, /no commits yet/);
  assert.ok(!existsSync(dir));
});

test("a worktree registration that was there before the call is left alone", () => {
  const source = join(ROOT, "source-stale");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  const dir = join(ROOT, "wt-stale");
  git(source, "worktree", "add", "-q", "-b", "old", join(dir, "repo"));
  rmSync(dir, { recursive: true, force: true });
  const r = husk("new", dir, "--worktree", source, "--branch", "old");
  assert.equal(r.code, 1, r.out);
  assert.equal(git(source, "worktree", "list").split("\n").length, 2, "the old registration is still there");
  assert.match(git(source, "branch", "--list", "old"), /old/);
});

test("new --worktree makes an envelope on a branch", () => {
  const source = join(ROOT, "source");
  mkdirSync(source);
  writeFileSync(join(source, "a.txt"), "a\n");
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "first");
  const dir = join(ROOT, "wt");
  const r = husk("new", dir, "--worktree", source, "--branch", "feature");
  assert.equal(r.code, 0, r.err);
  assert.equal(read(dir, "repo/a.txt"), "a\n");
  assert.equal(git(join(dir, "repo"), "rev-parse", "--abbrev-ref", "HEAD"), "feature");
});

test("a section marker without its end is reported, not guessed", () => {
  const dir = envelope();
  husk("add", "review", dir);
  writeFileSync(join(dir, "AGENTS.md"), read(dir, "AGENTS.md").replace("<!-- /husk:block review -->", ""));
  const r = husk("apply", dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /husk:block review --> without/);
});

test("the envelope records the version of its templates, and only apply --force moves it", () => {
  const version = JSON.parse(readFileSync(join(dirname(HUSK), "package.json"), "utf8")).version;
  assert.equal(husk("version").out.trim(), `husk ${version}`);
  assert.equal(husk("--version").out.trim(), `husk ${version}`);
  const dir = envelope();
  assert.equal(JSON.parse(read(dir, "husk.json")).templates, version);
  assert.match(husk("apply", dir).out, new RegExp(`^templates ${version.replaceAll(".", "\\.")}$`, "m"));

  // An envelope made by an older husk: another version, or none at all.
  for (const old of ["0.0.1", undefined]) {
    const marker = { ...JSON.parse(read(dir, "husk.json")), templates: old };
    const before = `${JSON.stringify(marker)}\n`;
    writeFileSync(join(dir, "husk.json"), before);
    const said = old ?? "not recorded";
    assert.match(husk("apply", dir).out, new RegExp(`^templates ${said}, husk is `, "m"));
    assert.equal(read(dir, "husk.json"), before, "a plain apply records nothing");
    assert.match(husk("apply", dir, "--force", "--dry-run").out, new RegExp(`^templates ${said} → \\S+$`, "m"));
    assert.equal(read(dir, "husk.json"), before, "a dry run records nothing");
    assert.match(husk("apply", dir, "--force").out, new RegExp(`^templates ${said} → `, "m"));
    assert.equal(JSON.parse(read(dir, "husk.json")).templates, version);
  }
});
