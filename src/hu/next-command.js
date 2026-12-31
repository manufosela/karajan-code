// HU-5829: `kj next --card <id>` says where a card is and the one command that comes next. Pure: it reads the state
// card-flow.js derives, starts no agent and changes nothing.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { listAdrs as readAdrs } from "../environment/adr.js";
import { listHandoffs as readHandoffs } from "../harden/handoff.js";
import { rejectedReview } from "../review/retry-findings.js";
import { contractDrift, readContract } from "../test/contract.js";
import { samePath } from "../utils/main-checkout.js";
import { askThrowing, branchPullRequest } from "./branch-pr.js";
import { nextStep } from "./card-flow.js";

const needPr = (pr) => {
  if (!pr?.number) throw new Error("the merge step needs the PR number: gh pr view found none");
  return pr.number;
};

/** Per step: the literal command for the card (the PR, when the step is about it). */
export const STEP_COMMANDS = Object.freeze({
  test: (id) => `kj test --card ${id}`,
  test_retry: (id) => `kj test --card ${id} --retry`,
  skeleton: (id) => `kj code --card ${id} --skeleton`,
  code: (id) => `kj code --card ${id} --brief`,
  code_retry: (id) => `kj code --card ${id} --brief --retry`,
  review: () => "kj review --staged",
  solomon: () => "kj solomon --position-file <file>",
  commit: (id) => `kj commit --card ${id}`,
  pr: (id) => `kj pr --card ${id}`,
  merge: (id, pr) => `gh pr merge ${needPr(pr)} --merge`,
});

/** The steps whose command rests on the PR of the branch: none of them is proposed while its state is unknown. */
const PR_STEPS = new Set(["pr", "merge"]);

/** What goes with a step's command: a command to run first, one to run after it, a condition to wait for. */
export const STEP_NOTES = Object.freeze({
  merge: { when: "once CI is green" },
});

const ESCAPED_QUOTE = String.raw`'\''`;
const quote = (path) => `'${path.replaceAll("'", ESCAPED_QUOTE)}'`;

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u; // control, format (bidi, zero-width) and line-separator characters
const hexEscape = (byte) => String.raw`\x${byte.toString(16).padStart(2, "0")}`;
/** HU-6257: a path with any of them goes as $'...' with each of its bytes escaped (the command names the exact file, the terminal gets no raw character); any other, as quote. */
export const printableQuote = (path) => (UNPRINTABLE.test(path) ? `$'${Array.from(new TextEncoder().encode(path), hexEscape).join("")}'` : quote(path));

/** kj review --staged reads only the index: the paths outside it are staged by name first, literally (no glob, no :(magic)), never all at once. */
// HU-6282: a card being split reviews its staged part alone, and the paths outside wait for the next commit.
const stageNote = (step, outside, waiting) => {
  if (step !== "review") return {};
  if (waiting?.length) return { waiting };
  return outside.length ? { before: `git --literal-pathspecs add -- ${outside.map(quote).join(" ")}` } : {};
};

/**
 * The retry kj test --retry accepts: drifted tests take the plain retry, which shows the tester what changed (HU-6158); an
 * unverified red takes the rejected review's findings on the tester's files or, with none, a task file saying why.
 */
function testRetry(cardId, { drifted, findings }) {
  const retry = STEP_COMMANDS.test_retry(cardId);
  const withTask = (before) => ({ command: `${retry} --task-file <file>`, before });
  if (drifted.length) return { command: retry }; // HU-6158: nothing to restore first
  return findings > 0 ? { command: retry } : withTask("write in <file> why the red check could not be verified, for the tester");
}

/** HU-6262: the coder takes the new tests of a committed card; a red kj could not verify is shown failing first. Null in any other state. */
const redAgainStep = (state, cardId, unverified) => (state !== "red_again" ? null : {
  command: `kj code --card ${cardId}`,
  ...(unverified && { before: "run the tester's new tests and see them fail: kj could not verify their red" }),
});

/**
 * The next step from a state with its command. When the user has a turn pending: the turn and no command. When the
 * step rests on a PR whose state could not be read (prUnknown): no step and no command, the PR could be open or merged.
 */
export function describeNext(state, cardId, { pr = null, user = null, prUnknown = false, base = null, tester = null, outside = [], waiting = null, alreadyMet = false, redUnverified = false } = {}) {
  // tests_written with a tester contract (its red unverified or its tests drifted): kj test --retry works on that contract.
  const retrying = state === "tests_written" && tester !== null;
  // HU-6134: a red unverified as the tester's files do not build is made verifiable by the skeleton, not by the tester.
  const skeleton = retrying && tester.unbuilt === true && !tester.drifted?.length && !tester.findings;
  const step = skeleton ? "skeleton" : retrying ? "test_retry" : nextStep(state);
  if (!step) return { state, step: null, actor: null, command: null, user: null };
  if (user) return { state, step, actor: "user", command: null, user };
  if (prUnknown && PR_STEPS.has(step)) return { state, step: null, actor: null, command: null, user: null, prUnknown: true };
  const build = STEP_COMMANDS[step];
  if (!build) throw new Error(`no command is defined for the step ${step}`);
  const built = retrying && !skeleton ? testRetry(cardId, tester) : redAgainStep(state, cardId, redUnverified) ?? { command: build(cardId, pr, base), ...STEP_NOTES[step], ...stageNote(step, outside, waiting) };
  return { state, step, actor: "agent", user: null, ...built, ...(alreadyMet && { alternative: alreadyMetCommand(cardId) }) };
}

/** HU-6236: the second way out of a card whose tests pass on the code from the start: close it as already done, with its reason. */
export const alreadyMetCommand = (cardId) => `kj hu move ${cardId} done --already-met "<reason>"`;
export const alternativeNote = (alternative) => `or, as the code already meets the card's criteria: ${alternative}`;
export const alreadyMetOf = (projectDir, cardId, state, read = readContract) => state === "code_written" && read(projectDir, cardId)?.greenFromStart === true;

/**
 * What kj test --retry finds in the card's tester contract: null with none; else the files that drifted from it and,
 * when none did, how many findings the last rejected review left on its tests (null: not read). Reads only.
 */
export async function testerContract(projectDir, cardId, { read = readContract, drift = contractDrift, review = rejectedReview } = {}) {
  const contract = read(projectDir, cardId);
  if (!contract) return null;
  const drifted = drift(projectDir, contract);
  if (drifted.length) return { drifted, findings: null };
  const rejected = await review({ projectDir, files: contract.files.map((f) => f.path), optional: true });
  const unbuilt = contract.red === "unverified" && contract.unbuilt === true; // HU-6134: kj test saw the tests not build
  return { drifted, findings: rejected ? rejected.count : 0, ...(unbuilt && { unbuilt }) };
}

// The store is shared by every worktree: only a blocking handoff registered from this one stops the card.
const stopsHere = (projectDir) => (h) => h.blocking === true && typeof h.cwd === "string" && samePath(h.cwd, projectDir);

const namesAdr = (cardText, number) => cardText === null || [...cardText.matchAll(/\bADR[\s-]?(\d+)\b/gi)].some((named) => Number(named[1]) === Number(number));

/** The first proposed ADR the card names; the card is read only when some ADR is proposed (its board may be a remote one). */
async function namedProposal(adrs, readCardText) {
  const proposed = adrs.filter((a) => a.status === "proposed");
  if (!proposed.length) return null;
  const cardText = await readCardText();
  return proposed.find((a) => namesAdr(cardText, a.number)) ?? null;
}

/**
 * What waits on the user. `user` is their turn on the card: a pending blocking handoff of this worktree, else a
 * proposed ADR the card names (HU-6366; any proposed one when `readCardText` gives null, a card kj cannot read), else null.
 * `pendingHandoffs` are the other pending handoffs: they wait apart and do not stop the card.
 */
export async function userTurn(projectDir, { listHandoffs = readHandoffs, listAdrs = readAdrs, readCardText = async () => null } = {}) {
  const pending = (await listHandoffs({ projectDir })).filter((h) => h.status === "pending");
  const handoff = pending.find(stopsHere(projectDir));
  const pendingHandoffs = pending.filter((h) => h !== handoff).map(({ id, command }) => ({ id, command }));
  if (handoff) {
    const why = handoff.why ?? handoff.denial?.why ?? "a command only you can run";
    return { user: { kind: "handoff", ref: handoff.command, why }, pendingHandoffs };
  }
  const adr = await namedProposal(await listAdrs(projectDir), readCardText);
  const user = adr ? { kind: "adr", ref: `ADR ${String(adr.number).padStart(4, "0")}`, why: adr.title } : null;
  return { user, pendingHandoffs };
}

export const ghRun = (cwd, env = {}) => async (args) => (await promisify(execFile)("gh", args, { cwd, env: { ...process.env, ...env } })).stdout;

// gh's own words (stderr) name the error; without them (gh missing, an answer that is not JSON), the error's message.
const errorOf = (error) => String(error.stderr?.trim() ? error.stderr : error.message).trim().split("\n")[0];

/**
 * The PR of the current branch from `gh pr view`, the one opened from that branch (HU-6159, branch-pr.js). Only gh's "no pull requests found" is no PR: any other failure
 * (network, auth, an answer that does not parse) leaves the PR UNKNOWN, pr null with a warning that names the error.
 */
export async function readPrState(projectDir, run = ghRun(projectDir)) {
  try {
    const found = await branchPullRequest({ projectDir, fields: ["state", "number"], ask: askThrowing(run) });
    const known = { OPEN: "open", MERGED: "merged" }[found?.state];
    return { pr: known ? { state: known, number: found.number } : null, warning: null };
  } catch (error) {
    return { pr: null, warning: `could not read the PR state (${errorOf(error)})` };
  }
}

/** The `next:` line: the agent's command, the user's turn, a step the unknown PR hides, or nothing once merged. */
function nextLine({ actor, command, user, when, prUnknown }) {
  if (actor === "agent") return when ? `${command} (${when})` : command;
  if (actor === "user") return `yours, not the agent's (${user.kind} ${user.ref}): ${user.why}`;
  if (prUnknown) return "unknown, it depends on the PR, whose state could not be read";
  return "nothing, the card is merged";
}

/** HU-6282: the note naming the files that wait for the next commit of a card being split. */
export const waitingNote = (waiting) => `waiting for the next commit: ${waiting.map(printableQuote).join(" ")}`;

/** The terminal text: the state, what comes next, the handoffs that wait apart and a warning when there is one. */
export function formatNext({ card, state, before, after, alternative = null, waiting = null, pendingHandoffs = [], warning = null, ...next }) {
  const lines = [`${card}: ${state}`];
  if (before) lines.push(`first: ${before}`);
  lines.push(`next: ${nextLine(next)}`);
  if (waiting?.length) lines.push(waitingNote(waiting));
  if (alternative) lines.push(alternativeNote(alternative));
  if (after) lines.push(`then: ${after}`);
  if (pendingHandoffs.length) lines.push(`pending for you: ${pendingHandoffs.map((h) => h.command).join("; ")}`);
  if (warning) lines.push(`warning: ${warning}`);
  return lines.join("\n");
}

/** The --json result: the state, the step, its command and notes, the user's turn, the handoffs apart, the warning. */
export const nextJson = ({ card, state, step, command, before = null, after = null, when = null, user, pendingHandoffs = [], warning = null }) =>
  ({ card, state, next: step, command, before, after, when, user, pendingHandoffs, warning });
