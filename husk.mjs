#!/usr/bin/env node
// husk: wraps a code repository in an envelope folder that holds the agent process files
// (AGENTS.md, work/, archive/, docs/) in its own git, while the code keeps its own git in ./repo.
// Templates live in ./templates/<profile>/ and mirror the envelope layout one to one. Optional
// blocks in ./templates/blocks/<name>/ add files the same way plus one section to AGENTS.md,
// kept between <!-- husk:block NAME --> markers.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_DIR = "repo";
const MARKER = "husk.json";
// The version of the templates (package.json); `apply --force` records it in the envelope's husk.json.
const VERSION = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")).version;

const USAGE = `usage:
  husk wrap  <repo-path>                       swap in place: <repo-path> becomes the envelope, code moves to <repo-path>/repo
  husk new   <dir> --clone <url>               fresh clone into <dir>/repo
  husk new   <dir> --worktree <repo> [--branch <name>]   worktree of an existing repo into <dir>/repo
  husk apply  [dir]                            copy template files that are missing, report the ones that differ
  husk add    <block> [dir]                    add a block: its files + its section in AGENTS.md
  husk remove <block> [dir]                    remove a block's section and its unchanged files
  husk blocks                                  list available blocks
  husk version                                 this husk's version (also --version)
options: --profile <name>   templates/<name>, default base
         --init-git         wrap: a folder without .git gets "git init" + an initial commit first
         --no-commit        do not create the initial envelope commit
         --force            apply, add: refresh husk-owned files, the base region and block sections (never your data files)
         --dry-run          apply, add: print what would change, write nothing`;

// Set by --dry-run: every write of apply and add goes through these two and is skipped.
let dryRun = false;
function writeFile(path, text) {
  if (dryRun) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

// Line endings are not a difference: a checkout may turn either side into CRLF.
const lf = (s) => s.replace(/\r\n/g, "\n");

function fail(message) {
  console.error(`husk: ${message}`);
  process.exit(1);
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString().trim();
}

function gitQuiet(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
}

// Commit with whatever identity git resolves for this repo. Without one (no global user.name /
// user.email on purpose, none set locally yet) git refuses; then the commit carries a placeholder
// identity passed for this call only, nothing is written to any config.
const PLACEHOLDER_IDENTITY = ["-c", "user.name=husk", "-c", "user.email=husk@localhost"];
function commit(cwd, message) {
  let hasIdentity = true;
  try {
    gitQuiet(cwd, "config", "user.email");
    gitQuiet(cwd, "config", "user.name");
  } catch {
    hasIdentity = false;
  }
  git(cwd, ...(hasIdentity ? [] : PLACEHOLDER_IDENTITY), "commit", "-q", "-m", message);
  if (!hasIdentity) console.log(`note: no git identity in ${cwd}; committed as husk <husk@localhost>`);
}

function parseArgs(argv) {
  const args = { _: [], profile: undefined, commit: true, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--clone" || a === "--worktree" || a === "--branch" || a === "--profile") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) fail(`${a} needs a value`);
      args[a.slice(2)] = value;
    } else if (a === "--no-commit") args.commit = false;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--init-git") args.initGit = true;
    else if (a === "--force") args.force = true;
    else if (a === "--version") args._.unshift("version");
    else if (a.startsWith("--")) fail(`unknown option ${a}`);
    else args._.push(a);
  }
  return args;
}

const isGitRepo = (dir) => existsSync(join(dir, ".git"));

// A gitlink needs a commit to point at; an empty repository cannot be added to the envelope.
function requireCommit(repo) {
  try {
    gitQuiet(repo, "rev-parse", "--verify", "HEAD");
  } catch {
    fail(`${repo} has no commits yet; commit once, then wrap`);
  }
}
const isEnvelope = (dir) => existsSync(join(dir, MARKER));

// ---- templates --------------------------------------------------------------------------------

function templateDir(profile) {
  const dir = join(HERE, "templates", profile);
  if (!existsSync(dir)) fail(`no template profile ${profile} (${dir})`);
  return dir;
}

function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = join(prefix, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

// Which repo instruction file the envelope CLAUDE.md imports. A repo CLAUDE.md usually imports
// its own AGENTS.md, so importing both would load the same rules twice.
function repoImports(envelope) {
  const repo = join(envelope, REPO_DIR);
  for (const file of ["CLAUDE.md", "AGENTS.md"]) {
    if (existsSync(join(repo, file))) return `@${REPO_DIR}/${file}`;
  }
  return `<!-- ${REPO_DIR}/ has no CLAUDE.md or AGENTS.md; add @${REPO_DIR}/<file> here when it gets one -->`;
}

function render(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) => (key in vars ? vars[key] : match));
}

function templateVars(envelope, profile) {
  return {
    PROJECT: basename(envelope),
    DATE: new Date().toISOString().slice(0, 10),
    REPO_IMPORTS: repoImports(envelope),
    PROFILE: profile,
  };
}

// Files that hold the owner's data once written, and the block section the owner fills in: never forced.
const SEEDS = [join("archive", "INDEX.md"), join("docs", "README.md"), ".gitignore", ".gitattributes", "CLAUDE.md", join(".claude", "settings.json"), join("guard", "patterns.json"), join("work", "BACKLOG.md")];
const FILL_IN = ["project-facts"];

// Copies every file of `src` into the envelope; existing files are kept unless `force`.
// A block's seed that differs from the template is reported: the file may be the owner's own, and the block
// then does not work until the owner merges it by hand. Base seeds always differ and stay silent.
function copyTemplates(src, envelope, vars, { force, skip = [], block = false }) {
  const written = [];
  const skipped = [];
  for (const rel of listFiles(src)) {
    if (skip.includes(rel)) continue;
    const target = join(envelope, rel);
    const text = render(readFileSync(join(src, rel), "utf8"), vars);
    const seed = SEEDS.includes(rel);
    // A base seed that exists is the owner's whatever it holds: it is not even read.
    if (seed && !block && existsSync(target)) {
      skipped.push(rel);
      continue;
    }
    const same = existsSync(target) && lf(readFileSync(target, "utf8")) === lf(text);
    if (existsSync(target) && (!force || seed || same)) {
      const differs = (!seed || block) && !same;
      skipped.push(differs ? `${rel} (differs; ${seed ? "yours, never replaced" : "--force replaces it"})` : rel);
      continue;
    }
    writeFile(target, text);
    written.push(rel);
  }
  return { written, skipped };
}

// AGENTS.md is never rewritten as a whole once it exists: its husk-owned text sits in a
// <!-- husk:base --> region that is refreshed like a block section; everything outside is the user's.
function applyTemplates(envelope, { profile, force }) {
  const src = templateDir(profile);
  const vars = templateVars(envelope, profile);
  const hasAgents = existsSync(join(envelope, "AGENTS.md"));
  const result = copyTemplates(src, envelope, vars, { force, skip: hasAgents ? ["AGENTS.md"] : [] });
  if (!hasAgents) return result;
  const template = render(readFileSync(join(src, "AGENTS.md"), "utf8"), vars);
  const found = findSection(template, BASE);
  if (!found) return result;
  const section = upsertSection(envelope, BASE, template.slice(found.start, found.end), { force });
  return { ...result, base: section };
}

// ---- blocks -----------------------------------------------------------------------------------

const BLOCKS_DIR = join(HERE, "templates", "blocks");
const SECTION_FILE = "AGENTS.part.md";
const ANCHOR = "<!-- husk:blocks -->";
const BASE = "base";

function readMarker(envelope) {
  return JSON.parse(readFileSync(join(envelope, MARKER), "utf8"));
}

function writeMarker(envelope, marker) {
  writeFileSync(join(envelope, MARKER), `${JSON.stringify(marker, null, 2)}\n`);
}

function availableBlocks() {
  return existsSync(BLOCKS_DIR) ? readdirSync(BLOCKS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
}

// The name is matched exactly: a file system that ignores case would find `Project-Facts` and the name
// would then miss every list of this file.
function blockDir(name) {
  const dir = join(BLOCKS_DIR, name);
  if (!availableBlocks().includes(name)) fail(`no block ${name}; available: ${availableBlocks().join(", ") || "none"}`);
  return dir;
}

const openMarker = (name) => (name === BASE ? "<!-- husk:base -->" : `<!-- husk:block ${name} -->`);
const closeMarker = (name) => (name === BASE ? "<!-- /husk:base -->" : `<!-- /husk:block ${name} -->`);

function blockSectionText(name, vars) {
  const file = join(blockDir(name), SECTION_FILE);
  const body = existsSync(file) ? render(readFileSync(file, "utf8"), vars).trim() : "";
  return `${openMarker(name)}\n${body}\n${closeMarker(name)}`;
}

function findSection(text, name) {
  const start = text.indexOf(openMarker(name));
  if (start === -1) return null;
  const endMarker = closeMarker(name);
  const end = text.indexOf(endMarker, start);
  if (end === -1) fail(`AGENTS.md has ${openMarker(name)} without ${endMarker}`);
  return { start, end: end + endMarker.length };
}

// Puts a marked section into AGENTS.md: before the anchor if the file has one, else at the end.
// An existing section is left alone unless `force`; the caller learns whether it matches the template.
// The base region is never inserted when absent: an old file without markers is the user's text.
function upsertSection(envelope, name, section, { force }) {
  const path = join(envelope, "AGENTS.md");
  const text = existsSync(path) ? readFileSync(path, "utf8") : `# ${basename(envelope)} — husk\n`;
  const found = findSection(text, name);
  if (found) {
    const current = text.slice(found.start, found.end);
    if (lf(current) === lf(section)) return "same";
    if (!force) return "differs";
    writeFile(path, text.slice(0, found.start) + section + text.slice(found.end));
    return "updated";
  }
  if (name === BASE) return "unmarked";
  const anchor = text.indexOf(ANCHOR);
  const next =
    anchor === -1
      ? `${text.trimEnd()}\n\n${section}\n`
      : `${text.slice(0, anchor)}${section}\n\n${text.slice(anchor)}`;
  writeFile(path, next);
  return "added";
}

function removeSection(envelope, name) {
  const path = join(envelope, "AGENTS.md");
  if (!existsSync(path)) return false;
  const text = readFileSync(path, "utf8");
  const found = findSection(text, name);
  if (!found) return false;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const before = text.slice(0, found.start).replace(/(\r?\n)+$/, eol + eol);
  const after = text.slice(found.end).replace(/^(\r?\n)+/, "");
  writeFileSync(path, `${before}${after}`.replace(/(\r?\n)+$/, eol));
  return true;
}

function addBlock(envelope, name, vars, { force }) {
  const files = copyTemplates(blockDir(name), envelope, vars, { force, skip: [SECTION_FILE], block: true });
  const section = upsertSection(envelope, name, blockSectionText(name, vars), { force: force && !FILL_IN.includes(name) });
  return { ...files, section };
}

function reportSection(name, state) {
  const word = { added: "added  ", updated: "updated", same: "kept   ", differs: "differs", unmarked: "skipped" }[state];
  const note = {
    differs: FILL_IN.includes(name) ? " (yours to fill; never replaced)" : " (edited locally; --force replaces it)",
    unmarked: " (no <!-- husk:base --> markers in AGENTS.md; wrap the base text in them to let apply refresh it)",
  }[state] ?? "";
  console.log(`${word} AGENTS.md ${name === BASE ? "base region" : `section [${name}]`}${note}`);
}

function report(name, { written, skipped, section }) {
  for (const f of written) console.log(`wrote   ${f}`);
  for (const f of skipped) console.log(`kept    ${f}`);
  reportSection(name, section);
}

// ---- envelope init ----------------------------------------------------------------------------

function initEnvelope(envelope, args) {
  const repo = join(envelope, REPO_DIR);
  if (!isGitRepo(repo)) fail(`${repo} is not a git repository`);
  requireCommit(repo);
  args.profile ??= "base";

  const { written } = applyTemplates(envelope, args);
  writeMarker(envelope, { husk: 1, profile: args.profile, repo: REPO_DIR, blocks: [], templates: VERSION, created: new Date().toISOString().slice(0, 10) });

  if (!isGitRepo(envelope)) git(envelope, "init", "-q");

  // The code repo enters the envelope git as a gitlink (submodule entry), not as an ignored path:
  // an ignored repo/ would be invisible to the agent's ripgrep-based search. ignore=all keeps
  // the envelope status silent about changes inside repo/.
  let url;
  try {
    url = gitQuiet(repo, "remote", "get-url", "origin");
  } catch {
    url = `./${REPO_DIR}`;
  }
  git(envelope, "config", "-f", ".gitmodules", `submodule.${REPO_DIR}.path`, REPO_DIR);
  git(envelope, "config", "-f", ".gitmodules", `submodule.${REPO_DIR}.url`, url);
  git(envelope, "config", "-f", ".gitmodules", `submodule.${REPO_DIR}.ignore`, "all");
  git(envelope, "-c", "advice.addEmbeddedRepo=false", "add", "-A");

  // The envelope is complete and staged by now. A commit that git refuses (a signing key, a hook) is the
  // owner's to make, not a reason to fail or to undo the work.
  if (args.commit) {
    try {
      commit(envelope, `husk: init envelope (${args.profile})`);
    } catch (error) {
      console.log(`note: the initial commit was refused (${error.message.split("\n")[0]}); the envelope is built: look at git status there and commit it yourself`);
    }
  }

  console.log(`envelope ready: ${envelope}`);
  console.log(`  code:      ${REPO_DIR}/  (${url})`);
  console.log(`  templates: ${written.length} files from profile ${args.profile}`);
  console.log(`open with:   cd "${envelope}" && claude`);
}

// ---- commands ---------------------------------------------------------------------------------

function cmdWrap(args) {
  if (!args._[0]) fail(USAGE);
  const target = resolve(args._[0]);
  if (!existsSync(target) || !statSync(target).isDirectory()) fail(`${target} is not a directory`);
  if (isEnvelope(target)) fail(`${target} is already an envelope`);
  if (!isGitRepo(target)) {
    if (!args.initGit) fail(`${target} has no .git; add --init-git to create a repository there first, or use "new --clone"`);
    git(target, "init", "-q");
    git(target, "add", "-A");
    commit(target, "initial import");
    console.log(`initialized git in ${target} with one commit`);
  }
  requireCommit(target);
  // Windows and macOS file systems are case-insensitive by default; compare paths accordingly.
  const fold = (p) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
  const cwd = fold(resolve(process.cwd()));
  const t = fold(target);
  if (cwd === t || cwd.startsWith(`${t}\\`) || cwd.startsWith(`${t}/`)) {
    fail("run wrap from outside the repository folder; a shell inside it blocks the rename on Windows");
  }
  const tmp = `${target}.husk-tmp`;
  if (existsSync(tmp)) fail(`${tmp} exists; remove it first`);

  // Three renames on one volume: X -> X.tmp, mkdir X, X.tmp -> X/repo. The outer path keeps its
  // name, so editor workspaces and Claude Code's per-path project memory stay attached.
  try {
    renameSync(target, tmp);
  } catch (error) {
    fail(`cannot rename ${target}: ${error.code}. Close editors and terminals that have it open`);
  }
  try {
    mkdirSync(target);
    renameSync(tmp, join(target, REPO_DIR));
  } catch (error) {
    try {
      renameSync(tmp, target);
    } catch {}
    fail(`wrap failed and was rolled back: ${error.message}`);
  }
  initEnvelope(target, args);
}

function cmdNew(args) {
  if (!args._[0]) fail(`new needs the envelope folder as first argument:
  husk new <dir> --clone <url>`);
  const envelope = resolve(args._[0]);
  if (existsSync(envelope) && readdirSync(envelope).length > 0) fail(`${envelope} exists and is not empty`);
  if (!args.clone && !args.worktree) fail("new needs --clone <url> or --worktree <repo-path>");
  const source = args.worktree && resolve(args.worktree);
  if (source && !isGitRepo(source)) fail(`${source} is not a git repository`);
  templateDir(args.profile ?? "base");
  // What this call creates and so may remove again: the topmost folder that did not exist, or the contents
  // of an empty folder that did; for a worktree also its registration and a branch made here.
  // The folders above the envelope that this call makes, innermost first; a missing drive ends the walk.
  const madeParents = [];
  const envelopeExisted = existsSync(envelope);
  for (let dir = dirname(envelope); !existsSync(dir) && dirname(dir) !== dir; dir = dirname(dir)) madeParents.push(dir);
  mkdirSync(envelope, { recursive: true });
  const repo = join(envelope, REPO_DIR);
  const branch = args.branch ?? basename(envelope).replace(/[^A-Za-z0-9._\/-]+/g, "-");
  // Set before `worktree add` runs: git may make the branch and the worktree and still exit non-zero (a
  // failing post-checkout hook), so what is undone is found by looking, not by the exit code.
  let triedWorktree = false;
  let branchExisted = true;
  // Git spells the path its own way (slashes, the case of a drive letter, a link or a short name resolved),
  // hence the folding and the second spelling. A registration that was there before this call (the folder
  // of an old worktree deleted by hand, a drive not plugged in) is not this call's to remove.
  const fold = (p) => (process.platform === "win32" || process.platform === "darwin" ? resolve(p).toLowerCase() : resolve(p));
  const spellings = [repo, join(realpathSync.native(envelope), REPO_DIR)].map(fold);
  const registered = () => gitQuiet(source, "worktree", "list", "--porcelain").split("\n").some((l) => l.startsWith("worktree ") && spellings.includes(fold(l.slice(9))));
  let registeredBefore = false;
  try {
    if (args.clone) {
      git(envelope, "clone", "-q", args.clone, REPO_DIR);
    } else {
      branchExisted = git(source, "branch", "--list", branch) !== "";
      registeredBefore = registered();
      triedWorktree = true;
      git(source, ...(branchExisted ? ["worktree", "add", repo, branch] : ["worktree", "add", "-b", branch, repo]));
    }
    try {
      gitQuiet(repo, "rev-parse", "--verify", "HEAD");
    } catch {
      throw new Error("the repository has no commits yet");
    }
    initEnvelope(envelope, args);
  } catch (error) {
    // A branch is this call's only when it did not exist before.
    const left = [];
    if (triedWorktree && !registeredBefore) {
      try {
        if (registered()) gitQuiet(source, "worktree", "remove", "--force", repo);
      } catch {}
    }
    // The envelope folder was absent or empty before this call, so what is in it now is this call's. The
    // parents it made go only while empty: another project may have appeared beside it meanwhile.
    for (const entry of readdirSync(envelope)) rmSync(join(envelope, entry), { recursive: true, force: true });
    if (!envelopeExisted) {
      try {
        rmdirSync(envelope);
        for (const dir of madeParents) rmdirSync(dir);
      } catch {}
    }
    // Each is looked at on its own: a git that cannot tell (undefined) makes it "maybe", never silence.
    const still = (look) => {
      try {
        return look();
      } catch {
        return undefined;
      }
    };
    const leftIf = (there, what) => there !== false && left.push(`${there ? "" : "maybe "}${what}`);
    const branchThere = () => gitQuiet(source, "branch", "--list", branch) !== "";
    if (triedWorktree && !registeredBefore) leftIf(still(registered), `the worktree registration of ${repo} in ${source}`);
    if (triedWorktree && !branchExisted) {
      still(() => branchThere() && gitQuiet(source, "branch", "-D", branch));
      leftIf(still(branchThere), `branch ${branch} in ${source}`);
    }
    if (existsSync(envelope) && (!envelopeExisted || readdirSync(envelope).length)) left.push(envelope);
    fail(`new failed and left ${left.length ? `behind: ${left.join(", ")}` : "nothing behind"}: ${error.message.split("\n")[0]}`);
  }
}

function envelopeArg(arg) {
  const envelope = resolve(arg ?? process.cwd());
  if (!isEnvelope(envelope)) fail(`${envelope} is not an envelope (no ${MARKER})`);
  return envelope;
}

function cmdApply(args) {
  const envelope = envelopeArg(args._[0]);
  const marker = readMarker(envelope);
  args.profile ??= marker.profile ?? "base";
  if (dryRun) console.log("dry run: nothing is written; the lines below say what apply would do");
  const { written, skipped, base } = applyTemplates(envelope, args);
  for (const f of written) console.log(`wrote   ${f}`);
  for (const f of skipped) console.log(`kept    ${f}`);
  if (base) reportSection(BASE, base);
  const vars = templateVars(envelope, args.profile);
  for (const name of marker.blocks ?? []) report(name, addBlock(envelope, name, vars, args));
  reportVersion(envelope, marker, args.force);
}

// Only --force brings every husk-owned file to this version, so only it records the version.
function reportVersion(envelope, marker, force) {
  const had = marker.templates;
  if (had === VERSION) return console.log(`templates ${VERSION}`);
  if (!force) return console.log(`templates ${had ?? "not recorded"}, husk is ${VERSION}: apply --force brings the envelope to it`);
  console.log(`templates ${had ?? "not recorded"} → ${VERSION}${dryRun ? "" : " (husk.json)"}`);
  if (!dryRun) writeMarker(envelope, { ...marker, templates: VERSION });
}

function cmdAdd(args) {
  const name = args._[0] ?? fail("add needs a block name; see: husk blocks");
  const envelope = envelopeArg(args._[1]);
  const marker = readMarker(envelope);
  const vars = { ...templateVars(envelope, marker.profile ?? "base"), BLOCK: name };
  if (dryRun) console.log("dry run: nothing is written; the lines below say what add would do");
  report(name, addBlock(envelope, name, vars, args));
  const listed = (marker.blocks ?? []).includes(name);
  if (dryRun) return console.log(listed ? `kept    husk.json (lists ${name})` : `wrote   husk.json (adds ${name} to its blocks)`);
  if (listed) return;
  marker.blocks = [...(marker.blocks ?? []), name];
  writeMarker(envelope, marker);
}

// Removes the section and the block's files that still equal the template; edited files stay.
function cmdRemove(args) {
  const name = args._[0] ?? fail("remove needs a block name");
  const envelope = envelopeArg(args._[1]);
  const marker = readMarker(envelope);
  const vars = { ...templateVars(envelope, marker.profile ?? "base"), BLOCK: name };
  const src = blockDir(name);
  console.log(removeSection(envelope, name) ? `removed AGENTS.md section [${name}]` : `no AGENTS.md section [${name}]`);
  for (const rel of listFiles(src)) {
    if (rel === SECTION_FILE) continue;
    const target = join(envelope, rel);
    if (!existsSync(target)) continue;
    if (lf(readFileSync(target, "utf8")) === lf(render(readFileSync(join(src, rel), "utf8"), vars))) {
      rmSync(target);
      console.log(`removed ${rel}`);
      for (let dir = dirname(target); dir !== envelope && readdirSync(dir).length === 0; dir = dirname(dir)) rmSync(dir, { recursive: true });
    } else console.log(`kept    ${rel} (edited locally)`);
  }
  marker.blocks = (marker.blocks ?? []).filter((b) => b !== name);
  writeMarker(envelope, marker);
}

function cmdBlocks() {
  for (const name of availableBlocks()) {
    const section = join(BLOCKS_DIR, name, SECTION_FILE);
    const first = existsSync(section) ? readFileSync(section, "utf8").split("\n").find((l) => l.startsWith("## ")) ?? "" : "";
    console.log(`${name.padEnd(16)} ${first.replace(/^## /, "")}`);
  }
}

const args = parseArgs(process.argv.slice(2));
const command = args._.shift();
if (args.dryRun && command !== "apply" && command !== "add") fail("--dry-run works with apply and add only");
dryRun = Boolean(args.dryRun);
try {
  if (command === "wrap") cmdWrap(args);
  else if (command === "new") cmdNew(args);
  else if (command === "apply") cmdApply(args);
  else if (command === "add") cmdAdd(args);
  else if (command === "remove") cmdRemove(args);
  else if (command === "blocks") cmdBlocks();
  else if (command === "version") console.log(`husk ${VERSION}`);
  else {
    console.log(USAGE);
    process.exit(command ? 1 : 0);
  }
} catch (error) {
  fail(error.status !== undefined ? `git failed: ${error.message.split("\n")[0]}` : error.message);
}
