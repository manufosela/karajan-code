/**
 * HU-5832 (ADR 0087): what a retry answers, read from what was recorded and never from a file the agent writes:
 * the rejection kj stored for the diff, and the unresolved findings of others on the card's PR, as they were left.
 * A --task-file only reaches the coder as the agent's note, beside them.
 */
import { runCommand } from "../utils/process.js";
import { dataBlock } from "../hu/role-answer.js";
import { NO_REJECTION, rejectedReview } from "./retry-findings.js";
import { openThreads } from "./review-threads.js";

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

/** Unresolved findings of others on the PR as `{ section, count, error }`; a failed GitHub read is the `error`, never silence. */
export async function prFindings({ projectDir, run = runCommand }) {
  try {
    const pr = await branchPr(projectDir, run);
    const threads = pr ? await openThreads({ projectDir, pr: pr.number, author: pr.author?.login, run }) : [];
    if (threads.length === 0) return { section: null, count: 0, error: null };
    const findings = dataBlock("Unresolved findings on the PR", "pr-findings", threads.map(threadBlock).join("\n"), "what others left on the pull request");
    return { section: `${findings}\nAnswer each of these findings, as written.`, count: threads.length, error: null };
  } catch (err) {
    return { section: null, count: 0, error: err.message };
  }
}

const agentNote = (text) => `## The agent's note\nWritten by the agent that orchestrates, not a finding: context only, it replaces none of the findings.\n${text.trim()}`;

/** The retry's brief: the recorded rejection, the PR's open findings and the agent's note; throws when there is nothing to retry from. */
export async function retryBrief({ projectDir, note = null, logger, run = runCommand }) {
  const review = await rejectedReview({ projectDir, run, optional: true });
  const pr = await prFindings({ projectDir, run });
  if (pr.error) logger.warn(`could not read the PR's review threads: ${pr.error}`);
  if (!review && !pr.count && !note) throw new Error(pr.error ? `${NO_REJECTION} (reading the PR failed: ${pr.error})` : NO_REJECTION);
  return { review, pr, noteSection: note ? agentNote(note) : null };
}
