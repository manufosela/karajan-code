/**
 * HU-3533 (KJC-TSK-1445): what a retry of kj code learns from the review that rejected the staged
 * work, as kj run's loop handed the reviewer's findings to the next coder iteration. The verdict
 * is the one recorded for the exact staged diff; without a rejection of it there is nothing to
 * retry from, and kj says so instead of guessing.
 */
import { runCommand } from "../utils/process.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { diffHash, latestVerdictWhere, loadVerdict } from "./verdict-store.js";
import { projectFileReader, splitFindings } from "./unanchored-findings.js";
import { latestOfBranch } from "./correction-rounds.js";
import { commitEnds, pinnedRange, rangeBindingHolds, rangeEnds } from "./range-commits.js";

export const NO_REJECTION ="kj code --retry needs the review that rejected the staged work: stage it and run kj review --staged first";

// HU-5937: a --range names the committed work whose rejection the retry works from (kj pr names it when it reviews a commit again).
const noRangeRejection = (range) => `kj code --retry --range ${range} needs the review that rejected that range: kj keeps none, bound to its two commits or given on its diff alone (kj review --range ${range} records it)`;

/** `run` as the git of range-commits.js: the stdout of a git command in `projectDir`, which throws when git fails. */
const gitOut = (projectDir, run) => async (args) => {
  const res = await run("git", args, { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(res.stderr?.trim() || `git ${args[0]} failed`);
  return res.stdout;
};

/**
 * HU-5937: a retry's `range` with each end read once (pinnedRange), as the id git names now; any other range as given. kj code reads its
 * --range so before the step gate and the brief: the rangeVerdict of each then judges those same two commits, wherever a branch moves.
 */
export async function pinnedRetryRange({ projectDir, range, run = runCommand }) {
  return (await pinnedRange(gitOut(projectDir, run), range)).range;
}

/**
 * HU-5937: whether a review stands for the range whose ends git resolved to `bound` (its two commits; null for A...B). One born bound to a
 * range stands for exactly that range: its review was also shown the own diff of the commit the range starts with, which another range of
 * the same diff may not bring. One bound to no range nor merge was shown the diff alone, so it stands for any range of that diff.
 */
const standsFor = (bound) => (review) => (review.range === undefined ? review.merge === undefined : rangeBindingHolds(review, bound ?? {}));

/**
 * HU-5937: the latest review kj keeps of the exact diff of `range` that stands for it (null when none), and that diff. Each end is read once,
 * as the full id of the commit it names (commitEnds), and the diff and the binding are built from those two ids alone: no end reaches git
 * diff as written, and both name the same two commits. A caller that judges one range twice pins it first (kj code: pinnedRetryRange).
 */
export async function rangeVerdict({ projectDir, range, run = runCommand }) {
  const ends = rangeEnds(range);
  if (!ends) throw new Error(`kj code --retry: --range must be a revision range with both ends written, A..B or A...B, not ${range}`);
  const { from, to } = await commitEnds(gitOut(projectDir, run), ends);
  // Raw git always (KJC-BUG-0115): the verdict is keyed by the exact diff, the same bytes as git diff <range>.
  const res = await run("git", ["diff", SUBMODULE_DIFF_ARG, `${from}${ends.dots}${to}`, "--"], { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(res.stderr?.trim() || `git diff ${range} failed`);
  const bound = ends.dots === ".." ? { from, to } : null; // as rangeBinding binds A..B; A...B diffs from a merge base, bound to no two commits
  return { verdict: await latestVerdictWhere(projectDir, diffHash(res.stdout), standsFor(bound)), diff: res.stdout };
}

const findingLine = (i) => {
  const id = i.id ? `${i.id} ` : ""; // HU-5923: the coder names the finding it disputes by its id
  const where = i.line ? `${i.file}:${i.line}` : i.file;
  const fix = i.suggested_fix ? ` Fix: ${i.suggested_fix}` : "";
  const marked = i.unanchored ? ` (not anchored: ${i.unanchored})` : "";
  return `- ${id}[${i.severity}] ${where}: ${String(i.description).replace(/\.$/, "")}.${fix}${marked}`;
};

const unverifiedLine = (f) => `${findingLine(f)} (reason: ${f.reason})`;

/** HU-5484: a sonar finding has no `file`; its path sits in the description as `[<path>:line]` or `[<path>]`. */
const descriptionNamesFile = (description, file) => {
  const text = String(description ?? "");
  return text.includes(`[${file}:`) || text.includes(`[${file}]`);
};

/** HU-5466 + HU-5484: keeps a finding on one of the tester's files (by `file`, or by the path in its description). */
const onTesterFiles = (files) => (i) => (i.file === undefined
  ? files.some((file) => descriptionNamesFile(i.description, file))
  : files.includes(i.file));

/** HU-4843: what holds goes to the coder; a verdict saved before the split is anchored now. */
const anchoredSplit = (verdict, projectDir, diff) => {
  if (Array.isArray(verdict.unanchored)) return { blocking: verdict.issues ?? [], unanchored: verdict.unanchored };
  return splitFindings(verdict.issues, { diff, readFile: projectFileReader(projectDir) });
};

const unverifiedSection = (unanchored) => (unanchored.length === 0 ? [] : [
  "",
  "## Not verified",
  "These findings do not anchor to the code: do not fix them, they may not be there.",
  ...unanchored.map(unverifiedLine),
]);

/** What the rejected review judged: the staged work, or (HU-5937) a range already committed, fixed in the code as it is now. */
const rejectedWork = (range) => (range ? `${range}, already committed (fix them in the code as it is now)` : "the staged work");

/** HU-5497: how the section opens: Solomon's new approach is the retry's task, the findings what it must answer. */
const sectionLead = (verdict, approach, range) => (approach
  ? [
    "## Solomon ruled a new approach",
    "Implement this approach, which answers both the reviewer and the brain:",
    approach,
    "",
    "The findings it must answer:",
  ]
  : [
    "## The review rejected the previous attempt",
    `${verdict.reviewer} found these blocking issues in ${rejectedWork(range)}: fix them and keep the rest of it.`,
  ]);

/**
 * HU-5497: the review a retry works from, with the diff it was given: the staged diff's own or, when the staged
 * diff has none, the branch's latest record if Solomon ruled on it (the loop's last rejection), so its ruling reaches the coder.
 * A ruling for the brain leaves nothing to retry from, even one that kept the rejection of a diff kj had not kept.
 */
async function reviewToRetry(projectDir, staged) {
  const own = await loadVerdict(projectDir, diffHash(staged));
  if (own) return { verdict: own, diff: staged };
  const latest = await latestOfBranch(projectDir);
  const ruledForCoder = latest?.arbitration && latest.arbitration.ruling !== "approve";
  return ruledForCoder ? { verdict: latest, diff: latest.diff ?? "" } : {};
}

/** The review of the staged diff a retry works from (reviewToRetry). */
async function stagedReview(projectDir, run) {
  // Raw git always (KJC-BUG-0115): the verdict is keyed by the exact staged diff.
  const res = await run("git", ["diff", SUBMODULE_DIFF_ARG, "--cached"], { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(res.stderr?.trim() || "git diff --cached failed");
  return reviewToRetry(projectDir, res.stdout);
}

/**
 * The rejecting review of the staged diff (HU-5937: or of `range`, committed) as a section for the coder's task; throws when there is none.
 * HU-5521: with `optional` (the findings are already the retry's task) there being none gives null; a range asked for is never optional.
 */
export async function rejectedReview({ projectDir, run = runCommand, files = null, optional = false, range = null }) {
  const { verdict, diff } = range === null ? await stagedReview(projectDir, run) : await rangeVerdict({ projectDir, range, run });
  if (verdict?.verdict !== "rejected") {
    if (range !== null) throw new Error(noRangeRejection(range)); // the retry asked for the review of that range itself
    if (optional) return null;
    throw new Error(NO_REJECTION);
  }
  const { blocking, unanchored } = anchoredSplit(verdict, projectDir, diff);
  const keep = (list) => (files ? list.filter(onTesterFiles(files)) : list); // HU-5466: the tester sees only the findings on its files
  const items = keep(blocking).map(findingLine);
  // HU-5497: the approach is the coder's whole task; a tester scoped to its files gets only the findings on them.
  const approach = !files && verdict.arbitration?.ruling === "new_approach" ? verdict.arbitration.approach : null;
  const section = [
    ...sectionLead(verdict, approach, range),
    ...items,
    ...unverifiedSection(keep(unanchored)),
  ].join("\n");
  return { reviewer: verdict.reviewer, count: items.length, findings: items, section, approach };
}
