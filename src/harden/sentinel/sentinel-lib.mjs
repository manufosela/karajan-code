// kj sentinel shared lib (KJC-TSK-0714) — managed by `kj harden`.
// Single source for every sentinel script: state, branch, classification,
// and violations.
import process from "node:process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync, spawn, spawnSync } from "node:child_process";
import { basename, dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
// KJC-TSK-1202 (ADR 0030): installed in a project the guard sits in .karajan/harness,
// two levels below its root; run from the kj package, the project is the one the
// host names (CLAUDE_PROJECT_DIR) or the working directory, at its git root.
const installed = basename(here) === "harness" && basename(dirname(here)) === ".karajan";
const projectRoot = () => {
  const start = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  try { return execSync("git rev-parse --show-toplevel", { cwd: start, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || start; }
  catch { return start; }
};
export const ROOT = installed ? join(here, "..", "..") : projectRoot();
export const STATE = join(ROOT, ".karajan", "harness", "sentinel-state.json");
// INF-A (KJC-TSK-0758): infra IS source — terraform/k8s/shell/Docker edits
// engage the method like app code; *_test.* files (terratest) are tests.
export const TESTS = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$/;
export const CODE = /\.(m?[jt]sx?|c[jt]s|py|go|rs|java|rb|php|cs|swift|kt|astro|svelte|vue|c|h|cc|cpp|hpp|tf|hcl|ya?ml|sh)$|(^|\/)(Dockerfile|Makefile|Vagrantfile)$/;
export const CARD = new RegExp("\\b[a-z][a-z0-9]{1,9}(?:-[a-z][a-z0-9]{1,9})*-\\d{1,6}\\b(?!\\.\\d)", "i");
// HU-3502 (#3454): a split card is the id plus ONE capital letter (XEN-TSK-0815-A); the review's
// card-first gate gets it by matching the plan's ids, here there is no plan, so the letter is read.
// Capital only: a lowercase "-a-" is a slug word, and "-2fa-" is never a suffix.
export const cardOf = (ref) => {
  const m = CARD.exec(ref || "");
  return m && m[0] + (/^-[A-Z](?![A-Za-z0-9])/.exec(String(ref).slice(m.index + m[0].length))?.[0] ?? "");
};
// HU-4749 (#4733): board-sync reads a card from a branch only when the id LEADS the slug
// (after any "type/" segments): rules-email-hash-required-hu-390 is words, not a card.
// A bare slug (no "/") must carry the id in capitals, so fix-login-12 is not a card either.
// Keep behaviourally identical to cardOf in src/review/board-pending.js.
const LEADING_CARD = /^(?:[^/]+\/)*([a-z][a-z0-9]{1,9}(?:-[a-z][a-z0-9]{1,9})?-\d{1,6})(?![A-Za-z0-9]|\.\d)/i;
export const boardCardOf = (branch) => {
  const ref = String(branch || "");
  const m = LEADING_CARD.exec(ref);
  if (!m || (!ref.includes("/") && m[1] !== m[1].toUpperCase())) return null;
  return m[1].toUpperCase() + (/^-[A-Z](?![A-Za-z0-9])/.exec(ref.slice(m[0].length))?.[0] ?? "");
};
// HU-5795: on Windows npm installs kj as kj.cmd, which Node runs only through cmd.exe, and
// cmd.exe rewrites what it is handed (a newline ends the command). The shim names the script
// it runs: this node runs that script itself, no shell, so every argument reaches kj as given.
const SHIM_SCRIPT = /"(?:%dp0%|%~dp0)\\([^"]+\.js)"/;
// The kj.cmd cmd.exe would run, read from PATH and not from `where`, which answers in the
// console code page (a profile path with accents comes back garbled) and looks in the working
// directory first. Here the working directory is searched only where PATH names it: a relative
// entry (`.`, node_modules\.bin) is read against it, as execvp reads one; an empty entry names
// nothing. Null when a kj.exe (the single-file kj) comes first, or there is no kj.
export const kjShimOnPath = (path = process.env.PATH, exists = existsSync, cwd = process.cwd()) => {
  for (const entry of String(path ?? "").split(win32.delimiter)) {
    const named = entry.replace(/^"(.*)"$/, "$1");
    if (!named) continue;
    const dir = win32.resolve(cwd, named);
    if (exists(win32.join(dir, "kj.exe"))) return null;
    if (exists(win32.join(dir, "kj.cmd"))) return win32.join(dir, "kj.cmd");
  }
  return null;
};
// The absolute script a cmd-shim runs ("%dp0%\...\kj.js", or "%~dp0\...\kj.js" in older
// shims); null when the shim cannot be read, has another shape, or names a missing script.
export const kjShimScript = (shim, read = readFileSync, exists = existsSync) => {
  let text = "";
  try { text = shim ? read(shim, "utf8") : ""; } catch { /* an unreadable shim names no script */ }
  const rel = SHIM_SCRIPT.exec(text)?.[1];
  const script = rel && win32.join(win32.dirname(shim), rel);
  return script && exists(script) ? script : null;
};
// One answer per working directory: a relative PATH entry names a different folder in each.
const kjScripts = new Map();
const kjScriptIn = (cwd = process.cwd()) => {
  if (!kjScripts.has(cwd)) kjScripts.set(cwd, kjShimScript(kjShimOnPath(process.env.PATH, existsSync, cwd)));
  return kjScripts.get(cwd);
};
// The shim is looked for from the working directory kj will run in, the one cmd.exe would read
// PATH against. With no script to run (the single-file kj.exe, or no kj at all) kj runs as it always
// did, with no shell: a kj.exe answers, a missing kj fails with ENOENT and each caller keeps its fail-closed path.
export const runKj = (args, opts, { platform = process.platform, run = spawnSync, script = kjScriptIn } = {}) => {
  const js = platform === "win32" ? script(opts?.cwd) : null;
  return js ? run(process.execPath, [js, ...args], opts) : run("kj", args, opts);
};
export const startKj = (args, opts, { platform, run = spawn, script } = {}) => runKj(args, opts, { platform, run, script });
export const BASE_BRANCHES = new Set(["main", "master"]);
// KJC-BUG-0501: valid JSON of another type (null, 7, []) is as unusable as corrupt JSON.
export const load = () => {
  let state;
  try { state = JSON.parse(readFileSync(STATE, "utf8")); } catch { return {}; }
  return state && typeof state === "object" && !Array.isArray(state) ? state : {};
};
export const save = (state) => {
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(state, null, 2));
};
export const doc = (a) => " — doc: https://karajancode.com/docs/guides/sentinel/#" + a;
export const session = (state, sid) => {
  state.sessions ||= {};
  return (state.sessions[sid] ||= { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0 });
};
const _git = (args, cwd) => {
  try { return execSync("git " + args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; }
};
// MONO-0 (ADR 0002, amended by #2566): lane identity = worktree toplevel; repo
// identity = git-common-dir. The session's lane is where the HOST says it works
// (the hook payload's cwd, which EnterWorktree moves) when that is a worktree of
// this same repo; otherwise the dir the guard is installed in. ROOT keeps the
// harness (state, config); laneTop() is the git tree the session works in.
// ADR 0033 (KJC-TSK-1236): a session switches into a lane only when no other live session
// is there. Each session keeps one presence mark (its lane and when it last resolved it) in
// the repo's git common dir. Entering is intent first, then a look: the session writes the
// new lane, then reads the others' marks and steps back if another live one is there. Two
// sessions entering together never both stay: the later write is seen by the later look.
const LANE_TTL_MS = 30 * 60 * 1000;
let _cwd = null;
let _sid = null;
let _home;
let _refusal = null;
const homeOf = (dir) => {
  const [top = "", common = ""] = _git("rev-parse --show-toplevel --path-format=absolute --git-common-dir", dir).split("\n");
  return { top, common };
};
export const enterLane = (_state, sid, cwd) => {
  _cwd = cwd;
  _sid = sid;
  _home = undefined;
  _refusal = null;
};
// ADR 0055 step 3: in a transversal session (runGuard names its parent) the shell runs in the
// payload's cwd, not in the child repo this process moved into. Elsewhere null: today's base stays.
export const shellDir = (cwd) => (process.env.KJ_TRANSVERSAL_PARENT ? cwd || process.env.KJ_TRANSVERSAL_PARENT : null);
/** Why the session was kept out of the lane its cwd is in, or null. */
export const laneRefusal = () => _refusal;
const laneKey = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 16);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const live = (at, now) => typeof at === "number" && now - at < LANE_TTL_MS;
// ADR 0034: a mark also lists the lanes the session wrote in (`held`); another session holds
// a lane when it is in it or wrote there within the period. Another session's mark that cannot
// be read or parsed throws: the caller refuses rather than read it as a free lane.
const liveHeld = (mark, now) => Object.fromEntries(Object.entries(mark?.held ?? {}).filter(([, at]) => live(at, now)));
const lanesOfOthers = (dir, now) => readdirSync(dir).filter((f) => f.startsWith("session-"))
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))).filter((r) => r?.sid !== _sid)
  .flatMap((r) => [...(live(r?.at, now) ? [r.lane] : []), ...Object.keys(liveHeld(r, now))]);
const heldByOther = (dir, top, now) => lanesOfOthers(dir, now).includes(top);
// The lane the session may take: `lane` when it is home, already its live lane, or free.
// KJC-BUG-0516: a session with KJ_POLICY_ROLE is a runner's subprocess (kj code's coder), started
// by the host inside the host's lane. Its marks must not lock the host out: it claims and holds nothing.
const isRunner = () => Boolean(process.env.KJ_POLICY_ROLE);
const claimLane = (root, lane, now = Date.now()) => {
  if (!_sid || !root.common || isRunner()) return lane;
  const dir = join(root.common, "kj-lanes");
  const mark = join(dir, "session-" + laneKey(_sid) + ".json");
  const write = (top) => writeFileSync(mark, JSON.stringify({ sid: _sid, lane: top, at: now, held: liveHeld(readJson(mark), now) }));
  try {
    mkdirSync(dir, { recursive: true });
    const prev = readJson(mark);
    if (lane.top !== root.top && !(prev?.lane === lane.top && live(prev.at, now))) {
      write(lane.top);
      if (heldByOther(dir, lane.top, now)) {
        _refusal = "(" + lane.top + " tiene otra sesión viva: un carril, una sesión, ADR 0033)";
        lane = root;
      }
    }
    write(lane.top);
  } catch {
    if (lane.top !== root.top) {
      _refusal = "(no se pudo reclamar " + lane.top + ")";
      lane = root;
      // Best effort: a mark left in the refused lane would keep others out for 30 min.
      try { write(root.top); } catch { /* the session stays home either way */ }
    }
  }
  return lane;
};
// Resolved on first use: a hook that never asks git pays no spawn.
const home = () => {
  if (_home) return _home;
  const root = homeOf(ROOT);
  const here = _cwd ? homeOf(_cwd) : null;
  // git that cannot answer ("" common dir) never matches: fail closed to the install lane.
  return (_home = claimLane(root, here?.top && root.common && here.common === root.common ? here : root));
};
export const laneTop = () => home().top || ROOT;
/**
 * ADR 0034 (KJC-TSK-1244): why the session may not write in lane `top`, or null once it holds it.
 * Intent first, then a look, as a switch does (ADR 0033): the hold is written, then another
 * live session in that lane takes it back out. Anything unreadable refuses.
 */
export const holdLane = (top, now = Date.now()) => {
  const own = home();
  if (top === laneTop()) return null;
  if (!_sid || !own.common) return "(sin sesión identificada no se reclama " + top + ")";
  const dir = join(own.common, "kj-lanes");
  const mark = join(dir, "session-" + laneKey(_sid) + ".json");
  // A runner never writes a mark, but another live session's lane stays closed to it.
  if (isRunner()) {
    try {
      return heldByOther(dir, top, now) ? "(" + top + " tiene otra sesión viva: un carril, una sesión, ADR 0033/0034)" : null;
    } catch (error) {
      return error?.code === "ENOENT" ? null : "(no se pudo reclamar " + top + ")";
    }
  }
  try {
    mkdirSync(dir, { recursive: true });
    const mine = { sid: _sid, lane: own.top, at: now, ...readJson(mark) };
    const held = liveHeld(mine, now);
    writeFileSync(mark, JSON.stringify({ ...mine, held: { ...held, [top]: now } }));
    if (!heldByOther(dir, top, now)) return null;
    writeFileSync(mark, JSON.stringify({ ...mine, held }));
    return "(" + top + " tiene otra sesión viva: un carril, una sesión, ADR 0033/0034)";
  } catch {
    return "(no se pudo reclamar " + top + ")";
  }
};
/** HU-5235: the other lanes another live session holds, by holdLane's rule but taking none; null when they cannot be read. */
export const lanesHeldByOthers = (now = Date.now()) => {
  const own = home();
  if (!_sid || !own.common) return null;
  try {
    return [...new Set(lanesOfOthers(join(own.common, "kj-lanes"), now))].filter((top) => top !== laneTop());
  } catch (error) {
    // Only a runner, which writes no mark, may come before the store exists.
    return isRunner() && error?.code === "ENOENT" && error.syscall === "scandir" ? [] : null;
  }
};
// KJC-BUG-0475 (#3125): during a rebase HEAD is detached; the branch being rebased is in head-name.
const rebasingBranch = (top) => {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    try {
      const file = execSync("git rev-parse --path-format=absolute --git-path " + dir + "/head-name", { cwd: top, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      const name = readFileSync(file, "utf8").trim();
      if (name.startsWith("refs/heads/")) return name.slice("refs/heads/".length);
    } catch { /* no rebase of this kind in progress */ }
  }
  return null;
};
export const branchOf = (top = laneTop()) => {
  let branch;
  try { branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: top, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); }
  catch { return null; }
  return branch === "HEAD" ? (rebasingBranch(top) ?? branch) : branch;
};
// ADR 0034 (KJC-TSK-1243): the lane a write lands in is the worktree holding its path when
// that worktree is of this repo; any other path is judged in the session's lane. It walks up
// to the first existing dir (a subdir not created yet escaped) and canonicalizes it (a local
// symlink into another lane was classified by its literal path).
export const laneFor = (p) => {
  let d = String(p);
  while (d && !(existsSync(d) && statSync(d).isDirectory())) {
    const up = dirname(d);
    if (up === d) return laneTop();
    d = up;
  }
  try { d = realpathSync(d); } catch { /* classified as is */ }
  const target = homeOf(d);
  const own = home();
  return target.top && own.top && target.common && target.common === own.common ? target.top : laneTop();
};
// KJC-TSK-0765 board-sync: cards merged in this session but not yet moved in
// the tracker. The method does not advance until the board is true.
export const pendingMoves = (s) => (s && Array.isArray(s.pending_moves) ? s.pending_moves : []);
export const pendingText = (p) => (p.card ? p.card : "card sin identificar") + " (PR #" + p.pr + ") mergeada sin mover en el tracker — muevela a To Validate / Fixed con sus commits (update_card del PG o kj hu move)";
// KJC-BUG-0185: bootstrap phase = the repo has no commit yet. There is no base
// branch to protect and no coverage to demand over a tree that does not exist,
// and `git diff HEAD` cannot even run. The phase is a verifiable FACT, never a
// flag, and it ends at the first commit.
export const bootstrapPhase = () => {
  try { execSync("git rev-parse --verify HEAD", { cwd: ROOT, stdio: ["ignore", "ignore", "ignore"] }); return false; }
  catch { return true; }
};
// KJC-BUG-0455 (#2933): the cross-AI verdict of the diff staged in `dir`, read the way
// `kj review --check` reads it (sha256 of `git diff --cached`, trailing blanks trimmed,
// in <top>/.karajan/reviews). gate:false when the repo has not committed the gate marker.
// state: approved | rejected | missing | empty (nothing staged) | unknown (git failed).
// HU-4482: the diff is printed with the pins of src/utils/git-diff-format.js (the harness cannot
// import it; a test keeps both lists equal), or a user's diff.algorithm changes the hash.
export const DIFF_PINS = [
  ["diff.mnemonicPrefix", "false"],
  ["diff.noprefix", "false"],
  ["diff.srcPrefix", "a/"],
  ["diff.dstPrefix", "b/"],
  ["diff.algorithm", "myers"],
  ["diff.context", "3"],
  ["diff.interHunkContext", "0"],
  ["diff.indentHeuristic", "true"],
  ["diff.suppressBlankEmpty", "false"],
  ["diff.renames", "true"],
  ["diff.relative", "false"],
  ["color.diff", "false"],
  ["diff.submodule", "short"],
];
// HU-6314/HU-6316: the same as git-diff-format.js: submodule.<name>.ignore wins over any config pin, only this wins over both.
export const SUBMODULE_DIFF_ARG = "--ignore-submodules=dirty";
export const stagedVerdict = (dir) => {
  const git = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  // No commit yet (or no repo): no committed marker exists. A git error fails closed.
  if (git(["rev-parse", "--verify", "-q", "HEAD"]).status !== 0) return { gate: false };
  const marker = git(["ls-tree", "--name-only", "HEAD", ".karajan/review-gate"]);
  if (marker.status !== 0) return { gate: true, state: "unknown" };
  if (!marker.stdout.trim()) return { gate: false };
  const top = git(["rev-parse", "--show-toplevel"]).stdout?.trim();
  const diff = git([...DIFF_PINS.flatMap(([key, value]) => ["-c", `${key}=${value}`]), "diff", SUBMODULE_DIFF_ARG, "--cached"]);
  if (!top || diff.status !== 0) return { gate: true, state: "unknown" };
  if (!diff.stdout.trim()) return { gate: true, state: "empty" };
  const hash = createHash("sha256").update(diff.stdout.trimEnd(), "utf8").digest("hex");
  try {
    const v = JSON.parse(readFileSync(join(top, ".karajan", "reviews", hash + ".json"), "utf8"));
    return { gate: true, state: v.verdict === "approved" ? "approved" : "rejected", reviewer: v.reviewer || null };
  } catch { return { gate: true, state: "missing" }; }
};
// KJC-BUG-0198/0262: a card split across PRs is carried while another PR of it is
// open. kj decides with that checkable fact, the same answer for commit and push
// (the Stop gate still holds the turn: the board owes the move); when kj does not
// answer, every pending move blocks.
export const boardGate = (sid, pend) => {
  if (!pend.length) return { blocking: [], carried: [] };
  const bg = runKj(["sentinel", "board-gate", "--session", sid, "--json"], { cwd: ROOT, encoding: "utf8" });
  if (!bg.error && (bg.status === 0 || bg.status === 2)) {
    try {
      const d = JSON.parse(bg.stdout);
      // HU-6370: what kj pruned (settled), and which of it was never a card (notCards).
      const notCards = d.notCards || [];
      const settled = [...(d.resolved || []), ...(d.heldElsewhere || []), ...notCards].map((r) => r.card);
      return { blocking: d.blocking || [], carried: d.carried || [], reason: d.reason || "", notCards, settled };
    } catch { /* unreadable: as always */ }
  }
  return { blocking: pend, carried: [] };
};
// KJC-BUG-0265: on the base branch what counts is work still there (the session's
// files dirty, or local commits the remote does not have), not the ledger: after a
// merged PR and a sync of main the ledger stays full while the base holds nothing.
// Anything git cannot answer (no upstream, odd path) counts as work: fail closed.
const baseHoldsWork = (files, top) => {
  if (files.some((f) => !/^[A-Za-z0-9._/-]+$/.test(f))) return true;
  try {
    if (execSync("git status --porcelain -- " + files.join(" "), { cwd: top, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()) return true;
    return execSync("git rev-list @{u}..HEAD", { cwd: top, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() !== "";
  } catch { return true; }
};
// HU-4003: the bases a lane's work must reach: origin/<branch> on a base branch; else the remote's
// default branch as git keeps it locally (origin/HEAD, never the network); with no origin/HEAD,
// every base origin has, so none is guessed. None of them there: [], and the work counts as pending.
const laneBases = (top, branch) => {
  const git = (args) => spawnSync("git", ["-C", top, ...args], { encoding: "utf8" });
  const has = (ref) => git(["rev-parse", "--verify", "-q", ref]).status === 0;
  const remote = (b) => "refs/remotes/origin/" + b;
  if (BASE_BRANCHES.has(branch)) return [remote(branch)].filter(has);
  const head = git(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  const named = head.status === 0 ? head.stdout.trim() : "";
  return (named ? [named] : [...BASE_BRANCHES].map(remote)).filter(has);
};
// HU-4003 (KJC-BUG-0562): the session's record lasts the whole session, so its sources count only
// while one is still pending in `top`: uncommitted (untracked included), or committed on HEAD and
// not on one of the lane's bases. Git matches the recorded paths itself (literal pathspecs) and only
// says whether any is there: no name is parsed back, so none git would print otherwise (one holding
// a newline) slips past. A git error, or no base to measure against, counts as pending.
const holdsPendingSource = (files, top, bases) => {
  if (!bases.length) return true;
  const git = (args) => spawnSync("git", ["--literal-pathspecs", "-C", top, ...args, "--", ...files], { encoding: "utf8" });
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  if (untracked.status !== 0 || untracked.stdout !== "") return true;
  // --quiet exits 1 on a difference; an error (128, or no status) is not 0 either, so it counts too.
  return [["HEAD"], ...bases.map((b) => [b + "...HEAD"])].some((revs) => git(["diff", "--quiet", ...revs]).status !== 0);
};
// `top` is the tree the recorded paths are relative to: for the session's own record, its lane
// (HU-4003: where posttooluse records it, ROOT unless the host moved it), or another lane (ADR 0034).
// laneViolations: those of every other lane the session wrote in, each named by its lane.
// HU-4112: a lane already removed (`kj worktree done --force`) has nothing left to judge.
export const laneViolations = (s) => Object.entries(s?.lanes ?? {})
  .filter(([top]) => existsSync(top))
  .flatMap(([top, rec]) => violations(rec, branchOf(top), [], top).map((x) => "[" + top + "] " + x));
// KJC-BUG-0279/0523: a path outside the repository (empty, "..", "../…" or absolute on either
// platform: "/x", or "C:/x" for a file on another Windows drive, separators already "/") is not one of its files.
export const insideRepo = (rel) => Boolean(rel) && rel !== ".." && !rel.startsWith("../") && !posix.isAbsolute(rel) && !win32.isAbsolute(rel);
// HU-4092 (#4089): a file git ignores is not a source the work owes a test for. git answers
// (literal pathspecs, untracked files only: a tracked file is never "ignored"); a git error
// ignores nothing, so the gate stays armed.
const gitIgnored = (files, top) => {
  const r = spawnSync("git", ["-C", top, "check-ignore", "--stdin", "-z"], { encoding: "utf8", input: files.join("\0") });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
};
// `ignoredOf(files, top)` lists the ignored ones: injectable, so the rule is tested without git.
export const notIgnored = (files, top, ignoredOf = gitIgnored) => {
  if (!files.length) return files;
  const ignored = new Set(ignoredOf(files, top));
  return files.filter((f) => !ignored.has(f));
};
// HU-5949 (ADR 0090): kj code's coder on a card with a tester contract never writes tests; the tester does.
// HU-6091: the branch may carry the id of another tracker, so the card kj code launched the coder for (KJ_CARD) wins; a set value that is not exactly a card id gives no contract.
const explicitCard = (value) => (cardOf(value) === value ? value : null);
const contractCard = (top, branch) => {
  const asked = process.env.KJ_CARD;
  const card = asked === undefined ? boardCardOf(branch) ?? cardOf(branch) : explicitCard(asked);
  const owned = process.env.KJ_POLICY_ROLE === "coder" && card && existsSync(join(top, ".karajan", "harness", "test-contract", card + ".json"));
  return owned ? card : null;
};
export const violations = (rec, branch, pending = pendingMoves(rec), top = laneTop()) => {
  const v = pending.map(pendingText);
  // KJC-BUG-0523: a state from an older harness may still hold paths outside; only the inside ones are judged.
  const s = rec && { edited_sources: notIgnored((rec.edited_sources || []).filter(insideRepo), top), edited_tests: (rec.edited_tests || []).filter(insideRepo) };
  if (!s || !s.edited_sources.length) return v;
  if (bootstrapPhase()) return v;
  const bases = laneBases(top, branch);
  if (!holdsPendingSource(s.edited_sources, top, bases)) return v;
  if (BASE_BRANCHES.has(branch)) { if (baseHoldsWork(s.edited_sources, top)) v.push("Fuentes editadas en la rama base '" + branch + "' — crea una rama: git checkout -b feat/<CARD-ID>-descripcion"); }
  else if (branch && !CARD.test(branch)) v.push("La rama '" + branch + "' no referencia ninguna card — usa feat/<CARD-ID>-descripcion (y una card VIVA en el board)");
  if (!s.edited_tests.length && !contractCard(top, branch) && sessionAddsCode(s, top, bases)) v.push("Fuentes editadas sin tocar un solo test (" + s.edited_sources.join(", ") + ") — escribe o actualiza el test que prueba el cambio");
  return v;
};
// HU-5669 (#5666): the tree the session's own record is relative to. It is fixed by the first
// write recorded there, so a later cwd (EnterWorktree, a call from the main checkout) never
// splits one lane's record in two; an older state without it keeps today's lane.
export const ownTop = (s) => s?.top ?? laneTop();
// The record a write landing in lane `top` belongs to: that lane's if the session already keeps
// one, else its own when `top` is its tree, else a new one for that lane (ADR 0034).
export const recordFor = (s, top) => {
  if (s.lanes?.[top]) return s.lanes[top];
  if (top === ownTop(s)) return s;
  return ((s.lanes ||= {})[top] = { edited_sources: [], edited_tests: [] });
};
// The session's own record judged in its tree with that tree's branch; a tree already removed
// (HU-4112) has nothing left to judge but the board moves it owes.
export const ownViolations = (s) => {
  const top = ownTop(s);
  return existsSync(top) ? violations(s, branchOf(top), pendingMoves(s), top) : pendingMoves(s).map(pendingText);
};
// Git run over the recorded paths (literal pathspecs); null when git fails, never a guess.
const gitOver = (top, args, files) => {
  const r = spawnSync("git", ["--literal-pathspecs", "-C", top, ...args, "--", ...files], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
// Where the pending work is measured from: where each lane base meets HEAD (committed work
// counts), or HEAD only when there is no base. A base git cannot meet HEAD from (a shallow
// clone, an unrelated history) is null: what the branch committed is unknown, never HEAD.
const mergeBase = (top, base) => {
  const r = spawnSync("git", ["-C", top, "merge-base", base, "HEAD"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() !== "" ? r.stdout.trim() : null;
};
const workRefs = (top, bases) => (bases.length ? bases.map((b) => mergeBase(top, b)) : ["HEAD"]);
// HU-5669 (#5666): whitespace changes no program only in a JS/TS source (another kind's is not
// known here: Python's indentation, a heredoc) where, in neither version, a string may span lines
// (a template literal, a triple quote, a line ending in a backslash) or JSX keeps the spaces in
// its text and attributes; nor when a hashbang leaves or reaches the first byte.
const WS_KINDS = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const WS_HELD = /`|"""|'''|\\$|<\/|\/>/m;
// The lines that make the program: blank ones dropped, each trimmed and, with no quote or slash
// on it (a string, a regex) to hold spaces in a value, each run of spaces and tabs read as one.
const programLines = (t) => t.split("\n").map((l) => l.trim()).filter(Boolean)
  .map((l) => (/["'/]/.test(l) ? l : l.replaceAll(/[ \t]+/g, " "))).join("\n");
// Both versions read (a path missing from either is no whitespace edit), the same program but for whitespace.
const sameProgram = (a, b) => a !== null && b !== null && !WS_HELD.test(a) && !WS_HELD.test(b)
  && a.startsWith("#!") === b.startsWith("#!") && programLines(a) === programLines(b);
const refText = (top, ref, file) => {
  const r = spawnSync("git", ["-C", top, "show", ref + ":" + file], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
};
const treeText = (top, file) => { try { return readFileSync(join(top, file), "utf8"); } catch { return null; } };
// The index version (`git show :<path>`, null when the index lacks the path) is what a plain
// `git commit` takes whatever the working tree reads, so a source is judged in both.
const indexText = (top, file) => refText(top, "", file);
const VERSIONS = [{ cached: ["--cached"], text: indexText }, { cached: [], text: treeText }];
// One source measured from `ref`: code unless, in each version, it only removes lines
// (KJC-TSK-0795 AC1) or is the same program but for whitespace (above). A binary one is code.
const fileAddsCode = (top, ref, file) => VERSIONS.some(({ cached, text }) => {
  const stat = gitOver(top, ["diff", "--numstat", ...cached, ref], [file]);
  if (stat === null || stat.startsWith("-")) return true;
  return Number.parseInt(stat, 10) > 0
    && (!WS_KINDS.test(file) || !sameProgram(refText(top, ref, file), text(top, file)));
});
// A recorded path new to the branch, whatever its size (an empty module still changes what
// resolves; a rename is a new path): untracked, or absent at `ref` but held by the index (what a
// plain `git commit` takes, its working copy removed or not) or the working tree. A git failure
// counts as one.
const addsPaths = (top, ref, files) => gitOver(top, ["ls-files", "--others", "--exclude-standard"], files) !== ""
  || VERSIONS.some(({ cached }) => gitOver(top, ["diff", "--name-only", "--diff-filter=A", "--no-renames", ...cached, ref], files) !== "");
// Neither version differs from `ref` (a recorded path git never held; measured from HEAD, work
// already committed), or git fails: no edit is left for an exemption to judge, the violation
// stands. An edit in one version only (staged, its working copy back at `ref`) is judged above.
const holdsNothing = (top, ref, files) => VERSIONS.every(({ cached }) => !gitOver(top, ["diff", "--numstat", ...cached, ref], files));
// KJC-TSK-0795 AC1: deleting code adds no behavior to test — a session whose source edits only
// REMOVED lines owes no test. HU-5669 (#5666): nor does one whose edits only change whitespace
// no program reads (above). A new file is code, checked before either exemption. Unreadable
// git, or a base it cannot meet HEAD from, = conservative (the violation stands): a gate must
// never stand down on a shrug.
const sessionAddsCode = (s, top, bases = []) => {
  const files = s.edited_sources || [];
  if (files.some((f) => !/^[A-Za-z0-9._/-]+$/.test(f))) return true;
  const refs = workRefs(top, bases);
  if (refs.includes(null)) return true;
  return refs.some((ref) => addsPaths(top, ref, files) || holdsNothing(top, ref, files)
    || files.some((f) => fileAddsCode(top, ref, f)));
};
