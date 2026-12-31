// HU-5828 (ADR 0087): the card's flow is one table of states and legal steps. Its state is computed from what kj
// already records (the tester's contract, the verdict store, the review events and git), never stored apart.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { bytesAt, contractDrift, insideProject, intactSkeleton, readContract, testFiles } from "../test/contract.js";
import { stagedPaths, treeChanges, unstagedPaths } from "../usage/tree-lines.js";
import { diffHash, isSolomonApproval, loadVerdict } from "../review/verdict-store.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { SOLOMON_AFTER_REJECTIONS, branchOf, currentLoop } from "../review/correction-rounds.js";
import { reviewRecords } from "../review/review-events.js";
import { taskTypeOf } from "./card-task-type.js";
import { withoutPendingSeal } from "../harden/pending-seal.js";
import { cardSplitting } from "./card-split.js";
import { isKjContractCommit } from "../environment/contract-commit.js";

export const CARD_STATES = Object.freeze([
  "new", "tests_written", "red_checked", "red_again", "code_written", "rejected_1", "rejected_2", "rejected_3",
  "settled_by_solomon", "approved", "committed", "pr_open", "merged",
]);

export const CARD_STEPS = Object.freeze(["test", "test_retry", "skeleton", "code", "code_retry", "review", "solomon", "commit", "pr", "merge"]);

const row = (next, legal = next ? [next] : []) => Object.freeze({ next, legal: Object.freeze(legal) });
const OPEN_REJECTION = row("code_retry", ["code_retry", "test_retry", "solomon"]);

/** Per state: the step kj expects next and every step that is legal from it. */
export const TRANSITIONS = Object.freeze({
  new: row("test"),
  // HU-5830: kj next proposes test_retry for a card with a tester contract (its red unverified or its tests drifted).
  // HU-6134: the skeleton (declarations the tests use) makes an unverified red verifiable; step-gate.js keeps it to that red.
  tests_written: row("test", ["test", "test_retry", "skeleton"]),
  red_checked: row("code"),
  // HU-6262: a committed card whose next delivery has its tests written first: the tester's red awaits the coder.
  red_again: row("code", ["code", "code_retry", "test_retry"]),
  // HU-5830: retries over the coder's tree (HU-5466) and a pair design review (HU-5521) keep their own preconditions.
  code_written: row("review", ["review", "code_retry", "test_retry"]),
  rejected_1: OPEN_REJECTION,
  rejected_2: OPEN_REJECTION,
  rejected_3: row("solomon"),
  settled_by_solomon: row("commit"),
  approved: row("commit"),
  committed: row("pr", ["code", "pr", "test_retry"]),
  // HU-5956: a review finding on the open PR gets its test from the tester (test_retry), as it gets its code (code_retry).
  pr_open: row("merge", ["merge", "code_retry", "test_retry"]),
  merged: row(null),
});

function rowOf(state) {
  if (!Object.hasOwn(TRANSITIONS, state)) throw new Error(`unknown card state: ${state}`);
  return TRANSITIONS[state];
}

/** The step kj expects next from a state; null once the card is merged. */
export const nextStep = (state) => rowOf(state).next;

const refusal = (state, step, next) => {
  if (!next) return `the card is ${state}: no step is left`;
  const why = state === "settled_by_solomon" ? "Solomon already settled this diff, a new review would not change it; " : "";
  return `${step} is not legal from ${state}: ${why}the next step is ${next}`;
};

/** Whether a step is legal from a state and, if it is not, which step is. Unknown states or steps throw. */
export function checkTransition(state, step) {
  const { next, legal } = rowOf(state);
  if (!CARD_STEPS.includes(step)) throw new Error(`unknown card step: ${step}`);
  if (legal.includes(step)) return { legal: true, state, step, next };
  return { legal: false, state, step, next, reason: refusal(state, step, next) };
}

function verdictState(verdict, rejections) {
  if (isSolomonApproval(verdict)) return "settled_by_solomon";
  // An open loop of three rejections wins over an older approval of the same diff: the review gate requires Solomon.
  if (rejections >= SOLOMON_AFTER_REJECTIONS) return "rejected_3";
  if (verdict.verdict === "approved") return "approved";
  return `rejected_${Math.max(rejections, 1)}`;
}

// A recorded test file that drifted from its hash voids the tester's red: kj code refuses that contract.
const contractState = (contract, driftedFiles) =>
  (contract?.red === "verified" && !driftedFiles.length ? "red_checked" : "tests_written");

// HU-6014: an add-tests card whose diff (its commits and the tree) holds only the tester's tests is judged on its contract
// alone, commits ahead or not: tests that pass on the current code (red "green") and kept their hashes go to review.
// With code in that diff it follows the normal flow, which needs a verified red first. Null: the normal rules decide.
function addTestsState({ contract, driftedFiles, codeChanged }) {
  if (!contract) return null;
  if (codeChanged) return contract.red === "verified" ? null : "tests_written";
  return contract.red === "green" && !driftedFiles.length ? "code_written" : contractState(contract, driftedFiles);
}

// HU-6236: a card whose contract holds greenFromStart (its tests pass on the code from the start) is judged as an add-tests card is.
const judgedOnContract = (contract, taskType) => taskType === "add-tests" || contract?.greenFromStart === true;

// HU-6262: on a committed card, tests of the contract alone in the tree, their red verified or not, no open rejection nor verdict: the coder's turn.
// HU-6279: a commit of the card's own after the round's head (ownCommitsSinceRound) means the round was split, its rest goes to review.
function redAgain({ contract, driftedFiles, changedFiles, verdict, rejections, commitsAhead, ownCommitsSinceRound }, isCode) {
  if (!contract || contract.passesNow || verdict || rejections > 0 || commitsAhead < 1 || driftedFiles.length || ownCommitsSinceRound > 0) return false; // passesNow: the tests pass on the present code, nothing for a coder
  return ["verified", "unverified"].includes(contract.red) && !changedFiles.some(isCode);
}

function dirtyState({ contract, driftedFiles, changedFiles, branchFiles, renamedPaths = [], skeletonPaths = [], unreviewedFiles, splitting, verdict, rejections, commitsAhead, ownCommitsSinceRound, taskType }) {
  // The verdict is of the staged diff: work beyond it is work no review saw, so the verdict does not hold.
  // HU-6282: unless the card is being split, when that work waits for the next commit.
  if (verdict && (splitting || !unreviewedFiles.length)) return verdictState(verdict, rejections);
  if (rejections >= SOLOMON_AFTER_REJECTIONS) return "rejected_3";
  const tests = new Set([...(contract?.files ?? []).map((f) => f.path), ...(contract?.retired ?? [])]); // HU-6029: a retired test deleted is the tester's work
  const renamed = new Set([...renamedPaths, ...skeletonPaths]); // HU-6134: a recorded skeleton file at its hash is no code
  const isCode = (file) => !tests.has(file) && !renamed.has(file);
  // HU-6014: code the card's commits already made counts too, so a later test-only commit cannot skip the red it needs.
  const addTests = judgedOnContract(contract, taskType) ? addTestsState({ contract, driftedFiles, codeChanged: (branchFiles ?? changedFiles).some(isCode) }) : null;
  if (addTests) return addTests;
  if (redAgain({ contract, driftedFiles, changedFiles, verdict, rejections, commitsAhead, ownCommitsSinceRound }, isCode)) return "red_again";
  return changedFiles.some(isCode) || commitsAhead > 0 || !contract ? "code_written" : contractState(contract, driftedFiles);
}

/**
 * The card's state from its recorded evidence: the test contract and its drifted files, the files changed in the tree
 * (kj's own state aside), the files of that work beyond the staged diff (unreviewedFiles), the verdict of the staged
 * diff, the rejections in the branch's open review loop, the commits ahead of base and the PR. HU-6014: the card's task
 * type and the files of its whole diff since base, its commits and the tree (branchFiles; left out, the tree's files).
 * HU-6282: `splitting`, the card is being split (card-split.js): the unreviewed files wait and the verdict holds.
 * HU-6279: the card's own commits since the round's head (ownCommitsSinceRound; left out, 0).
 */
export function deriveCardState({
  contract = null, driftedFiles = [], changedFiles = [], branchFiles = null, unreviewedFiles = [], splitting = false, verdict = null, rejections = 0,
  commitsAhead = 0, ownCommitsSinceRound = 0, pr = null, taskType = null, renamedPaths = [], skeletonPaths = [],
} = {}) {
  if (pr?.state === "merged") return "merged";
  if (changedFiles.length) {
    return dirtyState({ contract, driftedFiles, changedFiles, branchFiles, renamedPaths, skeletonPaths, unreviewedFiles, splitting, verdict, rejections, commitsAhead, ownCommitsSinceRound, taskType });
  }
  if (pr?.state === "open") return "pr_open";
  if (commitsAhead > 0) return "committed";
  return contract ? contractState(contract, driftedFiles) : "new";
}

const git = (projectDir, args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * HU-5895: the ref the card's commits count from. A bare branch name counts from origin/<base> when that exists (a
 * local base that fell behind would charge the card with commits it never made); otherwise from <base> itself.
 * Null when neither exists.
 */
export function countingRef(projectDir, base) {
  const known = (ref) => { try { git(projectDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); return true; } catch { return false; } };
  if (!base.startsWith("origin/") && known(`refs/remotes/origin/${base}`)) return `origin/${base}`;
  return known(base) ? base : null;
}

// HU-6302: the commits ahead of ref as { subject, files }, one per commit (a merge carries no files).
// --no-renames: a rename lists its source too, so a file moved into the contract is not read as contract only.
function commitsWithFiles(projectDir, ref) {
  const out = git(projectDir, ["log", "--format=%x01%s", "--name-only", "--no-renames", `${ref}..HEAD`]);
  return out.split("\x01").filter(Boolean).map((block) => {
    const [subject, ...files] = block.split("\n");
    return { subject, files: files.filter(Boolean) };
  });
}

/**
 * The card's commits since base, counted from countingRef; a base kj cannot find throws.
 * HU-6302: kj's own contract commit is not the card's work, so it is not counted here (the size, the review and
 * the pull request read the whole range themselves).
 */
export function commitsAheadOf(projectDir, base) {
  const ref = countingRef(projectDir, base);
  if (!ref) throw new Error(`base branch ${base} not found: cannot tell what the card committed`);
  return commitsWithFiles(projectDir, ref).filter((commit) => !isKjContractCommit(commit)).length;
}

// HU-6279: the card's own commits (merges of the base aside) since the round's head. A head git no longer knows, or one
// out of HEAD's history (a rebase), counts as none: 0, as for a contract with no head.
function ownCommitsSince(projectDir, head) {
  if (typeof head !== "string" || !/^[0-9a-f]{40,64}$/.test(head)) return 0;
  try {
    git(projectDir, ["merge-base", "--is-ancestor", head, "HEAD"]);
    return Number(git(projectDir, ["rev-list", "--count", "--first-parent", "--no-merges", `${head}..HEAD`]).trim());
  } catch { return 0; }
}

// HU-6014: the files of the card's whole diff, from where its branch left base to the tree (kj's own state aside).
export function branchPaths(projectDir, base) {
  const from = git(projectDir, ["merge-base", countingRef(projectDir, base), "HEAD"]).trim();
  return withoutPendingSeal(projectDir, treeChanges(projectDir, from).map((c) => c.path));
}

/** HU-6237: whether the contract holds greenFromStart and the card's whole diff since base is only its tests, or those of `round` (a retry's). */
export function onlyTestsAlreadyMet(projectDir, contract, base, round = []) {
  if (contract?.greenFromStart !== true) return false;
  const tests = new Set([...(contract.files ?? []).map((f) => f.path), ...(contract.retired ?? []), ...round]);
  const paths = branchPaths(projectDir, base);
  return paths.length > 0 && paths.every((path) => tests.has(path));
}

// HU-6014: the old path of a pure rename (same bytes) is no code when it is a test file itself and the contract path holding
// those bytes is new in the card (absent where the branch left base). A deleted source file, or a deleted test nobody renamed
// into the contract, stays code, even when its bytes equal those of a contracted test.
function renamedAwayPaths(projectDir, base, contract) {
  const from = git(projectDir, ["merge-base", countingRef(projectDir, base), "HEAD"]).trim();
  const existedAtBase = (path) => {
    try { git(projectDir, ["cat-file", "-e", `${from}:./${path}`]); return true; } catch { return false; }
  };
  // Each new contract path answers for one deleted test at most: the deletions left over are deletions, not renames.
  const targets = new Map();
  for (const f of contract.files.filter((file) => !existedAtBase(file.path))) targets.set(f.sha256, [...(targets.get(f.sha256) ?? []), f.path]);
  const sha = (path) => {
    try { return createHash("sha256").update(execFileSync("git", ["show", `${from}:./${path}`], { cwd: projectDir, stdio: ["ignore", "pipe", "ignore"] })).digest("hex"); } catch { return null; }
  };
  const claim = (path) => {
    const free = targets.get(sha(path)) ?? [];
    const index = free.findIndex((target) => target !== path);
    if (index < 0) return false;
    free.splice(index, 1);
    return true;
  };
  return treeChanges(projectDir, from)
    .filter((c) => c.status === "D" && testFiles([c.path], contract).length === 1)
    .filter((c) => claim(c.path))
    .map((c) => c.path);
}

// The type of the object at ref:path, or null when the ref has none there; a git that cannot read the ref throws.
// ./: the path is read from projectDir, which may sit inside the repository, not from its root.
function objectAt(projectDir, ref, path) {
  const out = execFileSync("git", ["cat-file", "--batch-check=%(objecttype)"], { cwd: projectDir, input: `${ref}:./${path}\n`, encoding: "utf8" }).trim();
  return out.endsWith(" missing") ? null : out;
}

// The sha256 of ref:path as a checkout writes it (eol and smudge filters applied): the contract hashes the file on disk.
const checkoutSha = (projectDir, ref, path) => {
  const bytes = bytesAt(projectDir, ref, path);
  if (!bytes) throw new Error(`git cannot give ${ref}:${path} as a checkout writes it`);
  return createHash("sha256").update(bytes).digest("hex");
};

/**
 * HU-6159: whether the base (countingRef) already holds the tester's contract, as a merged PR left it: every file at its
 * recorded sha256 and every retired one absent. An empty contract never is; a base git fails to read fails loudly. A base
 * origin does not hold never is: without the remote no pull request merged into it (as step-gate.js: no remote, no PR).
 * A path outside the project never is: the project at the base cannot hold it (and git dies reading it from projectDir).
 */
function heldByBase(projectDir, ref, contract) {
  const paths = [...contract.files.map((f) => String(f.path)), ...(contract.retired ?? []).map(String)];
  if (!ref?.startsWith("origin/") || !contract.files.length || paths.some((p) => !insideProject(p) || /[\r\n]/.test(p))) return false;
  try {
    const held = (f) => objectAt(projectDir, ref, f.path) === "blob" && checkoutSha(projectDir, ref, f.path) === f.sha256;
    return contract.files.every(held) && (contract.retired ?? []).every((p) => objectAt(projectDir, ref, p) === null);
  } catch (err) {
    throw new Error(`cannot read ${ref} to tell whether it holds the tester's contract: ${err.message}`, { cause: err });
  }
}

async function stagedVerdict(projectDir) {
  const staged = git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--cached"]);
  return staged.trim() ? loadVerdict(projectDir, diffHash(staged)) : null;
}

/**
 * The paths of the work beyond the staged diff: edits left unstaged and untracked files. The tester's files at their
 * recorded hash are kj's record, not unreviewed work, unless the staged diff holds another version of them.
 */
function unreviewedPaths(projectDir, contract, driftedFiles) {
  const drifted = new Set(driftedFiles);
  const recorded = new Set([...(contract?.files ?? []).map((f) => f.path), ...(contract?.retired ?? [])].filter((p) => !drifted.has(p)));
  const staged = new Set(stagedPaths(projectDir));
  return withoutPendingSeal(projectDir, unstagedPaths(projectDir)).filter((p) => staged.has(p) || !recorded.has(p));
}

/**
 * The card's state read from what kj recorded in projectDir and, for its task type, from the board that holds the card
 * (HU-6014): it writes only the local copy of a shared board it reads (team-board-cache.js). The PR state comes from the caller.
 */
export async function cardState({ projectDir, cardId, base = "main", pr = null }) {
  const branch = await branchOf(projectDir);
  const loop = branch ? currentLoop(await reviewRecords(projectDir), { branch }) : [];
  const recorded = readContract(projectDir, cardId);
  // HU-6159: the contract of a PR the base already holds is done; the card's next branch starts without it.
  const contract = recorded && heldByBase(projectDir, countingRef(projectDir, base), recorded) ? null : recorded;
  const driftedFiles = contract ? contractDrift(projectDir, contract) : [];
  // HU-6213: the seal-only files kj harden wrote and nobody committed are the installation's, not the card's.
  const changedFiles = withoutPendingSeal(projectDir, treeChanges(projectDir, "HEAD").map((c) => c.path));
  const commitsAhead = commitsAheadOf(projectDir, base);
  // The task type only judges a changed tree with a tester contract: the board is read for that alone.
  const taskType = contract && changedFiles.length ? await taskTypeOf(projectDir, cardId) : null;
  const judged = judgedOnContract(contract, taskType);
  const renamedPaths = judged ? renamedAwayPaths(projectDir, base, contract) : [];
  const unreviewedFiles = unreviewedPaths(projectDir, contract, driftedFiles);
  return deriveCardState({
    contract,
    driftedFiles,
    changedFiles,
    branchFiles: judged && commitsAhead > 0 ? branchPaths(projectDir, base) : changedFiles,
    renamedPaths,
    skeletonPaths: contract ? intactSkeleton(projectDir, contract) : [],
    unreviewedFiles,
    splitting: await cardSplitting(projectDir, unreviewedFiles, cardId),
    verdict: await stagedVerdict(projectDir),
    rejections: loop.length,
    commitsAhead,
    ownCommitsSinceRound: ownCommitsSince(projectDir, contract?.head),
    pr,
    taskType,
  });
}
