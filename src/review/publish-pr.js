/**
 * KJC-TSK-0913: the cross-AI verdict kj holds for each commit of a PR, published
 * on the PR as ONE GitHub review (event COMMENT), so the review that already
 * happened counts in reviews.totalCount instead of looking like a blind merge.
 * A loose conversation comment does not count, so it is never used.
 */
import { runCommand } from "../utils/process.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { diffHash, latestVerdictWhere, loadVerdict } from "./verdict-store.js";
import { baselineBindingHolds, commitBaseline, isAutomaticMerge, mergeBindingHolds, rangeBaseline } from "./merge-scope.js";
import { rangeBindingHolds } from "./range-commits.js";
import { labelKarajanPr } from "../git/karajan-label.js";
import { isSealCommit, sealJudgeBase, sealLine } from "./seal-commit.js";
import { verifiedSupervisorFiles } from "../policy/supervisor-verify.js";
import { LIVE_FILTER, verdictSonarProof } from "./sonar-requirement.js";
import { readBaseSonarLayout } from "./sonar-layout.js";
import { generatedFiles } from "./linguist-generated.js";
import { loadStandingExceptions } from "../policy/exceptions.js";
import { trustedReviews } from "./trusted-review.js";
import { askCodex } from "./ask-codex.js";

export const MARKER = (head) => `<!-- kj-review head=${head} -->`;

// gh runs in the project's own directory, so it reads and writes the same repo the verdicts belong to.
async function json(run, cmd, args, cwd) {
  const res = await run(cmd, args, { cwd });
  if (res.exitCode !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
  return JSON.parse(res.stdout || "null");
}

/** HU-5937: the commit's own range, from its parent to itself, as the full ids rangeBindingHolds compares; null when git reads either as none. */
async function ownRange(projectDir, sha, run) {
  const ends = await Promise.all([`${sha}^`, sha].map((rev) => run("git", ["-C", projectDir, "rev-parse", "--verify", "--end-of-options", rev])));
  return ends.every((res) => res.exitCode === 0) ? { from: ends[0].stdout.trim(), to: ends[1].stdout.trim() } : null;
}

/**
 * The verdict of a commit: the latest review recorded for the diff it brought, staged byte for byte, that stands for the commit alone.
 * HU-5937: one born bound to a range stands for it only from its parent to the commit itself. A verdict file is keyed by its diff alone, so
 * a review of another range with the same diff may overwrite the commit's own: latestVerdictWhere reads that one from the review log, and
 * the range's review counts only as such a range of the commit (rangeApprovalOf).
 * HU-6379: a merge solved as its first parent had it brings no diff; only a review bound to it judged that resolution.
 */
async function verdictOf(projectDir, sha, run) {
  const res = await run("git", ["-C", projectDir, "diff", SUBMODULE_DIFF_ARG, `${sha}^`, sha]);
  if (res.exitCode !== 0 || (!res.stdout && !(await loadVerdict(projectDir, diffHash(""))))) return null;
  const itself = (await ownRange(projectDir, sha, run)) ?? {};
  return latestVerdictWhere(projectDir, diffHash(res.stdout || ""), (r) => (r.range === undefined && Boolean(res.stdout)) || rangeBindingHolds(r, itself));
}

/**
 * HU-6379: where what approval `v` judged starts: `start` or, when it judged its range without what the base brings, the baseline it names, as
 * long as git gives that one for `baseRef`, the base the commits go to (prBaseRef): what it left out has to be there. null when it does not, or
 * when `v` was given for another base (baselineBindingHolds).
 */
async function judgedStart({ projectDir, v, start, baseRef, run }) {
  const from = v.range?.baseline === undefined ? start : await rangeBaseline(projectDir, v.range, baseRef, run);
  return baselineBindingHolds(v, { ...v.range, baseline: from }, baseRef.replace("origin/", "")) ? from : null;
}

/**
 * HU-5937: the approval kj review --range gave the diff from `sha`'s parent to a commit of `later` on top of it (`to`), born bound to those
 * two commits: a diff hash never says a range was judged (a merge's resolution judged its parents; a revert gives it a later commit's diff).
 * It is the latest review bound to that range (latestVerdictWhere), so the own review of a commit with the same diff never hides it. With
 * no `later`, there is no such range and git is not asked.
 */
async function rangeApprovalOf(projectDir, sha, later, baseRef, run) {
  if (later.length === 0) return null;
  const parent = await run("git", ["-C", projectDir, "rev-parse", "--verify", "--end-of-options", `${sha}^`]);
  if (parent.exitCode !== 0) return null;
  for (const to of later) {
    if ((await run("git", ["-C", projectDir, "merge-base", "--is-ancestor", sha, to])).exitCode !== 0) continue;
    const res = await run("git", ["-C", projectDir, "diff", SUBMODULE_DIFF_ARG, `${sha}^..${to}`]);
    // HU-6153: a fix that undoes the commit leaves no net diff; only the binding to the two commits counts then, and `to` is a descendant.
    if (res.exitCode !== 0 || (!res.stdout && to === sha)) continue;
    const bound = { from: parent.stdout.trim(), to };
    // HU-6379: every verdict of a range is kept under the hash of its whole diff, however much of it the reviewer was shown.
    const v = await latestVerdictWhere(projectDir, diffHash(res.stdout), (r) => rangeBindingHolds(r, bound));
    if (v?.verdict !== "approved" || v.merge !== undefined) continue;
    const from = await judgedStart({ projectDir, v, start: `${sha}^`, baseRef, run });
    if (from) return { v, from, to };
  }
  return null;
}

/**
 * HU-6057: the approved verdict that counts for a commit, with where what it judged starts (`from`): one given on a
 * merge's resolution counts only for a commit with exactly its parents, and judged it from git's automatic merge of them.
 * HU-5937: one with no approval of its own diff alone (no verdict of it, a rejection, or an approval bound only to another range) counts with
 * an approval of it with the commits on top of it up to one of `later` (the PR's others, in any order), bound to that range: how kj pr reviews
 * it with its fixes. That binding alone says kj reviewed the commit, its own diff included (the review of such a range shows it), whatever
 * hash its own diff has now. A later commit's own verdict never stands in for it, nor does an approval bound to another range with the same diff.
 * HU-6379: without `baseRef` (prBaseRef), no approval given for a base it names, or without what its merges bring of the base, counts (judgedStart).
 */
export async function approvedVerdictOf(projectDir, sha, run, later = [], baseRef = "") {
  const v = await verdictOf(projectDir, sha, run);
  if (v?.verdict !== "approved") return rangeApprovalOf(projectDir, sha, later, baseRef, run);
  const { parents, from: start } = v.merge === undefined ? { from: `${sha}^` } : await commitBaseline(projectDir, sha, run);
  // A merge verdict with other parents does not count, nor one without what another base brings; a range approval of the commit still can.
  const from = mergeBindingHolds(v, parents) ? await judgedStart({ projectDir, v, start, baseRef, run }) : null;
  return from ? { v, from } : rangeApprovalOf(projectDir, sha, later, baseRef, run);
}

/**
 * HU-6153: the `files` alive after `sha` that the tree of the PR's `head` still holds: code gone from it never reaches the base branch, so
 * Sonar has nothing to analyse in it. git tells which are gone: deleted from `sha` to `head`, with renames off, so a renamed file is gone
 * under its old name. A file there again after a commit in the middle removed it is kept. If git cannot read either tree, this fails.
 */
async function heldAtHead(projectDir, files, sha, head, run) {
  if (!head || files.length === 0) return files;
  const res = await run("git", ["-C", projectDir, "diff", SUBMODULE_DIFF_ARG, "--name-status", "--no-renames", "--diff-filter=D", "--end-of-options", sha, head, "--"]);
  if (res.exitCode !== 0) throw new Error(`git cannot tell which files the PR's head ${head.slice(0, 7)} holds: ${(res.stderr || "").trim()}`);
  const gone = new Set((res.stdout || "").split("\n").filter((line) => line.startsWith("D\t")).map((line) => line.slice(2).trim()));
  return files.filter((file) => !gone.has(file));
}

/**
 * HU-4046: what the commit gate saw of a commit: the files alive after it (LIVE_FILTER), and which are generated by the attributes of `base`
 * (HU-5201: never the PR's own). HU-6153: given the PR's `head`, only those its tree still holds (heldAtHead), for publishing and verifying alike.
 */
export async function commitFiles(projectDir, sha, run, base = "", from = `${sha}^`, head = "") {
  const res = await run("git", ["-C", projectDir, "diff", "--name-only", SUBMODULE_DIFF_ARG, LIVE_FILTER, from, sha]);
  if (res.exitCode !== 0) throw new Error(`git diff --name-only ${sha.slice(0, 7)} failed: ${(res.stderr || "").trim()}`);
  const files = await heldAtHead(projectDir, (res.stdout || "").split("\n").map((f) => f.trim()).filter(Boolean), sha, head, run);
  // KJC-BUG-0624 (#4486): generated as the commit gate judges it, a config kj writes included,
  // read as this commit left it.
  const textOf = async (file) => {
    const shown = await run("git", ["-C", projectDir, "show", `${sha}:${file}`]);
    return shown.exitCode === 0 ? shown.stdout : null;
  };
  return { files, generated: await generatedFiles(files, { cwd: projectDir, source: base, textOf }) };
}

/** The proof CI reads at the end of a commit's line, by the mode of the Sonar requirement. */
export const SONAR_MARKS = { pass: " · sonar ok", granted: " · sonar granted", "docs-only": " · sonar n/a" };

// HU-6379: what a commit's line says right after the hash of its diff, where verify-pr reads it (LISTED): the tree its verdict `v` judged it from,
// when it left out what the base brings; "" when it judged the whole range.
const SCOPE_MARK = ", without what the base brings, from tree ";
const scopeOf = (v) => (v.range?.baseline ? `${SCOPE_MARK}${v.range.baseline.slice(0, 12)}` : "");

/** The PR's base branch; "" (which resolves to nothing) when `gh` named none. */
export const prBaseRef = (info) => (info.baseRefName ? `origin/${info.baseRefName}` : "");

/** HU-4746: the Sonar layout of the PR's base branch (empty when `gh` named none or it cannot be resolved), read once per run. */
export const prBaseLayout = (projectDir, info) => readBaseSonarLayout({ cwd: projectDir, base: prBaseRef(info) });

/**
 * HU-4046: the commit gate's Sonar requirement for an approved commit, where --no-verify cannot skip it. HU-5937: one judged up to `to` needs
 * it over the files the commit brings and over those of the range. HU-6153: when its proof does not cover them all, only the ones the PR's
 * `head` still holds need it (commitFiles, as verify-pr reads them): a source a later commit deletes never reaches the base branch.
 * HU-6379: both start where the verdict judged them from, so no file is asked for that its review did not give Sonar: one up to `to` with a
 * baseline judged the range from it, and the commit from its own (commitBaseline).
 */
async function sonarMarkOf({ projectDir, c, v, from, to, run, config, std, layout, base, head }) {
  const own = to && v.range.baseline ? (await commitBaseline(projectDir, c.oid, run)).from : from;
  const judged = to ? [[own, c.oid], [from, to]] : [[own, c.oid]];
  const proofOf = async (start, end, held) => verdictSonarProof({ verdict: v, config, ...(await commitFiles(projectDir, end, run, base, start, held)), standingExceptions: std.standing, layout });
  const proofsOver = (held) => Promise.all(judged.map(([start, end]) => proofOf(start, end, held)));
  const all = await proofsOver("");
  const proofs = all.every((proof) => proof.ok) ? all : await proofsOver(head);
  const failed = proofs.find((proof) => !proof.ok);
  if (failed) return { problem: `${c.oid.slice(0, 7)} (${c.messageHeadline}): ${failed.reason}` };
  return { mark: SONAR_MARKS[proofs.find((proof) => proof.mode !== "docs-only")?.mode ?? "docs-only"] };
}

/**
 * @returns {Promise<{published: boolean, commits?: number, reason?: string, codex?: {asked?: string, warning?: string}}>}
 */
export async function publishPrReview({ projectDir, pr, run = runCommand, sealed = null, config = {} }) {
  const info = await json(run, "gh", ["pr", "view", String(pr), "--json", "headRefOid,commits,baseRefName"], projectDir);
  const layout = await prBaseLayout(projectDir, info);
  const rows = [];
  const seals = [];
  const uncovered = [];
  const unproved = [];
  const std = loadStandingExceptions(projectDir);
  let seal = sealed;
  const commits = info.commits ?? [];
  for (const [i, c] of commits.entries()) {
    // KJC-BUG-0391: a clean merge of the base brings no work of the PR and holds no verdict.
    if (await isAutomaticMerge(projectDir, c.oid, run)) continue;
    const approved = await approvedVerdictOf(projectDir, c.oid, run, commits.filter((_, j) => j !== i).map((other) => other.oid), prBaseRef(info));
    if (approved) {
      const { mark, problem } = await sonarMarkOf({ projectDir, c, ...approved, run, config, std, layout, base: prBaseRef(info), head: info.headRefOid });
      if (problem) unproved.push(problem);
      else rows.push({ ...c, v: approved.v, mark, to: approved.to });
      continue;
    }
    // KJC-BUG-0470: the owner's kj harden --commit is a signed act, as verify-pr already accepts.
    // HU-5500: judged at the PR's head, whatever the local checkout has out.
    // HU-6210: an unsigned critical seal is judged against the PR's base.
    seal ??= verifiedSupervisorFiles({ projectDir, trackedOnly: true, ref: info.headRefOid, base: await sealJudgeBase(projectDir, run, prBaseRef(info), info.headRefOid) });
    if (await isSealCommit(projectDir, c.oid, run, seal, info.headRefOid)) seals.push(c);
    else uncovered.push(`${c.oid.slice(0, 7)} (${c.messageHeadline})`);
  }
  if (uncovered.length > 0) throw new Error(`PR #${pr}: ${uncovered.length} commit(s) without an approved verdict of their exact diff, nothing published: ${uncovered.join(", ")}`);
  if (unproved.length > 0) throw new Error(`PR #${pr}: ${unproved.length} commit(s) whose verdict carries no Sonar proof, nothing published: ${unproved.join("; ")}`);
  // KJC-BUG-0461 (#2315): with kj run retired, this is where Karajan meets every PR it governs, so
  // the PR gets the «Karajan» label here. Labelling never fails the publish: a failure is warned.
  await labelKarajanPr({ url: String(pr), cwd: projectDir, run });
  const reviews = await json(run, "gh", ["api", `repos/{owner}/{repo}/pulls/${pr}/reviews`], projectDir);
  // KJC-BUG-0456: one a non-member posted (gh switched to another account) does not count in CI.
  // KJC-BUG-0477 (#3127): nor does one that misses a commit the PR gained under the same head
  // (a stacked PR retargeted to main); verify-pr adds up every kj review, so publish another.
  // HU-4046: nor one published before the Sonar marks: its code commits fail verify-pr.
  // HU-6379: nor one whose line says another scope than the verdict: verify-pr would judge that one.
  const scoped = (line, scope) => (scope ? line.includes(scope) : !line.includes(SCOPE_MARK));
  const marked = (body, r) => body.split("\n").some((l) => l.startsWith(`- \`${r.oid.slice(0, 7)}\``) && l.endsWith(r.mark) && scoped(l, scopeOf(r.v)));
  const listsAll = (body) => rows.every((r) => marked(body, r)) && seals.every((c) => body.includes(`\`${c.oid.slice(0, 7)}\``));
  // HU-4270: the same judge of the author as verify-pr (trusted-review.js).
  const forHead = (reviews ?? []).filter((r) => String(r.body ?? "").includes(MARKER(info.headRefOid)) && listsAll(String(r.body)));
  if ((await trustedReviews(forHead, { projectDir, run })).trusted.length > 0) {
    // HU-5247: publishing again retries a request to Codex that failed.
    return { published: false, reason: `a kj review for head ${info.headRefOid.slice(0, 7)} is already published`, codex: await askCodex({ projectDir, pr, info, run }) };
  }
  const body = [
    `Cross-AI review by Karajan, one verdict per commit, each bound to the exact diff it brought.`,
    "",
    ...rows.map((r) => {
      // One line per commit, so the Sonar mark CI reads stays at its end.
      const summary = r.v.summary ? ". " + r.v.summary.replaceAll(/\s+/g, " ").trim() : "";
      const sameAi = r.v.same_ai ? ` (same AI: ${r.v.same_ai})` : ""; // HU-5945: a verdict marked as bias says so
      const unknown = r.v.family_unknown ? ` (family unknown: ${r.v.family_unknown})` : ""; // HU-6104: nor is it proof of another AI
      const upTo = r.to ? ` together with the commits up to \`${r.to.slice(0, 7)}\`` : ""; // HU-5937: verify-pr hashes that range
      return `- \`${r.oid.slice(0, 7)}\` ${r.messageHeadline}: approved by ${r.v.reviewer}${upTo} (diff ${r.v.diffHash.slice(0, 12)})${scopeOf(r.v)}${summary}${sameAi}${unknown}${r.mark}`;
    }),
    ...seals.map((s) => sealLine(s, seal)),
    "",
    MARKER(info.headRefOid),
  ].join("\n");
  await json(run, "gh", ["api", "-X", "POST", `repos/{owner}/{repo}/pulls/${pr}/reviews`, "-f", "event=COMMENT", "-f", `commit_id=${info.headRefOid}`, "-f", `body=${body}`], projectDir);
  return { published: true, commits: rows.length, codex: await askCodex({ projectDir, pr, info, run }) };
}
