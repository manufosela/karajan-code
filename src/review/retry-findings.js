/**
 * HU-3533 (KJC-TSK-1445): what a retry of kj code learns from the review that rejected the staged
 * work, as kj run's loop handed the reviewer's findings to the next coder iteration. The verdict
 * is the one recorded for the exact staged diff; without a rejection of it there is nothing to
 * retry from, and kj says so instead of guessing.
 */
import { runCommand } from "../utils/process.js";
import { diffHash, loadVerdict } from "./verdict-store.js";
import { projectFileReader, splitFindings } from "./unanchored-findings.js";
import { latestOfBranch } from "./correction-rounds.js";

export const NO_REJECTION ="kj code --retry needs the review that rejected the staged work: stage it and run kj review --staged first";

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

/** HU-5497: how the section opens: Solomon's new approach is the retry's task, the findings what it must answer. */
const sectionLead = (verdict, approach) => (approach
  ? [
    "## Solomon ruled a new approach",
    "Implement this approach, which answers both the reviewer and the brain:",
    approach,
    "",
    "The findings it must answer:",
  ]
  : [
    "## The review rejected the previous attempt",
    `${verdict.reviewer} found these blocking issues in the staged work: fix them and keep the rest of it.`,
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

/**
 * The rejecting review of the staged diff as a section for the coder's task; throws when there is none.
 * HU-5521: with `optional` (the findings are already the retry's task) there being none gives null.
 */
export async function rejectedReview({ projectDir, run = runCommand, files = null, optional = false }) {
  // Raw git always (KJC-BUG-0115): the verdict is keyed by the exact staged diff.
  const res = await run("git", ["diff", "--cached"], { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(res.stderr?.trim() || "git diff --cached failed");
  const { verdict, diff } = await reviewToRetry(projectDir, res.stdout);
  if (verdict?.verdict !== "rejected") {
    if (optional) return null;
    throw new Error(NO_REJECTION);
  }
  const { blocking, unanchored } = anchoredSplit(verdict, projectDir, diff);
  const keep = (list) => (files ? list.filter(onTesterFiles(files)) : list); // HU-5466: the tester sees only the findings on its files
  const items = keep(blocking).map(findingLine);
  // HU-5497: the approach is the coder's whole task; a tester scoped to its files gets only the findings on them.
  const approach = !files && verdict.arbitration?.ruling === "new_approach" ? verdict.arbitration.approach : null;
  const section = [
    ...sectionLead(verdict, approach),
    ...items,
    ...unverifiedSection(keep(unanchored)),
  ].join("\n");
  return { reviewer: verdict.reviewer, count: items.length, findings: items, section, approach };
}
