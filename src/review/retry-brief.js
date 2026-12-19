/**
 * HU-5832 (ADR 0087): what a retry answers, read from what was recorded and never from a file the agent writes:
 * the rejection kj stored for the diff, and the unresolved findings of others on the card's PR, as they were left.
 * A --task-file only reaches the coder as the agent's note, beside them.
 */
import { runCommand } from "../utils/process.js";
import { NO_REJECTION, rejectedReview } from "./retry-findings.js";

const QUERY = "query($owner: String!, $name: String!, $number: Int!, $endCursor: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { isResolved isOutdated path line comments(first: 1) { nodes { author { login } body url } } } } } } }";
const JQ = ".data.repository.pullRequest.reviewThreads.nodes[] | {isResolved, isOutdated, path, line, author: .comments.nodes[0].author.login, body: .comments.nodes[0].body, url: .comments.nodes[0].url}";
const NO_PR = /no pull requests found/i;

const indent = (text) => String(text).split("\n").map((l) => `  ${l}`).join("\n");

function threadBlock(t) {
  const where = t.line == null ? t.path : `${t.path}:${t.line}`;
  return `- ${where} (${t.author ?? "someone"}, ${t.url ?? "no link"})\n${indent(t.body ?? "")}`;
}

/** The PR of the current branch, or null when it has none; a failed read throws. */
async function branchPr(projectDir, run) {
  const res = await run("gh", ["pr", "view", "--json", "number,author"], { cwd: projectDir });
  if (res.exitCode === 0) return JSON.parse(res.stdout);
  const reason = (res.stderr || res.stdout || "").trim();
  if (NO_PR.test(reason)) return null;
  throw new Error(reason || "gh pr view failed");
}

async function openThreads(projectDir, pr, run) {
  const args = ["api", "graphql", "--paginate", "-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${pr.number}`, "-f", `query=${QUERY}`, "--jq", JQ];
  const res = await run("gh", args, { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error((res.stderr || res.stdout || "").trim() || "gh api graphql failed");
  return (res.stdout || "").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((t) => t.isResolved === false && t.isOutdated === false && t.author !== pr.author?.login);
}

/** Unresolved findings of others on the PR as `{ section, count, error }`; a failed GitHub read is the `error`, never silence. */
export async function prFindings({ projectDir, run = runCommand }) {
  try {
    const pr = await branchPr(projectDir, run);
    const threads = pr ? await openThreads(projectDir, pr, run) : [];
    if (threads.length === 0) return { section: null, count: 0, error: null };
    const lead = ["## Unresolved findings on the PR", "Others left these on the pull request: answer each, as written:"];
    return { section: [...lead, ...threads.map(threadBlock)].join("\n"), count: threads.length, error: null };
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
