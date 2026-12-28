/**
 * HU-6214: the hooks of an unsealed project live, untracked, in the main checkout's .karajan/hooks, and
 * core.hooksPath is that relative path, so a fresh lane had none and an unreviewed commit went in. kj copies
 * them into the lane next to a .gitignore that ignores the whole folder (itself too): git status stays clean,
 * the card carries nothing of it, and a merge that brings the committed hooks overwrites the ignored copies.
 * That .gitignore records the sha256 of each copy: a file there without those bytes is the lane's, never kj's.
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { recordPendingSeal } from "../harden/pending-seal.js";
import { resolveSentinelRoot } from "../harden/sentinel-hooks.js";
import { isLane } from "../utils/is-lane.js";
import { mainCheckout } from "../utils/main-checkout.js";
import { isExecutableFile } from "../utils/provisioned-wrappers.js";

const HOOKS = path.join(".karajan", "hooks");
const IGNORE = path.join(HOOKS, ".gitignore");
const GATE_HOOKS = ["pre-commit", "commit-msg", "pre-push"];
const COMMIT_HOOKS = ["pre-commit", "commit-msg"]; // the ones that run at a commit
const RECORD = /^# ([0-9a-f]{64}) (.+)$/; // one line per copy, after the marker and `*`
export const HOOKS_MARKER = "# kj: hooks copied from the main checkout (HU-6214); kj harden or a merge replaces them";
export const HOOKS_FIX = "kj worktree hooks";

const git = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });

/** Whether core.hooksPath is kj's relative .karajan/hooks, the one a lane does not get from git. */
function kjHooksPath(dir) {
  const r = git(dir, ["config", "--get", "core.hooksPath"]);
  return r.status === 0 && path.normalize(r.stdout.trim()).replace(/[\\/]+$/, "") === HOOKS;
}

/** The hook files in a hooks folder, its .gitignore left out. */
function hookFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name !== ".gitignore").map((d) => d.name);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

const tracked = (lanePath, rel) => git(lanePath, ["ls-files", "--error-unmatch", "--", rel]).status === 0;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** The sha256 of a regular file's bytes; null when the path holds none (missing, a folder, a link). */
const digestOf = (file) => (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? sha256(fs.readFileSync(file)) : null);

/** The first of .karajan, its hooks folder and that folder's .gitignore in the lane that is not a real folder or a regular file (a link, say); null when each is that or absent. */
function notRealPath(lanePath) {
  const kinds = [[".karajan", "isDirectory"], [HOOKS, "isDirectory"], [IGNORE, "isFile"]];
  return kinds.find(([rel, is]) => fs.lstatSync(path.join(lanePath, rel), { throwIfNoEntry: false })?.[is]() === false)?.[0] ?? null;
}

/** What kj's marked .gitignore in the lane records, name → sha256 of the copy; null when that .gitignore is not kj's (a link there never is). */
function copyRecords(lanePath) {
  if (notRealPath(lanePath)) return null;
  let lines;
  try { lines = fs.readFileSync(path.join(lanePath, IGNORE), "utf8").split("\n"); } catch { return null; }
  if (lines[0] !== HOOKS_MARKER) return null;
  return new Map(lines.slice(2).map((l) => RECORD.exec(l)).filter(Boolean).map(([, sha, name]) => [name, sha]));
}

/** A managed copy: an untracked hook of the lane that still holds the bytes kj recorded when it copied it. */
const managed = (lanePath, name, records) => records.has(name)
  && digestOf(path.join(lanePath, HOOKS, name)) === records.get(name) && !tracked(lanePath, path.join(HOOKS, name));

/** kj's own file in the lane's hooks folder, its marked .gitignore or a managed copy; one added or edited there is the lane's work. */
export function isLaneHooksCopy(lanePath, rel) {
  const records = path.dirname(path.normalize(rel)) === HOOKS ? copyRecords(lanePath) : null;
  return Boolean(records) && (path.basename(rel) === ".gitignore" || managed(lanePath, path.basename(rel), records));
}

/**
 * Copies the main checkout's hooks into the lane (same bytes, same mode); never over a hook git tracks there.
 * @returns {{ given: string[], missing: boolean }} missing: kj's hooksPath is set and the lane lacks its gate hooks
 */
export function giveLaneHooks({ mainDir, lanePath }) {
  if (!kjHooksPath(mainDir)) return { given: [], missing: false };
  const from = path.join(mainDir, HOOKS);
  const given = hookFiles(from).filter((n) => !tracked(lanePath, path.join(HOOKS, n)));
  if (given.length > 0) copyHooks(from, lanePath, given);
  return { given, missing: lacksHooks(from, path.join(lanePath, HOOKS)) };
}

/** Writes the whole file or none of it: a new sibling (wx, so it follows no link) renamed over it, never left behind. */
function writeAtomic(file, bytes, mode) {
  const tmp = path.join(path.dirname(file), `.kj-tmp-${randomBytes(8).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: "wx" });
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

/** The hooks into the lane behind kj's .gitignore, which records each copy; only a managed copy or one equal to main's is replaced. */
function copyHooks(from, lanePath, given) {
  const broken = given.find((name) => /[\r\n\u2028\u2029]/.test(name)); // its record line could not be read back, or would forge another
  if (broken) throw new Error(`${JSON.stringify(path.join(HOOKS, broken))} in the main checkout has a line break in its name: kj copies no hook; rename it, then run ${HOOKS_FIX}`);
  const link = notRealPath(lanePath); // before anything in the lane is read or written
  if (link) throw new Error(`${link} in the lane is not a real folder or file: kj follows no link there; move it away, then run ${HOOKS_FIX}`);
  const to = path.join(lanePath, HOOKS);
  const records = copyRecords(lanePath);
  if (!records && fs.existsSync(path.join(lanePath, IGNORE))) throw new Error(`${IGNORE} in the lane is not kj's: kj leaves it as it is`);
  const copies = given.map((name) => ({ name, bytes: fs.readFileSync(path.join(from, name)), mode: fs.statSync(path.join(from, name)).mode & 0o777 }))
    .map((c) => ({ ...c, sha: sha256(c.bytes) })); // every source read, its mode too, before anything is written
  const notKjs = (c) => fs.lstatSync(path.join(to, c.name), { throwIfNoEntry: false }) && ![records?.get(c.name), c.sha].includes(digestOf(path.join(to, c.name)));
  const foreign = copies.find(notKjs); // checked for all before anything is written
  if (foreign) throw new Error(`${path.join(HOOKS, foreign.name)} in the lane is not kj's copy: kj leaves it as it is; move it away, then run ${HOOKS_FIX}`);
  fs.mkdirSync(to, { recursive: true });
  if (!records) writeAtomic(path.join(lanePath, IGNORE), `${HOOKS_MARKER}\n*\n`); // first, so no copy is ever seen untracked
  for (const c of copies) writeAtomic(path.join(to, c.name), c.bytes, c.mode); // cut here, each hook holds its old record's bytes or main's
  // a managed copy main no longer has goes, named by the folder and never by a record line, while its record still stands
  for (const name of records ? hookFiles(to) : []) if (!given.includes(name) && managed(lanePath, name, records)) fs.rmSync(path.join(to, name));
  writeAtomic(path.join(lanePath, IGNORE), [HOOKS_MARKER, "*", ...copies.map((c) => `# ${c.sha} ${c.name}`), ""].join("\n")); // last: so a cut refresh finishes when run again
}

/** Whether a hooks folder runs that hook: a regular file the current user may execute, asked as git does (access X_OK, which Windows does not read). */
function runs(dir, name) {
  return isExecutableFile(path.join(dir, name));
}

/** A lane lacks its hooks when it cannot run a gate hook the main checkout runs; when main runs none, when it runs no commit hook (pre-push alone runs nothing at a commit). */
function lacksHooks(mainHooks, laneHooks) {
  const expected = GATE_HOOKS.filter((h) => runs(mainHooks, h));
  return expected.length > 0 ? expected.some((h) => !runs(laneHooks, h)) : !COMMIT_HOOKS.some((h) => runs(laneHooks, h));
}

/** The one line naming a lane without hooks and the command that fixes it. */
export const noHooksLine = (laneTop) => `lane ${path.basename(laneTop)} has no git hooks in ${HOOKS}: its commits skip the gates; run ${HOOKS_FIX} in it`;

/** @returns {string|null} the line naming the lane dir belongs to, when it lacks its hooks; null otherwise */
export function laneWithoutHooks(dir) {
  if (!isLane(dir)) return null;
  const top = resolveSentinelRoot(dir);
  if (!kjHooksPath(top) || !lacksHooks(path.join(mainCheckout(top), HOOKS), path.join(top, HOOKS))) return null;
  return noHooksLine(top);
}

/** Throws before a command's work in a lane without hooks. */
export function assertLaneHooks(dir) {
  const line = laneWithoutHooks(dir);
  if (line) throw new Error(line);
}

/** kj harden in a lane: removes kj's marked .gitignore there, never another one, so git sees the real hooks. */
export function dropKjHooksIgnore(projectDir) {
  if (copyRecords(projectDir)) fs.rmSync(path.join(projectDir, IGNORE));
}

/**
 * kj harden in a lane: only kj's marked .gitignore goes; every file stays, as harden keeps what it does not write.
 * @returns {string[]} the managed copies there were, which harden records as pending seal: none of them is the card's
 */
export function dropLaneHooksCopies(projectDir) {
  const records = copyRecords(projectDir); // null: another .gitignore, or none, so nothing there is kj's
  const copies = records ? hookFiles(path.join(projectDir, HOOKS)).filter((name) => managed(projectDir, name, records)) : [];
  if (copies.length > 0) recordPendingSeal(projectDir, copies.map((name) => `.karajan/hooks/${name}`)); // before the record goes
  dropKjHooksIgnore(projectDir); // after the copies are named: only its records say which are kj's
  return copies;
}
