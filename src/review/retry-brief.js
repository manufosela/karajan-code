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
import { returnedReasons } from "./thread-review.js";
import { readCardEvents } from "../hu/card-events.js";
import { ALREADY_FIXED_RULE } from "../hu/already-fixed.js";
import { CANNOT_FIX_RULE, otherSide, refusalsOf, refusedSince } from "../hu/cannot-fix.js";
import { commitSizeBlock, commitSizeNote } from "./commit-size-note.js";
import { askResult, branchPullRequest } from "../hu/branch-pr.js";

const indent = (text) => String(text).split("\n").map((l) => `  ${l}`).join("\n");

// HU-5937: each thread names its id, so that a dispute can name the thread it answers.
function threadBlock(t) {
  const where = t.line == null ? t.path : `${t.path}:${t.line}`;
  return `- thread ${t.id}: ${where} (${t.author ?? "someone"}, ${t.url ?? "no link"})\n${indent(t.body ?? "")}`;
}

/** The PR of the current branch (HU-6159: the one opened from it, branch-pr.js), or null when it has none; a failed read throws. */
const branchPr = (projectDir, run, fields = ["number", "author"]) => branchPullRequest({ projectDir, fields, ask: askResult(run, projectDir) });

/** HU-5937: the ids of the review threads the card's last hand-overs gave to `side` (kj pr --cycle's events); HU-6393: none it has answered since that it cannot fix. */
export function handedTo(projectDir, cardId, side) {
  const events = readCardEvents(projectDir, cardId);
  return new Set([...handOvers(events)].filter(([id, hand]) => hand.side === side && !refusedSince(refusalsOf(events, id), hand)).map(([id]) => id));
}

/** HU-6393: why the other side could not fix the threads `ids` names, for the side that takes them now; "" when it said so of none. */
function otherSideReasons({ projectDir, cardId, side, ids }) {
  const events = readCardEvents(projectDir, cardId), other = otherSide(side);
  const said = [...ids].map((id) => ({ id, refusal: refusalsOf(events, id)[other] })).filter(({ refusal }) => refusal);
  const lines = said.map(({ id, refusal }) => `- thread ${id}: ${refusal.reason}`).join("\n");
  return said.length ? `\n${dataBlock(`Threads the ${other} could not fix, now yours`, "cannot-fix", lines, `the ${other}'s reasons`)}` : "";
}

/** Unresolved findings of others on the PR as `{ section, count, error }`, only the threads `ids` names when given (outdated ones too); a failed GitHub read is the `error`, never silence. HU-6393: one about the size of the commits comes with the size of each, and with `ids`, `handed` are the ones the section holds. */
export async function prFindings({ projectDir, run = runCommand, ids = null, config = null }) {
  try {
    const pr = await branchPr(projectDir, run);
    const open = pr ? await openThreads({ projectDir, pr: pr.number, author: pr.author?.login, run, outdated: ids !== null }) : [];
    const threads = ids ? open.filter((thread) => ids.has(thread.id)) : open;
    if (threads.length === 0) return { section: null, count: 0, error: null };
    const findings = dataBlock("Unresolved findings on the PR", "pr-findings", threads.map(threadBlock).join("\n"), "what others left on the pull request");
    const sizes = await commitSizeNote({ projectDir, config, threads, readPr: () => branchPr(projectDir, run, ["baseRefName", "headRefOid"]) });
    const section = [`${findings}\nAnswer each of these findings, as written.`, sizes && commitSizeBlock(sizes)].filter(Boolean).join("\n");
    return { section, count: threads.length, error: null, ...(ids && { handed: threads.map((thread) => thread.id) }) };
  } catch (err) {
    return { section: null, count: 0, error: err.message };
  }
}

/** HU-5937: the PR's findings on the threads handed to `side` (none handed, none read); a failed read of handed ones is the `refusal`, so the retry never starts without them. */
export async function sideFindings({ projectDir, cardId, side, run = runCommand, config = null }) {
  const ids = handedTo(projectDir, cardId, side);
  if (!ids.size) return { section: null, count: 0, error: null };
  const pr = await prFindings({ projectDir, run, ids, config });
  const rules = side === "coder" ? `${CANNOT_FIX_RULE}\n${ALREADY_FIXED_RULE}` : CANNOT_FIX_RULE; // HU-6351
  if (pr.section) return { ...pr, section: `${pr.section}${otherSideReasons({ projectDir, cardId, side, ids: pr.handed })}${returnedReasons({ projectDir, cardId, ids: pr.handed })}\n${rules}` };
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
export async function retryBrief({ projectDir, note = null, logger, run = runCommand, cardId = null, side = null, range = null, config = null }) {
  const review = await rejectedReview({ projectDir, run, optional: true, range });
  const pr = side ? await sideFindings({ projectDir, cardId, side, run, config }) : await prFindings({ projectDir, run, config });
  if (pr.refusal) return { refusal: pr.refusal };
  if (pr.error) logger.warn(`could not read the PR's review threads: ${pr.error}`);
  if (!review && !pr.count && !note) throw new Error(pr.error ? `${NO_REJECTION} (reading the PR failed: ${pr.error})` : NO_REJECTION);
  return { review, pr, noteSection: note ? agentNote(note) : null };
}
