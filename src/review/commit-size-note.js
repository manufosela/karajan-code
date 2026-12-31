// HU-6393: a review thread about the size of the commits reaches its side, and Solomon, with the size of each commit of the pull
// request as kj's per-commit gate measures it (commitSizes), so that nobody takes the pull request's total for one commit's.
import { commitSizes } from "../commands/pr-size.js";
import { dataBlock } from "../hu/role-answer.js";
import { commitSizeLimit } from "./commit-budget.js";
import { budgetNote } from "./language-budget.js";

// Generous on purpose: a thread taken for one about size only shows its side a few figures more.
const ABOUT_SIZE = [
  /\bnet\b[^.\n]{0,30}\blines?\b/i,
  /\blines? of (?:code|tests?)\b|\bLOC\b/i,
  /\bcommits?\b[^.\n]{0,80}\b(?:lines?|size|too (?:large|big)|oversized)\b/i,
  /\b(?:lines?|size|oversized|split|partition)\b[^.\n]{0,80}\bcommits?\b/i,
  /\b(?:lines?|size)[ -](?:limit|budget|gate)\b|\bpr[-_ ]size\b|\bcommit_(?:test_)?size/i,
];
export const aboutCommitSize = (body) => ABOUT_SIZE.some((pattern) => pattern.test(body ?? ""));

const sizeLine = (c) => `- ${c.short}${c.merge ? " (merge, only what it adds of its own)" : ""}: ${c.codeNet} net line(s) of code${budgetNote(c.codeNet, c.codeBudget)}, ${c.testNet} of tests${budgetNote(c.testNet, c.testBudget)}`;

/** The limits in words; a code limit of 0 the project wrote itself turns the gate off, as in kj review. */
function limitsText({ limit, testLimit, fromWorkflow }) {
  if (limit <= 0 && !fromWorkflow) return "This project sets no limit to the size of a commit.";
  return `The limits are ${limit} net lines of code and ${testLimit} of tests (budget lines by language where they are given).`;
}

/**
 * The sizes for a prompt that holds `threads`, or null when none is about the size of the commits. `readPr` gives the pull request's
 * baseRefName and headRefOid; whatever stops the measure is said in the note, with no figure.
 */
export async function commitSizeNote({ projectDir, config, threads, readPr }) {
  if (!threads.some((thread) => aboutCommitSize(thread.body))) return null;
  try {
    const pr = await readPr();
    if (!pr?.baseRefName || !pr.headRefOid) throw new Error("GitHub named no base branch or no head commit for the pull request");
    const sizes = await commitSizes({ projectDir, base: pr.baseRefName, head: pr.headRefOid });
    const limits = limitsText(commitSizeLimit({ projectDir, config, ci: true }));
    return [`Measured by kj with the rules of its own per-commit size gate. ${limits}`, ...sizes.map(sizeLine)].join("\n");
  } catch (err) {
    return `kj could not measure the sizes of the commits, so it gives no figure: ${err.message.trim()}`;
  }
}

/** The note as a prompt holds it: data between markers, as what stopped the measure may quote text the repository chose. How to read it is kj's, outside them. */
export const commitSizeBlock = (note) => `${dataBlock("The size of each commit of the pull request", "commit-sizes", note, "kj's measurement data")}\nJudge each commit on its own, never by the pull request's total, and guess no size that kj could not measure.`;
