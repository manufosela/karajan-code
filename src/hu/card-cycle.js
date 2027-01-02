// HU-5923 (ADR 0090): the card cycle runs itself. A kj step run with --cycle writes its hop as an event of the card and
// launches the step its outcome names (card-cycle-steps.js and card-cycle-rulings.js route it); the host launches only the first one.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stagedPaths, treeChanges, treeStamp } from "../usage/tree-lines.js";
import { isContract } from "../environment/contract-commit.js";
import { indexState, stagesModeChange, tracksMode } from "../git/index-state.js";
import { withoutKjWrites } from "../harden/pending-seal.js";
import { readContract } from "../test/contract.js";
import { TEST_FILE } from "../review/diff-facts.js";
import { parseLoose, walk } from "../steward/phantom-coverage.js";
import { appendCardEvent, formatCardEvent, readCardEvents } from "./card-events.js";
import { SUBMODULE_DIFF_ARG, SUBMODULE_TREE_ARG } from "../utils/git-diff-format.js";
import { lstatOf } from "../utils/plain-dir.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));

/** Per step: the command the cycle launches for the card; never a task file nor a Solomon position. */
export const CYCLE_COMMANDS = Object.freeze({
  test: (id) => `kj test --card ${id} --cycle`,
  test_retry: (id) => `kj test --card ${id} --retry --cycle`,
  code: (id) => `kj code --card ${id} --brief --cycle`,
  code_retry: (id) => `kj code --card ${id} --brief --retry --cycle`,
  review: () => "kj review --staged --cycle",
  solomon: () => "kj solomon --cycle",
  commit: (id) => `kj commit --card ${id} --cycle`,
  pr: (id) => `kj pr --card ${id} --cycle`,
});

/** The step's arguments for the card: kj test, kj code, kj commit and kj pr count it from `base` when there is one; kj review and kj solomon take none. */
export function stepArgs(step, cardId, base) {
  const args = CYCLE_COMMANDS[step](cardId).split(" ");
  return base && ["test", "code", "commit", "pr"].includes(args[1]) ? [...args, "--base", base] : args;
}

/** Runs a kj step as its own process on this terminal, `env` over this process's (HU-5937: kj pr's pin to origin's repo), which the steps it launches keep. */
export function launchStep({ args, cwd, env = {} }) {
  const run = spawnSync(process.execPath, [KJ_BIN, ...args.slice(1)], { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  return run.error ? { ok: false, error: run.error.message } : { ok: true, exitCode: run.status, signal: run.signal };
}

/** How a launched kj step ended (it never started, a signal, its exit code, 0 too), or null when the launcher tells none of them. */
function endOf({ ok, error, exitCode, signal } = {}) {
  if (ok === false) return `could not start: ${error}`;
  if (signal) return `was killed by ${signal} before it wrote its event`;
  return Number.isInteger(exitCode) ? `ended with exit code ${exitCode} before it wrote its event` : null;
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

/** HU-6233: a directory (a submodule, a nested repository) by its treeStamp, recursively; one git cannot read says its type only. */
function directoryEntry(dir, type) {
  try { return `directory ${sha(treeStamp(dir))}`; } catch { return `type ${type}`; }
}

/** A path's entry: a symbolic link by its target, a regular file by its executable bit and the hash of its bytes, a directory by its treeStamp, any other (a pipe: opening it could block) by its type; null when gone or unreadable. */
export function entryOf(file) {
  try {
    const stat = fs.lstatSync(file);
    const type = (stat.mode & fs.constants.S_IFMT).toString(8);
    if (stat.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    if (stat.isDirectory()) return directoryEntry(file, type);
    if (!stat.isFile()) return `type ${type}`;
    return `${stat.mode & 0o100 ? "executable" : "file"} ${sha(fs.readFileSync(file))}`;
  } catch { return null; }
}

/** Each path that differs from HEAD (untracked ones too, kj's own state aside; a submodule with edits inside too, whatever the repo ignores; HU-6430: one of kj's contract by its executable bit alone, even where git does not track it), with its entry. */
export const treeSnapshot = (projectDir) => new Map(treeChanges(projectDir, "HEAD", { submodules: SUBMODULE_TREE_ARG, bitCounts: isContract }).map((c) => [c.path, entryOf(join(projectDir, c.path))]));

/** Whether both entries are a regular file's and its executable bit is another one. */
const modeDiffers = (was, is) => [was, is].map((entry) => entry?.split(" ")[0]).toSorted().join(" ") === "executable file";

/** The paths whose bytes, mode or type differ between a snapshot and the tree now, but the ones that hold what kj recorded as its own write, bytes and executable bit (HU-6430). */
export function changedSince(projectDir, before) {
  const after = treeSnapshot(projectDir);
  const changed = [...new Set(before.keys()).union(new Set(after.keys()))].filter((p) => before.get(p) !== after.get(p)).toSorted();
  return withoutKjWrites(projectDir, changed, bitsChangedSince(projectDir, before, changed).map(([path]) => path));
}

/** An executable bit as git add --chmod takes it. */
const chmodOf = (executable) => (executable ? "+x" : "-x");

/**
 * HU-6430: of those paths, the files of kj's contract whose executable bit is not the one they had in the snapshot, or at HEAD when it does not list them, each with the one it has now: [path, "+x" or "-x"].
 * Where git does not track that bit (core.fileMode false) git add leaves it out, so stageByName has to be told. A new file had none: its bit is git's to say.
 */
export function bitsChangedSince(projectDir, before, paths) {
  const had = (path) => (before.has(path) ? before.get(path) : headOf(projectDir) && headEntryKind(projectDir, path));
  const now = paths.filter((path) => isContract(path)).map((path) => [path, entryOf(join(projectDir, path))]);
  return now.filter(([path, entry]) => modeDiffers(had(path), entry)).map(([path, entry]) => [path, chmodOf(entry.startsWith("executable "))]);
}

const git = (projectDir, ...args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
export const headOf = (projectDir) => { try { return git(projectDir, "rev-parse", "--verify", "-q", "HEAD").trim(); } catch { return null; } };

/** HU-6233: the tree and HEAD as a run finds them, or null when git cannot read them (outside a repository): kj cannot compare then. */
export function treeMark(projectDir) {
  try { return { head: headOf(projectDir), files: treeSnapshot(projectDir) }; } catch { return null; }
}

/** HU-6233: true only when both marks could be read and a run changed no path, left no other bytes or mode and moved no HEAD. */
export function leftUnchanged(projectDir, before) {
  if (!before) return false;
  try { return before.head === headOf(projectDir) && !changedSince(projectDir, before.files).length; } catch { return false; }
}
/** The staged diff, the one a verdict is tied to. */
export const stagedDiff = (projectDir) => git(projectDir, "diff", SUBMODULE_DIFF_ARG, "--cached");
const lastRuling = (hops) => hops.findLast((h) => h.command === CYCLE_COMMANDS.solomon())?.outcome ?? null;

/** The state a hop leaves: the tree, the index, the commit HEAD is at (a commit empties the first two, but is progress), Solomon's last ruling in the chain and the hop's own dispute (HU-5937) or thread it cannot fix (HU-6393), new input for the next step even over the same tree. */
// HU-6259: a split hop's paths that wait are part of its state: the review of its first part leaves the same index and is no repeat, a split that leaves the same first part again is.
const fingerprintOf = (projectDir, hops, dispute = null, waiting = null) => sha(JSON.stringify([[...treeSnapshot(projectDir)].toSorted(), stagedDiff(projectDir), headOf(projectDir), lastRuling(hops), dispute, ...(waiting ? [waiting] : [])]));

/**
 * A hop exempt from the same-state check: on the way to the commit or out of it (a commit is progress), or a hand-over of review threads, which kj pr stops once a thread went round twice.
 * HU-6351: a side's answer about one on its way to kj pr too, even in the same words: it is a round there, the last one goes to Solomon, and a thread he sends back twice stops.
 */
const progresses = (cardId, hop, next, extra) => next === "commit" || hop.command === CYCLE_COMMANDS.commit(cardId) || Boolean(extra.threads)
  || (next === "pr" && Boolean(extra.dispute ?? extra.alreadyFixed ?? extra.refusedFixed));

const gitLiteral = (projectDir, ...args) => git(projectDir, "--literal-pathspecs", ...args);

/** A path gone from disk and from the index that HEAD's history has: its deletion is staged or committed, nothing is left to add. */
function deletionDone(projectDir, missing) {
  const indexed = new Set(gitLiteral(projectDir, "ls-files", "-z", "--", ...missing).split("\0").filter(Boolean));
  return new Set(missing.filter((p) => !indexed.has(p) && gitLiteral(projectDir, "rev-list", "-1", "HEAD", "--", p).trim()));
}

/**
 * Stages the paths by name, literally (no glob), never all at once. A deletion already staged or committed has nothing left to add; any other missing path still fails.
 * HU-6430: a regular file in `bits` (path to "+x" or "-x") goes in with that executable bit, even where git does not track it on disk (core.fileMode false).
 */
export function stageByName(projectDir, paths, { force = false, bits = new Map() } = {}) {
  const missing = paths.filter((p) => !fs.existsSync(join(projectDir, p)));
  const done = missing.length ? deletionDone(projectDir, missing) : new Set();
  const todo = Map.groupBy(paths.filter((p) => !done.has(p)), (p) => (lstatOf(join(projectDir, p))?.isFile() ? bits.get(p) : undefined));
  for (const [bit, files] of todo) gitLiteral(projectDir, ...["add", force && "-f", bit && `--chmod=${bit}`, "--", ...files].filter(Boolean));
}

/** HU-6259: what HEAD records at this very path: "tree" (a folder, mode 040000), "gitlink" (a submodule's commit, mode 160000), "link", "executable" or "file" as entryOf names them (HU-6430), or null (nothing). */
function headEntryKind(projectDir, path) {
  const [entry = ""] = gitLiteral(projectDir, "ls-tree", "-z", "HEAD", "--", path).split("\0").filter(Boolean);
  const [meta, ...listed] = entry.split("\t");
  if (listed.join("\t") !== path) return null;
  return { "040000": "tree", "160000": "gitlink", "120000": "link", "100755": "executable" }[meta.split(" ")[0]] ?? "file";
}

/** HU-6259: git takes the folder for a repository of its own, at its top level, with a commit checked out; never one above it (the ceiling) nor one the environment names (a git hook exports GIT_DIR). Any failure is a no. */
function isGitlinkDir(abs) {
  try {
    const real = fs.realpathSync(abs);
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(real) };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[name];
    const out = execFileSync("git", ["-C", real, "rev-parse", "--show-toplevel", "--verify", "HEAD"], { stdio: "pipe", encoding: "utf8", env }).trim().split("\n");
    return out.length === 2 && fs.realpathSync(out[0]) === real && /^[0-9a-f]{40,64}$/.test(out[1]);
  } catch { return false; }
}

/**
 * HU-6259: a path that is a folder on disk, read by the path itself (lstat: a link to one is a file for git), blocks: git would stage what it holds, with -f its ignored files too.
 * Only a submodule is exempt, one HEAD records at that path as a gitlink and the disk holds as a repository with a commit checked out; a new one stops for the person to stage by name.
 */
function blockedFolder(projectDir, path) {
  const abs = join(projectDir, path);
  if (!lstatOf(abs)?.isDirectory()) return false;
  return !(headEntryKind(projectDir, path) === "gitlink" && isGitlinkDir(abs));
}

/** HU-6430: the executable bits the card's last split took out of the index (unstageByName), but those of the paths staged again since: the index holds theirs. */
function bitsTakenOut(projectDir, cardId) {
  const { waitingBits = [] } = readCardEvents(projectDir, cardId).findLast((e) => e.waiting) ?? {};
  const staged = new Set(waitingBits.length ? stagedPaths(projectDir) : []);
  return waitingBits.filter(([path]) => !staged.has(path));
}

/**
 * HU-6259: stages the paths by name with the parts of the card's split that wait; those alone go in with -f, as the person staged them even when git ignores them. A path git cannot stage stops the chain, named, and so does a folder that blocks (blockedFolder: any folder on disk but a submodule HEAD records): nothing of it is staged.
 * HU-6430: `changedBits` are the executable bits the run changed (bitsChangedSince): they go in, over the ones the split took out.
 */
export function stageWithWaiting(projectDir, cardId, paths, changedBits = []) {
  const waiting = waitingPaths(projectDir, cardId);
  const bits = new Map([...bitsTakenOut(projectDir, cardId), ...changedBits]);
  stageByName(projectDir, [...new Set(paths)].filter((p) => !waiting.includes(p)), { bits });
  try {
    const folders = waiting.filter((p) => blockedFolder(projectDir, p));
    if (folders.length) throw new Error(`now a folder on disk, kj stages nothing inside it: ${folders.join(", ")}; stage by name what the next part takes, then run kj review --staged --cycle`);
    stageByName(projectDir, waiting, { force: true, bits });
  } catch (err) {
    throw new Error(`kj could not stage the parts of the split that wait (${waiting.join(", ")}): ${String(err.stderr ?? err.message).trim()}`, { cause: err });
  }
}

/** HU-6430: the executable bit the index stages for a file when it is not HEAD's, "+x" or "-x"; null when it stages none (a deletion, a link). */
function stagedBit(projectDir, path) {
  const held = stagesModeChange(projectDir, path) ? indexState(projectDir, path) : null;
  return held && chmodOf(held.executable);
}

/**
 * HU-6259: takes the paths out of the index by name, literally; the working copy keeps every byte (never a discard).
 * HU-6430: returns the executable bits git add would not bring back, [path, "+x" or "-x"]: where git does not track them on disk (core.fileMode false) only the index held them.
 */
export function unstageByName(projectDir, paths) {
  if (!paths.length) return [];
  const bits = tracksMode(projectDir) ? [] : paths.map((p) => [p, stagedBit(projectDir, p)]).filter(([, bit]) => bit);
  gitLiteral(projectDir, "restore", "--staged", "--", ...paths);
  return bits;
}

/**
 * HU-6259: the paths the card's last split left out of the index that still differ from HEAD: the parts still to commit. git is asked for them by name, ignored or not: they are the person's choice.
 * The split recorded a file (or a submodule): once HEAD records a folder at that very path (a tree), the person committed its replacement and it is settled for good, left out before the disk or git is asked, whatever the disk holds there later (that folder, a file or nothing).
 * Of the rest, one waits while git tells a difference at it or under it, or while it is a folder that blocks (blockedFolder: an empty one too), which git is not asked about (a broken submodule fails its diff)
 * and stageWithWaiting stops on, named: a new submodule waits so until the person stages it by name and it is committed.
 * A submodule waits while another commit is checked out in it, whatever the repo's ignore settings say (ignore = all too), never for dirt inside it (SUBMODULE_DIFF_ARG).
 * HU-6364: `recorded` is another record of the card's paths to ask about by the same rules, a rejected diff's.
 */
export function waitingPaths(projectDir, cardId, recorded = readCardEvents(projectDir, cardId).findLast((e) => e.waiting)?.waiting ?? []) {
  const waiting = recorded.filter((p) => headEntryKind(projectDir, p) !== "tree");
  const asked = waiting.filter((p) => !blockedFolder(projectDir, p));
  const named = (...args) => (asked.length ? gitLiteral(projectDir, ...args, "--", ...asked).split("\0").filter(Boolean) : []);
  const differ = [...named("diff", "--name-only", "--no-renames", SUBMODULE_DIFF_ARG, "-z", "HEAD"), ...named("ls-files", "--others", "-z")];
  return waiting.filter((p) => !asked.includes(p) || differ.some((d) => d === p || d.startsWith(`${p}/`)));
}

/** The tester's files of the card, as kj recorded them (none without a contract). */
export const contractPaths = (projectDir, cardId) => { // HU-6029: the tests the tester retired are its changes too
  const contract = readContract(projectDir, cardId);
  return [...(contract?.files ?? []).map((f) => f.path), ...(contract?.retired ?? [])];
};

// expect and its members that assert by themselves, assertThing, assert.equal, assert.strict.equal; never a matcher: expect.any() sits inside an assertion already counted.
const ASSERTION = /\b(?:expect(?:\.(?:soft|poll|element|unreachable|fail))?|assert(?:\w*|(?:\.\w+){1,2}))\s*\(/g;
const assertionsIn = (text) => text.match(ASSERTION)?.length ?? 0;
const JS_OR_TS = /\.[cm]?[jt]sx?$/;

/** The dotted name a call goes by (assert.strict.equal), read through an optional chain, a private method and a TypeScript cast; a part with no name is left empty. */
function calleeName(node) {
  if (node.type === "Identifier") return node.name;
  if (node.type.endsWith("MemberExpression") && !node.computed) return `${calleeName(node.object)}.${calleeName(node.property)}`;
  const inner = node.expression ?? node.id;
  return inner ? calleeName(inner) : "";
}

/** The assertions a JavaScript or TypeScript source calls, never one that a comment or a string only spells; null when it does not parse. */
function assertionCalls(source, path) {
  let tree;
  try { tree = parseLoose(source, path); } catch { return null; }
  let calls = 0;
  walk(tree, (n) => { if (n.type.endsWith("CallExpression")) calls += assertionsIn(`${calleeName(n.callee)}(`); });
  return calls;
}

/** Whether a test asserts less than at HEAD: by its calls in JavaScript and TypeScript (none left once it no longer parses), by its text in any other language or when HEAD's does not parse. */
function assertsLess(path, head, now) {
  const before = JS_OR_TS.test(path) ? assertionCalls(head, path) : null;
  return before === null ? assertionsIn(now) < assertionsIn(head) : (assertionCalls(now, path) ?? 0) < before;
}

/** A file's text at HEAD, null only when HEAD holds no file there (a new one, a submodule); one git cannot read throws, so the cycle stops instead of skipping the check. */
export function atHead(projectDir, path) {
  const held = /^\d+ blob /.test(git(projectDir, "--literal-pathspecs", "ls-tree", "HEAD", "--", path));
  return held ? git(projectDir, "show", `HEAD:./${path}`) : null; // ./ : the paths are the project's, which may be a folder of the repo
}
const nowIn = (projectDir, path) => { const file = join(projectDir, path); try { return fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : ""; } catch { return ""; } }; // deleted, or no file any more (a pipe is never opened): no assertion left

/** The existing tests outside the tester's contract that hold fewer assertions than at HEAD (one line may lose one of two). */
export function fewerAssertions(projectDir, paths, cardId) {
  const tests = new Set(contractPaths(projectDir, cardId));
  return paths.filter((p) => TEST_FILE.test(p) && !tests.has(p)).filter((p) => {
    const head = atHead(projectDir, p);
    return head !== null && assertsLess(p, head, nowIn(projectDir, p));
  });
}

export const anomaly = (reason) => ({ stop: "anomaly", reason });
export const human = (reason, recommendation = null) => ({ stop: "human", reason, ...(recommendation ? { recommendation } : {}) });

/** The events of the card's current chain: the ones after its last stop. */
export function currentChain(projectDir, cardId) {
  const events = readCardEvents(projectDir, cardId);
  return events.slice(events.findLastIndex((e) => e.stop) + 1);
}

class UnwrittenEvent extends Error {}

/** Writes an event of the card. HU-6430: one kj cannot write (the coder may leave a file where .karajan was) goes up in the error, as the terminal reads it, or nobody would know why the chain ends. */
function writeEvent(projectDir, cardId, event) {
  try {
    appendCardEvent(projectDir, cardId, event);
  } catch (err) {
    throw new UnwrittenEvent(`${formatCardEvent(event)}\nkj could not write it among the card's events: ${err.message}`, { cause: err });
  }
}

/** The hop with who really worked: a backup goes with its own model (null: kj does not know it), never with the declared role's. */
function workedBy(hop, { ranBy, ranModel }) {
  const agent = ranBy ?? hop.agent;
  const declared = agent === hop.agent ? hop.model : null;
  return { ...hop, agent, model: ranModel === undefined ? declared : ranModel };
}

/**
 * Writes the step's hop (command, agent, model, outcome; `worked` says who ran) with the command `next` names, then launches it.
 * `stop` ends the chain instead (kj pr ends it as done, once no review thread is left open). The same state twice in a chain after the same command stops as an
 * anomaly (unless it `progresses`), and so does a launched step that ends, well or not,
 * with no event of its own: whoever follows the card would wait for it forever.
 * The next step counts the card from the `base` its last kj test or kj code had (null: kj's own), which the events carry past kj review and kj solomon.
 * HU-5937: it runs with `env` over this process's (kj pr's pin to origin's repo), so its gh calls read the pull request kj pr read.
 */
export async function cycleHop({ projectDir, cardId, hop, worked = {}, next = null, stop = null, launch = launchStep, extra = {}, env = {} }) {
  const chain = currentChain(projectDir, cardId);
  const fingerprint = fingerprintOf(projectDir, [...chain, hop], extra.dispute ?? extra.cannotFix ?? null, extra.waiting ?? null);
  const twice = next && !progresses(cardId, hop, next, extra) && chain.some((e) => e.command === hop.command && e.fingerprint === fingerprint);
  const halt = twice ? anomaly(`the card is in the same state twice after ${hop.command}: this chain makes no progress`) : stop;
  const { base } = [...readCardEvents(projectDir, cardId), hop].findLast((e) => e.base !== undefined) ?? {};
  const args = halt ? null : stepArgs(next, cardId, base);
  const command = args?.join(" ") ?? null;
  writeEvent(projectDir, cardId, { ...workedBy(hop, worked), next: command, fingerprint, ...extra, ...halt });
  if (!command) return { next: null, ...halt };
  const written = readCardEvents(projectDir, cardId).length;
  const end = endOf(await launch({ command, args, cwd: projectDir, env }));
  if (!end || readCardEvents(projectDir, cardId).length > written) return { next: command };
  const silent = anomaly(`${command} ${end}`);
  writeEvent(projectDir, cardId, silent);
  return { next: command, ...silent };
}

/**
 * Runs the step. A chain's first one writes its start before it works: whoever follows the card must not take the last
 * chain's stop for this one's. One that throws stops the chain as an anomaly with its error, and the error still propagates.
 * Every process of a chain exits by what its last event records, whatever its own step left or its launcher said: 0 only when it ended done (the pull request with no
 * thread left open) or, HU-6351, when it pauses on a hop that holds the coder's valid answers alone (`answersOnly`), which any later kj pr goes on from. A launched step
 * that ended with no event of its own, even with exit code 0, left an anomaly there, and any other hop is a chain still open.
 */
export async function stepOrAnomaly({ projectDir, cardId, hop, run }) {
  if (!currentChain(projectDir, cardId).length) appendCardEvent(projectDir, cardId, { start: true, ...hop });
  try {
    const res = await run();
    const { stop, answersOnly } = readCardEvents(projectDir, cardId).at(-1);
    process.exitCode = stop === "done" || (!stop && answersOnly) ? 0 : 1;
    return res;
  } catch (err) {
    if (!(err instanceof UnwrittenEvent)) writeEvent(projectDir, cardId, { ...hop, outcome: "failed", next: null, ...anomaly(err.message) });
    throw err;
  }
}
