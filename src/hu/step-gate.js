// HU-5830 (ADR 0087): kj test and kj code take only a step that is legal from the card's state. A refusal names the
// command kj next would print for that state (describeNext), so the two never disagree. Reads only, starts no agent.
import { execFileSync } from "node:child_process";
import { baseBranchSource } from "../config/base-branch.js";
import { unstagedPaths } from "../usage/tree-lines.js";
import { contractDrift, readContract } from "../test/contract.js";
import { withoutPendingSeal } from "../harden/pending-seal.js";
import { cardState, checkTransition, countingRef } from "./card-flow.js";
import { alreadyMetOf, alternativeNote, describeNext, readPrState, testerContract, waitingNote } from "./next-command.js";
import { splitWaiting } from "./card-split.js";
import { CYCLE_COMMANDS } from "./card-cycle.js";
import { readCardEvents } from "./card-events.js";
import { rangeVerdict } from "../review/retry-findings.js";
import { cardBranch } from "./card-branch.js";

// The steps that write the card's work: the review and Solomon judge the branch's own card, whatever the branch.
const BRANCH_STEPS = new Set(["test", "test_retry", "code", "code_retry", "commit", "pr"]);

const git = (projectDir, args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (projectDir, args) => { try { return git(projectDir, args); } catch { return null; } };
// HU-5895: a base is here when the local branch or origin/<base> is (the card counts from the latter when it exists).
const refExists = (projectDir, ref) => countingRef(projectDir, ref) !== null;

// No remote, no PR: there is nothing gh could find, so the card's PR is known to be none.
const hasRemote = (projectDir) => git(projectDir, ["remote"]) !== "";

/**
 * The branch the card's commits count from: --base, else as kj resolves it (lane base, base_branch, origin/HEAD). Only
 * a base nobody chose, in a repo without remotes, falls back to the repo's default branch (master on a runner without
 * init.defaultBranch): a chosen one that is not here refuses. `ref` is null when the branch is not here; `name` is the
 * branch the refusal names.
 */
export function gateBase({ projectDir, base, config = null }) {
  if (base) return { ref: refExists(projectDir, base) ? base : null, name: base };
  const { branch, source } = baseBranchSource({ config, projectDir });
  const ownDefault = source === "default" && !hasRemote(projectDir);
  const candidates = ownDefault ? [branch, tryGit(projectDir, ["var", "GIT_DEFAULT_BRANCH"]), "master"] : [branch];
  return { ref: candidates.find((c) => c && refExists(projectDir, c)) ?? null, name: branch };
}

const baseRefusal = (cardId, step, name) => ({
  legal: false, state: null, step,
  reason: `${cardId}: cannot tell whether ${step} is legal, base branch ${name} not found: pass --base <branch> or set base_branch in the kj config`,
});

export async function prOf(projectDir, readPr) {
  if (!hasRemote(projectDir)) return { pr: null, warning: null };
  return readPr(projectDir);
}

/** The command kj next prints for the state, with what goes first and the condition it waits for. */
export async function nextOf(projectDir, cardId, state, { pr, base, warning }) {
  const tester = state === "tests_written" ? await testerContract(projectDir, cardId) : null;
  const outside = state === "code_written" ? withoutPendingSeal(projectDir, unstagedPaths(projectDir)) : []; // HU-6213
  const alreadyMet = alreadyMetOf(projectDir, cardId, state); // HU-6236
  const redUnverified = state === "red_again" && readContract(projectDir, cardId)?.red === "unverified"; // HU-6262
  const waiting = await splitWaiting(projectDir, state, outside, cardId); // HU-6282
  const { command, before, when, alternative } = describeNext(state, cardId, { pr, base, tester, outside, waiting, alreadyMet, redUnverified, prUnknown: Boolean(warning) });
  const run = command && (when ? `${command} (${when})` : command);
  return [before && `first: ${before}`, run && `next: ${run}`, waiting && waitingNote(waiting), alternative && alternativeNote(alternative), warning && `warning: ${warning}`].filter(Boolean);
}

// ADR 0090: when Solomon rules for the coder on a disputed test, the cycle launches the tester's retry from red_checked,
// where the table has no such hop. The card's last event, a hop that did not stop and named that exact command, allows it.
function cycleLaunchedTestRetry(projectDir, cardId) {
  const last = readCardEvents(projectDir, cardId).at(-1);
  if (!last || last.stop || typeof last.next !== "string") return false;
  const command = CYCLE_COMMANDS.test_retry(cardId);
  if (last.next === command) return true;
  const base = last.next.startsWith(`${command} --base `) ? last.next.slice(`${command} --base `.length) : "";
  return base !== "" && !/\s/.test(base);
}

// HU-6134: the skeleton makes an unverified red verifiable, so it needs one: the tester's tests as kj recorded them, their red unverified.
function skeletonRule(projectDir, cardId, check) {
  if (!check.legal || check.step !== "skeleton") return check;
  const contract = readContract(projectDir, cardId);
  if (contract?.red === "unverified" && !contractDrift(projectDir, contract).length) return check;
  return { ...check, legal: false, reason: `skeleton is not legal from ${check.state}: it needs the tester's tests as kj recorded them, their red unverified` };
}

// HU-5937 (ADR 0090): on a committed card, whose table has no code retry, the rejection kj pr's review of a committed range recorded allows one.
async function rejectedCommittedRange(projectDir, { state, step, range }) {
  if (state !== "committed" || step !== "code_retry" || range === null) return false;
  return (await rangeVerdict({ projectDir, range })).verdict?.verdict === "rejected";
}

/**
 * Whether `step` is legal for the card now. The PR is read first, as kj next does: a merged one leaves no step. A read
 * that fails refuses with its error on a committed card, whose legal steps depend on the PR; on any other card the
 * step goes on and the result carries the warning, for the caller to print. Base: see gateBase; one not here refuses.
 * `range` is the committed range a retry works from (kj code --retry --range), null for none.
 */
export async function assertStep({ projectDir, cardId, step, base, config = null, readPr = readPrState, range = null, branchOnly = false }) {
  // HU-6251: before anything else, a step that works the card runs only in the card's own branch.
  const foreign = BRANCH_STEPS.has(step) ? await cardBranch({ projectDir, cardId, config: config ?? {}, base }) : null;
  if (foreign) return { legal: false, state: null, step, reason: `${cardId}: ${foreign.reason}`, foreignBranch: foreign };
  if (branchOnly) return { legal: true, state: null, step }; // HU-6251: a caller that only needs the branch answer reads nothing else (no base, no PR, no state)
  const { ref: resolvedBase, name } = gateBase({ projectDir, base, config });
  if (!resolvedBase) return baseRefusal(cardId, step, name);
  const { pr, warning } = await prOf(projectDir, readPr);
  const state = await cardState({ projectDir, cardId, base: resolvedBase, pr });
  if (warning && state === "committed") return { legal: false, state, step, reason: `${cardId}: cannot tell whether ${step} is legal, ${warning}` };
  const check = skeletonRule(projectDir, cardId, checkTransition(state, step));
  if (check.legal) return warning ? { ...check, warning } : check;
  if (state === "red_checked" && step === "test_retry" && cycleLaunchedTestRetry(projectDir, cardId)) {
    return { legal: true, state, step, next: step, ...(warning ? { warning } : {}) };
  }
  if (await rejectedCommittedRange(projectDir, { state, step, range })) return { legal: true, state, step, next: step }; // committed: an unread PR refused above
  // HU-6159: a card split into several PRs goes on after its merged one in a branch of its own.
  const lines = state === "merged" ? [`more work for the card goes on a new branch from ${resolvedBase}`] : await nextOf(projectDir, cardId, state, { pr, base: resolvedBase, warning });
  return { ...check, reason: [`${cardId}: ${check.reason}`, ...lines].join("\n") };
}
