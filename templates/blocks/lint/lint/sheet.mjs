#!/usr/bin/env node
// Checks the format and the size limits of work sheets. Reads only; it never edits a sheet.
//
//   node lint/sheet.mjs [<sheet>...]    a sheet (.md), or an item folder (its SHEET.md); no argument = every
//                                       sheet under work/ of this envelope (not _TEMPLATE.md, not BACKLOG.md)
//
// Rules: header (Status, Opened, Next) · size, step-line, line (the limits) · placeholder (template text in a
// ticked step) · check (a ticked step has a result after `check:`) · gate (a ticked step with a gate recorded
// as FAILED) · artifact (a named file exists beside the sheet and is not empty; none still pending on a ticked
// step) · scenario (`→ S<N>` names a step of the sheet) · id (step, R, Q, X, U ids are unique) ·
// closed-rounds, running (rounds) · sha-later (in a done sheet) · pins (snapshot pins left on a done or
// archived item) · section (a note only).
//
// Output: `<path>:<line> <rule>: <message>` per problem, then one summary line per sheet.
// Exit 1 when any sheet has a problem; notes do not count.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_SHEET_BYTES = 32 * 1024;
const MAX_STEP_CHARS = 600;
const MAX_LINE_CHARS = 1500;
const STATUSES = ["active", "paused", "done"];
const SECTIONS = ["Goal", "Context", "Steps", "Findings", "Decisions", "Owner TODO", "Review", "Scenarios"];

const envelope = join(dirname(fileURLToPath(import.meta.url)), "..");
const slash = (p) => p.replace(/\\/g, "/");
const chars = (s) => Array.from(s).length;
const isPlaceholder = (s) => /<[^>]*>/.test(s);
// `pending`, alone or with a note after it, is a promise; `pending orders shown` and `pending-orders.png` are not.
const isPending = (s) => /^pending\s*(?:$|[(@]|[—–-]\s)/i.test(s.trim());

function discover() {
  const dir = join(envelope, "work");
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && entry.name.endsWith(".md") && entry.name !== "_TEMPLATE.md" && entry.name !== "BACKLOG.md") found.push(join(dir, entry.name));
    if (entry.isDirectory() && existsSync(join(dir, entry.name, "SHEET.md"))) found.push(join(dir, entry.name, "SHEET.md"));
  }
  return found;
}

let missing = 0;
function resolveArg(arg) {
  const file = existsSync(arg) && statSync(arg).isDirectory() ? join(arg, "SHEET.md") : arg;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    console.error(`no such sheet: ${file}`);
    missing++;
    return null;
  }
  return file;
}

// Chunk ids: `S1-S2` is the range S1..S2, `S3` one step; anything else is read as a list of ids.
function chunkSteps(text) {
  const range = /^S(\d+)-S(\d+)$/.exec(text.trim());
  if (range) {
    const ids = [];
    for (let n = Number(range[1]); n <= Number(range[2]); n++) ids.push(`S${n}`);
    return ids;
  }
  return text.match(/S\d+[A-Za-z]*/g) ?? [];
}

// Pins sit under the item id the orchestrator passed to snapshot.mjs: the heading's id or the item's folder name
// (the file's stem for a file sheet). One message per id that still has refs. Checked for a sheet under
// archive/, and for a done one under work/ (the lint run before the move to archive).
function pinProblems(abs, lines, done) {
  const full = resolve(abs);
  let dir = dirname(full);
  while (basename(dir) !== "archive" && !(done && basename(dir) === "work")) {
    const up = dirname(dir);
    if (up === dir) return [];
    dir = up;
  }
  const env = dirname(dir);
  const repo = join(env, "repo");
  if (!existsSync(repo)) return [];
  const heading = lines.find((l) => l.startsWith("# "));
  const headingId = heading && /^# (\S+)/.exec(heading)?.[1];
  const folderId = basename(full) === "SHEET.md" ? basename(dirname(full)) : basename(full).replace(/\.md$/, "");
  const ids = [...new Set([headingId, folderId])].filter((id) => id && !id.startsWith("<"));
  const found = [];
  for (const id of ids) {
    const prefix = `refs/husk/${basename(env).replace(/[^A-Za-z0-9._-]+/g, "_")}/${id}`;
    let refs;
    try {
      refs = execFileSync("git", ["-C", repo, "for-each-ref", "--format=%(refname)", prefix], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        .split("\n")
        .filter(Boolean);
    } catch {
      return [`could not read the snapshot pins in ${slash(repo)} (git failed)`];
    }
    if (refs.length) found.push(`${refs.length} snapshot pin(s) left under ${prefix}; run: node review/snapshot.mjs --drop ${id}`);
  }
  return found;
}

function check(abs, path) {
  const raw = readFileSync(abs, "utf8");
  const lines = raw.split("\n").map((l) => l.replace(/\r$/, ""));
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const problems = [];
  const add = (line, rule, message, note = false) => problems.push({ line, rule, message, note });

  const bytes = Buffer.byteLength(raw);
  if (bytes > MAX_SHEET_BYTES) add(1, "size", `${(bytes / 1024).toFixed(1)} KB, over the ${MAX_SHEET_BYTES / 1024} KB limit; move closed steps, closed rounds, evidence, replaced decisions beside the sheet`);

  // Pass 1: fences, sections, logical steps.
  let fence = false;
  let section = "";
  let firstSection = lines.length;
  const inFence = [];
  const sectionOf = [];
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) {
      inFence[i] = true;
      fence = !fence;
    } else inFence[i] = fence;
    if (!inFence[i] && /^## /.test(l)) {
      section = l.slice(3).trim();
      firstSection = Math.min(firstSection, i);
    }
    sectionOf[i] = section;
  });

  const steps = [];
  const stepStart = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i] || sectionOf[i] !== "Steps" || !/^- \[[ xX]\]/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !inFence[j] && lines[j].trim() !== "" && !/^(- |#{1,6} )/.test(lines[j])) j++;
    const text = lines.slice(i, j).map((l, k) => (k ? l.trim() : l)).join(" ");
    steps.push({ line: i + 1, text, ticked: /^- \[[xX]\]/.test(lines[i]), id: /^- \[.\]\s+(S\d+[A-Za-z]*)/.exec(lines[i])?.[1] });
    stepStart.add(i);
    i = j - 1;
  }

  // header
  const header = lines.slice(0, firstSection);
  const field = (name) => {
    const at = header.findIndex((l) => l.startsWith(`${name}:`));
    return at === -1 ? null : { line: at + 1, value: header[at].slice(name.length + 1).trim() };
  };
  const statusField = field("Status");
  const status = statusField && { line: statusField.line, value: statusField.value.split(/\s+/)[0], text: statusField.value };
  if (!statusField) add(1, "header", "no Status line");
  else if (!STATUSES.includes(status.value) || status.text.includes("|")) add(status.line, "header", `Status is \`${status.text}\`, not one of ${STATUSES.join(" | ")}`);
  for (const name of ["Opened", "Next"]) {
    const f = field(name);
    if (!f || f.value === "") add(f?.line ?? 1, "header", `no ${name} line`);
    else if (isPlaceholder(f.value)) add(f.line, "header", `${name} is still the template placeholder`);
  }

  // step-line
  for (const s of steps) {
    const n = chars(s.text);
    if (n > MAX_STEP_CHARS) add(s.line, "step-line", `step is ${n} characters, over ${MAX_STEP_CHARS}; the rest goes to steps/${s.id ?? "S<N>"}.md`);
  }

  // placeholder
  for (const s of steps) {
    const m = s.ticked && /\b(check|sha|artifact):\s*<[^>]*>/.exec(s.text);
    if (m) add(s.line, "placeholder", `ticked step still has template text after \`${m[1]}:\``);
    else if (s.ticked && s.text.includes("@ <sha>")) add(s.line, "placeholder", "ticked step still has the literal `@ <sha>`");
  }

  // check, gate: a ticked step has its check recorded, and no gate of it is recorded as failed
  for (const s of steps) {
    if (!s.ticked) continue;
    // `check: …` or `check (command in steps/S1.md): …`
    // The last one: a step's own text may hold the words `check:` too.
    const result = [...s.text.matchAll(/\bcheck(?:\s*\([^)]*\))?:([^·]*)/g)].pop()?.[1].trim();
    if (!result || isPending(result)) add(s.line, "check", "ticked step has no `check:` result");
    if (/\bgate:[^·]*→\s*FAILED\b/i.test(s.text)) add(s.line, "gate", "ticked step has a gate recorded as FAILED");
  }

  // artifact: a file a step names beside the sheet exists and is not empty. A step still open may name the
  // file it plans to make: it is checked once it is ticked or the artifact carries its `@ <sha>`.
  for (const s of steps) {
    // A name in backticks is taken whole, whatever it holds; outside backticks the list ends at `·`, `@`, `(`, `;`.
    for (const m of s.text.matchAll(/\bartifact:\s*((?:`[^`]*`|[^·@(;`])*)(@)?/g)) {
      const parts = m[1].match(/(?:`[^`]*`|[^,`])+/g) ?? [];
      if (s.ticked && parts.some(isPending)) add(s.line, "artifact", "ticked step has an artifact still pending");
      if (!s.ticked && !m[2]) continue;
      for (const part of parts) {
        // In backticks any name counts; a bare one ends at the first space and needs an extension to be read as a file.
        const name = /^`([^`]+)`/.exec(part.trim())?.[1] ?? /^[\w./\\-]+\.[A-Za-z]\w*/.exec(part.trim())?.[0];
        if (!name) continue;
        const file = join(dirname(abs), name);
        if (name.split(/[\\/]/).includes("..")) add(s.line, "artifact", `${name} is outside the item's folder`);
        else if (!existsSync(file) || !statSync(file).isFile()) add(s.line, "artifact", `${name} is named as an artifact and is not beside the sheet`);
        else if (statSync(file).size === 0) add(s.line, "artifact", `${name} is named as an artifact and is empty`);
      }
    }
  }

  // line, x placeholder, ids, rounds, sha-later, section
  const defined = new Map();
  const ticked = new Set(steps.filter((s) => s.ticked && s.id).map((s) => s.id));
  const known = new Set();
  for (const s of steps) {
    if (s.id && known.has(s.id)) add(s.line, "id", `step ${s.id} is defined again`);
    if (s.id) known.add(s.id);
  }
  lines.forEach((l, i) => {
    const line = i + 1;
    if (!stepStart.has(i) && chars(l) > MAX_LINE_CHARS) add(line, "line", `line is ${chars(l)} characters, over ${MAX_LINE_CHARS}`);
    if (inFence[i]) return;

    if (/^\s*- X-\d+\b/.test(l) && /\|\s*Owner TODO\s*\|/.test(l)) add(line, "placeholder", "X line still carries the template's alternatives");

    // A scenario sent to a step names a step of this sheet.
    // Sorting appends `→ S<N>` or `→ rejected: …` / `→ deferred: …`. Read as sent: the last arrow, outside
    // brackets, that leads to step ids and then to nothing or to punctuation (`→ S3 bucket`, `→ S3-ready` are
    // text), unless some arrow of the line rejects or defers.
    const arrows = /^\s*-? ?U-\d+ ·/.test(l) ? l.replace(/\([^)]*\)|\[[^\]]*\]/g, "").split("→").slice(1).map((a) => a.trim()) : [];
    const sent = !arrows.some((a) => /^(rejected|deferred):/.test(a)) && arrows.map((a) => /^(S\d+[A-Za-z]*(?:\s*(?:,\s*|-)S\d+[A-Za-z]*)*)\s*(?:$|[^\w\s-])/.exec(a)).filter(Boolean).pop();
    if (sent) for (const id of sent[1].split(/\s*,\s*/).flatMap(chunkSteps)) if (!known.has(id)) add(line, "scenario", `scenario is sent to ${id}, which is not a step of this sheet`);

    // A decision that copies the answer of a `Q-NN` starts with its id too: that is a reference.
    const def = /^\s*- (R-\d+) (?:high|med|low) ·/.exec(l) ?? /^\s*-? ?([QXU]-\d+) ·/.exec(l);
    if (def && !(def[1].startsWith("Q") && sectionOf[i] === "Decisions")) {
      if (defined.has(def[1])) add(line, "id", `${def[1]} is defined again (first at line ${defined.get(def[1])})`);
      else defined.set(def[1], line);
    }

    const round = /^\s*- round \d+ · (.*)$/.exec(l);
    if (round) {
      const fields = round[1].split(" · ").map((f) => f.trim());
      if (fields.some((f) => f === "running")) add(line, "running", "round is still running");
      const ids = chunkSteps(fields[0]);
      if (ids.length && ids.every((id) => known.has(id) && ticked.has(id))) add(line, "closed-rounds", `every step of ${fields[0]} is ticked; move the round to review-closed.md`);
    }

    if (status?.value === "done" && /\bsha: later\b/.test(l)) add(line, "sha-later", "`sha: later` in a done sheet");

    const heading = /^## (.*)$/.exec(l);
    if (heading && !SECTIONS.includes(heading[1].trim())) add(line, "section", `note: section \`${heading[1].trim()}\` is not in the template`, true);
  });

  for (const pin of pinProblems(abs, lines, status?.value === "done")) add(1, "pins", pin);

  problems.sort((a, b) => a.line - b.line);
  for (const p of problems) console.log(`${path}:${p.line} ${p.rule}: ${p.message}`);
  const real = problems.filter((p) => !p.note);
  const notes = problems.length - real.length;
  const byRule = {};
  for (const p of real) byRule[p.rule] = (byRule[p.rule] ?? 0) + 1;
  const detail = Object.entries(byRule).map(([r, n]) => `${r} ${n}`).join(", ");
  const size = `${(bytes / 1024).toFixed(1)} KB, ${lines.length} lines`;
  console.log(
    real.length
      ? `${path}: ${real.length} problem(s) (${detail})${notes ? `, ${notes} note(s)` : ""} · ${size}`
      : `${path}: ok${notes ? `, ${notes} note(s)` : ""} · ${size}`,
  );
  return real.length;
}

const args = process.argv.slice(2);
const targets = (args.length ? args.map(resolveArg).filter(Boolean) : discover()).map((abs) => ({ abs, path: slash(abs) }));
if (!targets.length && !missing) console.log("no sheets found");
let failing = 0;
for (const t of targets) if (check(t.abs, t.path)) failing++;
process.exit(missing ? 2 : failing ? 1 : 0);
