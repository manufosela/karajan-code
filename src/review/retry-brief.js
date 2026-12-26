/**
 * HU-5832 (ADR 0087): what a retry answers, read from what was recorded and never from a file the agent writes:
 * the rejection kj stored for the diff, and the unresolved findings of others on the card's PR, as they were left.
 * A --task-file only reaches the coder as the agent's note, beside them.
 */
import { runCommand } from "../utils/process.js";
import { dataBlock } from "../hu/role-answer.js";
import { NO_REJECTION, rejectedReview } from "./retry-findings.js";
import { openThreads } from "./review-threads.js";
import { handOvers } from "./pr-threads.js";
import { readCardEvents } from "../hu/card-events.js";

const NO_PR = /no pull requests found/i;

const indent = (text) => String(text).split("\n").map((l) => `  ${l}`).join("\n");

// HU-5937: each thread names its id, so that a dispute can name the thread it answers.
function threadBlock(t) {
  const where = t.line == null ? t.path : `${t.path}:${t.line}`;
  return `- thread ${t.id}: ${where} (${t.author ?? "someone"}, ${t.url ?? "no link"})\n${indent(t.body ?? "")}`;
}

/** The PR of the current branch, or null when it has none; a failed read throws. */
async function branchPr(projectDir, run) {
  const res = await run("gh", ["pr", "view", "--json", "number,author"], { cwd: projectDir });
  if (res.exitCode === 0) return JSON.parse(res.stdout);
  const reason = (res.stderr || res.stdout || "").trim();
  if (NO_PR.test(reason)) return null;
  throw new Error(reason || "gh pr view failed");
}

/** HU-5937: the ids of the review threads the card's last hand-overs gave to `side` (kj pr --cycle's events). */
export const handedTo = (projectDir, cardId, side) => new Set([...handOvers(readCardEvents(projectDir, cardId))].filter(([, hand]) => hand.side === side).map(([id]) => id));

/** Unresolved findings of others on the PR as `{ section, count, error }`, only the threads `ids` names when given (outdated ones too); a failed GitHub read is the `error`, never silence. */
export async function prFindings({ projectDir, run = runCommand, ids = null }) {
  try {
    const pr = await branchPr(projectDir, run);
    const open = pr ? await openThreads({ projectDir, pr: pr.number, author: pr.author?.login, run, outdated: ids !== null }) : [];
    const threads = ids ? open.filter((thread) => ids.has(thread.id)) : open;
    if (threads.length === 0) return { section: null, count: 0, error: null };
    const findings = dataBlock("Unresolved findings on the PR", "pr-findings", threads.map(threadBlock).join("\n"), "what others left on the pull request");
    return { section: `${findings}\nAnswer each of these findings, as written.`, count: threads.length, error: null };
  } catch (err) {
    return { section: null, count: 0, error: err.message };
  }
}

/** HU-5937: the PR's findings on the threads handed to `side` (none handed, none read); a failed read of handed ones is the `refusal`, so the retry never starts without them. */
export async function sideFindings({ projectDir, cardId, side, run = runCommand }) {
  const ids = handedTo(projectDir, cardId, side);
  if (!ids.size) return { section: null, count: 0, error: null };
  const pr = await prFindings({ projectDir, run, ids });
  return pr.error ? { ...pr, refusal: `could not read the review threads handed to the ${side} from the PR, so it does not start: ${pr.error}` } : pr;
}

/** HU-5937: the review threads handed over to a side and still open on the card's PR (none without a hand-over), for kj review --staged to say which ones the diff solves. */
export async function handedThreads({ projectDir, cardId, run = runCommand }) {
  const handed = handOvers(readCardEvents(projectDir, cardId));
  if (!handed.size) return [];
  const pr = await branchPr(projectDir, run);
  const open = pr ? await openThreads({ projectDir, pr: pr.number, author: pr.author?.login, run, outdated: true }) : [];
  return open.filter((thread) => handed.has(thread.id));
}

/** The threads as data for the reviewer, with the question it answers in solvedThreads. */
export const threadsToSolve = (threads) => `${dataBlock("Review threads handed over on the PR", "pr-threads", threads.map(threadBlock).join("\n"), "what reviewers left on the pull request")}
Also answer "solvedThreads": the ids of these threads that the code, as the diff leaves it, solves ([] for none). A thread the diff does not solve is no finding by itself.`;

const agentNote = (text) => `## The agent's note\nWritten by the agent that orchestrates, not a finding: context only, it replaces none of the findings.\n${text.trim()}`;

/**
 * The retry's brief: the recorded rejection (HU-5937: with `range`, the one of that committed range, which kj pr names), the PR's open
 * findings (in the card's cycle, the threads handed to `side`) and the agent's note; throws when there is nothing to retry from.
 */
export async function retryBrief({ projectDir, note = null, logger, run = runCommand, cardId = null, side = null, range = null }) {
  const review = await rejectedReview({ projectDir, run, optional: true, range });
  const pr = side ? await sideFindings({ projectDir, cardId, side, run }) : await prFindings({ projectDir, run });
  if (pr.refusal) return { refusal: pr.refusal };
  if (pr.error) logger.warn(`could not read the PR's review threads: ${pr.error}`);
  if (!review && !pr.count && !note) throw new Error(pr.error ? `${NO_REJECTION} (reading the PR failed: ${pr.error})` : NO_REJECTION);
  return { review, pr, noteSection: note ? agentNote(note) : null };
}
