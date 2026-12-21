// HU-5828 (ADR 0087): the card's flow is one table of states and legal steps. Its state is computed from what kj
// already records (the tester's contract, the verdict store, the review events and git), never stored apart.
import { execFileSync } from "node:child_process";
import { contractDrift, readContract } from "../test/contract.js";
import { stagedPaths, treeChanges, unstagedPaths } from "../usage/tree-lines.js";
import { diffHash, isSolomonApproval, loadVerdict } from "../review/verdict-store.js";
import { SOLOMON_AFTER_REJECTIONS, branchOf, currentLoop } from "../review/correction-rounds.js";
import { reviewRecords } from "../review/review-events.js";

export const CARD_STATES = Object.freeze([
  "new", "tests_written", "red_checked", "code_written", "rejected_1", "rejected_2", "rejected_3",
  "settled_by_solomon", "approved", "committed", "pr_open", "merged",
]);

export const CARD_STEPS = Object.freeze(["test", "test_retry", "code", "code_retry", "review", "solomon", "commit", "pr", "merge"]);

const row = (next, legal = next ? [next] : []) => Object.freeze({ next, legal: Object.freeze(legal) });
const OPEN_REJECTION = row("code_retry", ["code_retry", "test_retry", "solomon"]);

/** Per state: the step kj expects next and every step that is legal from it. */
export const TRANSITIONS = Object.freeze({
  new: row("test"),
  // HU-5830: kj next proposes test_retry for a card with a tester contract (its red unverified or its tests drifted).
  tests_written: row("test", ["test", "test_retry"]),
  red_checked: row("code"),
  // HU-5830: retries over the coder's tree (HU-5466) and a pair design review (HU-5521) keep their own preconditions.
  code_written: row("review", ["review", "code_retry", "test_retry"]),
  rejected_1: OPEN_REJECTION,
  rejected_2: OPEN_REJECTION,
  rejected_3: row("solomon"),
  settled_by_solomon: row("commit"),
  approved: row("commit"),
  committed: row("pr", ["code", "pr"]),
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

function dirtyState({ contract, driftedFiles, changedFiles, unreviewedFiles, verdict, rejections, commitsAhead }) {
  // The verdict is of the staged diff: work beyond it is work no review saw, so the verdict does not hold.
  if (verdict && !unreviewedFiles.length) return verdictState(verdict, rejections);
  if (rejections >= SOLOMON_AFTER_REJECTIONS) return "rejected_3";
  const tests = new Set((contract?.files ?? []).map((f) => f.path));
  const codeChanged = changedFiles.some((file) => !tests.has(file));
  return codeChanged || commitsAhead > 0 || !contract ? "code_written" : contractState(contract, driftedFiles);
}

/**
 * The card's state from its recorded evidence: the test contract and its drifted files, the files changed in the tree
 * (kj's own state aside), the files of that work beyond the staged diff (unreviewedFiles), the verdict of the staged
 * diff, the rejections in the branch's open review loop, the commits ahead of base and the PR.
 */
export function deriveCardState({
  contract = null, driftedFiles = [], changedFiles = [], unreviewedFiles = [], verdict = null, rejections = 0, commitsAhead = 0, pr = null,
} = {}) {
  if (pr?.state === "merged") return "merged";
  if (changedFiles.length) {
    return dirtyState({ contract, driftedFiles, changedFiles, unreviewedFiles, verdict, rejections, commitsAhead });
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

function commitsAheadOf(projectDir, base) {
  const ref = countingRef(projectDir, base);
  if (!ref) throw new Error(`base branch ${base} not found: cannot tell what the card committed`);
  return Number(git(projectDir, ["rev-list", "--count", `${ref}..HEAD`]).trim());
}

async function stagedVerdict(projectDir) {
  const staged = git(projectDir, ["diff", "--cached"]);
  return staged.trim() ? loadVerdict(projectDir, diffHash(staged)) : null;
}

/**
 * The paths of the work beyond the staged diff: edits left unstaged and untracked files. The tester's files at their
 * recorded hash are kj's record, not unreviewed work, unless the staged diff holds another version of them.
 */
function unreviewedPaths(projectDir, contract, driftedFiles) {
  const drifted = new Set(driftedFiles);
  const recorded = new Set((contract?.files ?? []).map((f) => f.path).filter((p) => !drifted.has(p)));
  const staged = new Set(stagedPaths(projectDir));
  return unstagedPaths(projectDir).filter((p) => staged.has(p) || !recorded.has(p));
}

/** The card's state read from what kj recorded in projectDir; reads only, writes nothing. The PR state comes from the caller. */
export async function cardState({ projectDir, cardId, base = "main", pr = null }) {
  const branch = await branchOf(projectDir);
  const loop = branch ? currentLoop(await reviewRecords(projectDir), { branch }) : [];
  const contract = readContract(projectDir, cardId);
  const driftedFiles = contract ? contractDrift(projectDir, contract) : [];
  return deriveCardState({
    contract,
    driftedFiles,
    changedFiles: treeChanges(projectDir, "HEAD").map((c) => c.path),
    unreviewedFiles: unreviewedPaths(projectDir, contract, driftedFiles),
    verdict: await stagedVerdict(projectDir),
    rejections: loop.length,
    commitsAhead: commitsAheadOf(projectDir, base),
    pr,
  });
}
