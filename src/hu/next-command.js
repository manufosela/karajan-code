// HU-5829: `kj next --card <id>` says where a card is and the one command that comes next. Pure: it reads the state
// card-flow.js derives, starts no agent and changes nothing.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { shellQuote } from "../docs/index-first.js";
import { listAdrs as readAdrs } from "../environment/adr.js";
import { listHandoffs as readHandoffs } from "../harden/handoff.js";
import { rejectedReview } from "../review/retry-findings.js";
import { contractDrift, readContract } from "../test/contract.js";
import { samePath } from "../utils/main-checkout.js";
import { nextStep } from "./card-flow.js";

const needPr = (pr) => {
  if (!pr?.number) throw new Error("the merge step needs the PR number: gh pr view found none");
  return pr.number;
};

const needBase = (base) => {
  if (!base) throw new Error("the pr step needs the base branch kj next resolved");
  return base;
};

/** Per step: the literal command for the card (the PR and the resolved base, when the step is about them). */
export const STEP_COMMANDS = Object.freeze({
  test: (id) => `kj test --card ${id}`,
  test_retry: (id) => `kj test --card ${id} --retry`,
  code: (id) => `kj code --card ${id} --brief`,
  code_retry: (id) => `kj code --card ${id} --brief --retry`,
  review: () => "kj review --staged",
  solomon: () => "kj solomon --position-file <file>",
  commit: () => "git commit",
  pr: (id, pr, base) => `gh pr create --fill --base ${needBase(base)}`,
  merge: (id, pr) => `gh pr merge ${needPr(pr)} --merge`,
});

/** The steps whose command rests on the PR of the branch: none of them is proposed while its state is unknown. */
const PR_STEPS = new Set(["pr", "merge"]);

/** What goes with a step's command: a command to run first, one to run after it, a condition to wait for. */
export const STEP_NOTES = Object.freeze({
  commit: { before: "npx commitlint --edit <file>" },
  pr: { after: "kj review --publish-pr <n>" },
  merge: { when: "once CI is green" },
});

const ESCAPED_QUOTE = String.raw`'\''`;
const quote = (path) => `'${path.replaceAll("'", ESCAPED_QUOTE)}'`;

/** kj review --staged reads only the index: the paths outside it are staged by name first, literally (no glob, no :(magic)), never all at once. */
const stageNote = (step, outside) => (step === "review" && outside.length ? { before: `git --literal-pathspecs add -- ${outside.map(quote).join(" ")}` } : {});

/**
 * The retry kj test --retry accepts: on the tests as kj recorded them, so drifted ones are restored first and it takes a task
 * file; an unverified red takes the rejected review's findings on the tester's files or, with none, a task file saying why.
 */
function testRetry(cardId, { drifted, findings }) {
  const retry = STEP_COMMANDS.test_retry(cardId);
  const withTask = (before) => ({ command: `${retry} --task-file <file>`, before });
  if (drifted.length) return withTask(`restore the tester's tests as kj recorded them: ${drifted.join(", ")}`);
  return findings > 0 ? { command: retry } : withTask("write in <file> why the red check could not be verified, for the tester");
}

const baseArg = (base) => (base ? ` --base ${shellQuote(base)}` : "");
/** HU-5833: the user's exception for a step the table refuses in a case it does not cover; never the agent's command. With kj next's
 * explicit --base, read against that branch; typed in the person's own terminal, so a value the shell would split goes quoted. */
export const stepExceptTurn = (cardId, { step = null, why, base = null }) => ({ kind: "exception",
  ref: `kj step-except --card ${shellQuote(cardId)} --step ${step ?? "<step>"} --why "<reason>"${baseArg(base)}`,
  why: `the card's table does not cover this case (${why}): only you can let the step run once, signed on your phone` });

/**
 * The next step from a state with its command. When the user has a turn pending: the turn and no command. When the
 * step rests on a PR whose state could not be read (prUnknown): no step and no command, the PR could be open or merged.
 * `blocked` ({step?, why, base?}): the card is stopped by a case the table does not cover, the user's kj step-except comes next.
 */
export function describeNext(state, cardId, { pr = null, user = null, prUnknown = false, base = null, tester = null, outside = [], blocked = null } = {}) {
  if (blocked) return { state, step: blocked.step ?? null, actor: "user", command: null, user: stepExceptTurn(cardId, blocked) };
  // tests_written with a tester contract (its red unverified or its tests drifted): kj test --retry works on that contract.
  const retrying = state === "tests_written" && tester !== null;
  const step = retrying ? "test_retry" : nextStep(state);
  if (!step) return { state, step: null, actor: null, command: null, user: null };
  if (user) return { state, step, actor: "user", command: null, user };
  if (prUnknown && PR_STEPS.has(step)) return { state, step: null, actor: null, command: null, user: null, prUnknown: true };
  const build = STEP_COMMANDS[step];
  if (!build) throw new Error(`no command is defined for the step ${step}`);
  const built = retrying ? testRetry(cardId, tester) : { command: build(cardId, pr, base), ...STEP_NOTES[step], ...stageNote(step, outside) };
  return { state, step, actor: "agent", user: null, ...built };
}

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
  return { drifted, findings: rejected ? rejected.count : 0 };
}

// The store is shared by every worktree: only a blocking handoff registered from this one stops the card.
const stopsHere = (projectDir) => (h) => h.blocking === true && typeof h.cwd === "string" && samePath(h.cwd, projectDir);

/**
 * What waits on the user. `user` is their turn on the card: a pending blocking handoff of this worktree, else a
 * proposed ADR, else null. `pendingHandoffs` are the other pending handoffs: they wait apart and do not stop the card.
 */
export async function userTurn(projectDir, { listHandoffs = readHandoffs, listAdrs = readAdrs } = {}) {
  const pending = (await listHandoffs({ projectDir })).filter((h) => h.status === "pending");
  const handoff = pending.find(stopsHere(projectDir));
  const pendingHandoffs = pending.filter((h) => h !== handoff).map(({ id, command }) => ({ id, command }));
  if (handoff) {
    const why = handoff.why ?? handoff.denial?.why ?? "a command only you can run";
    return { user: { kind: "handoff", ref: handoff.command, why }, pendingHandoffs };
  }
  const adr = (await listAdrs(projectDir)).find((a) => a.status === "proposed");
  const user = adr ? { kind: "adr", ref: `ADR ${String(adr.number).padStart(4, "0")}`, why: adr.title } : null;
  return { user, pendingHandoffs };
}

export const ghRun = (cwd) => async (args) => (await promisify(execFile)("gh", args, { cwd })).stdout;

// gh's own words (stderr) name the error; without them (gh missing, an answer that is not JSON), the error's message.
const errorOf = (error) => String(error.stderr?.trim() ? error.stderr : error.message).trim().split("\n")[0];

/**
 * The PR of the current branch from `gh pr view`. Only gh's "no pull requests found" is no PR: any other failure
 * (network, auth, an answer that does not parse) leaves the PR UNKNOWN, pr null with a warning that names the error.
 */
export async function readPrState(projectDir, run = ghRun(projectDir)) {
  try {
    const { state, number } = JSON.parse(await run(["pr", "view", "--json", "state,number"]));
    const known = { OPEN: "open", MERGED: "merged" }[state];
    return { pr: known ? { state: known, number } : null, warning: null };
  } catch (error) {
    if (/no pull requests? found/i.test(error.stderr ?? "")) return { pr: null, warning: null };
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

/** The terminal text: the state, what comes next, the handoffs that wait apart and a warning when there is one. */
export function formatNext({ card, state, before, after, pendingHandoffs = [], warning = null, ...next }) {
  const lines = [`${card}: ${state}`];
  if (before) lines.push(`first: ${before}`);
  lines.push(`next: ${nextLine(next)}`);
  if (after) lines.push(`then: ${after}`);
  if (pendingHandoffs.length) lines.push(`pending for you: ${pendingHandoffs.map((h) => h.command).join("; ")}`);
  if (warning) lines.push(`warning: ${warning}`);
  return lines.join("\n");
}

/** The --json result: the state, the step, its command and notes, the user's turn, the handoffs apart, the warning. */
export const nextJson = ({ card, state, step, command, before = null, after = null, when = null, user, pendingHandoffs = [], warning = null }) =>
  ({ card, state, next: step, command, before, after, when, user, pendingHandoffs, warning });
