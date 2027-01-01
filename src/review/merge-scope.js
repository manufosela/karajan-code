import { gitConfigEnv, SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { commitParents, isCleanMerge } from "./clean-merge.js";
import { mergeBaselineTree, rangeBindingHolds, remergedTree } from "./range-commits.js";

/**
 * HU-6057: a merge of the base in progress brings work already reviewed on the base; only what the
 * merge adds by hand is the author's. That holds only when every merged commit is in the remote base
 * branch: the ref missing, or git failing for any reason, is "not in the base" (fail closed).
 * Exit codes only, never git's messages, which follow the user's language.
 * @param {{parents: string[], base: string, run: (args: string[]) => Promise<{exitCode: number}>}} input
 * @returns {Promise<boolean>}
 */
export async function parentsInRemoteBase({ parents, base, run }) {
  if (!base || !Array.isArray(parents) || parents.length === 0) return false;
  const ref = `refs/remotes/origin/${base}`;
  if ((await run(["rev-parse", "--verify", "--quiet", "--end-of-options", ref])).exitCode !== 0) return false;
  for (const parent of parents) {
    if ((await run(["merge-base", "--is-ancestor", parent, ref])).exitCode !== 0) return false;
  }
  return true;
}

/** HU-6057: the `merge` a verdict given on a merge's resolution carries: the full shas of HEAD and of each MERGE_HEAD, in that order. */
export const mergeBinding = (parents) => ({ parents: [...parents] });

/**
 * HU-6057: whether a stored verdict counts for the parents in play (the merge in progress whose resolution is judged,
 * or a commit's own): one without a merge binding judged the whole diff and always does; one with it, only for exactly
 * the parents it was given for, in that order. No parents (null) is no match.
 * @param {{merge?: {parents?: unknown}}|null} verdict
 * @param {string[]|null} parents
 * @returns {boolean}
 */
export function mergeBindingHolds(verdict, parents) {
  if (verdict?.merge === undefined) return true;
  const bound = verdict.merge?.parents;
  return Array.isArray(bound) && Array.isArray(parents) && bound.length === parents.length && bound.every((sha, i) => sha === parents[i]);
}

/**
 * HU-6057: where what commit `sha` adds starts (`from`), worked out from the commit alone, with its parents: a merge's
 * is git's automatic merge of them (remergedTree), any other commit's its parent. A failure of git throws.
 * @param {string} projectDir
 * @param {string} sha
 * @param {(cmd: string, args: string[]) => Promise<{exitCode: number, stdout: string, stderr?: string}>} run
 * @param {Map<string, string[]>} [conflicts] HU-6379: takes the merge's paths in conflict, as in remergedTree
 * @returns {Promise<{parents: string[], from: string}>}
 */
export async function commitBaseline(projectDir, sha, run, conflicts = null) {
  const parents = await commitParents(projectDir, sha, run);
  if (parents.length < 2) return { parents, from: `${sha}^` };
  const git = (args) => baselineRunner(run, `${sha}^`)("git", ["-C", projectDir, ...args]); // HU-6379: the merge kj review judged it from
  return { parents, from: await remergedTree(git, sha, parents.slice(2), conflicts) };
}

/** git's stdout in `dir`, one item per line, or per `end` ("\0" with -z); throws when git fails. */
const gitLines = async (dir, run, args, end = "\n") => {
  const res = await run("git", ["-C", dir, ...args]);
  if (res.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${(res.stderr || "").trim()}`);
  return res.stdout.split(end).filter(Boolean);
};

/** HU-6379: the commits of `from`..`to` that are not in the remote base, with their parents, and the commits of the base their merges bring; null when they merge anything else, or nothing `from` lacks. */
async function branchWork({ projectDir, from, to, base, run }) {
  const git = (args) => run("git", ["-C", projectDir, ...args]);
  const isAncestor = async (commit, of) => (await git(["merge-base", "--is-ancestor", commit, of])).exitCode === 0;
  const rows = await gitLines(projectDir, run, ["rev-list", "--parents", `${from}..${to}`, `^refs/remotes/origin/${base}`]);
  const work = rows.map((row) => row.split(" ")).map(([sha, ...parents]) => ({ sha, parents }));
  const merged = [...new Set(work.flatMap(({ parents }) => parents.slice(1)))];
  if (!(await parentsInRemoteBase({ parents: merged, base, run: git })) || !(await isAncestor(from, to))) return null;
  const brought = [];
  for (const parent of merged) if (!(await isAncestor(parent, from))) brought.push(parent);
  if (brought.length === 0) return null;
  const tips = new Set(await gitLines(projectDir, run, ["merge-base", "--independent", ...brought]));
  return { work, tips: brought.filter((parent) => tips.has(parent)) };
}

// HU-6379: git's own values for the settings that change an automatic merge, whoever gives others, a person or kj itself (a merge reads the
// diff.algorithm of PINS since git 2.47): an approval is bound to its baseline, which has to come out the same in CI as where it was given.
const MERGE_DEFAULTS = [
  ["merge.conflictStyle", "merge"], ["merge.default", "text"], ["merge.directoryRenames", "conflict"], ["merge.renameLimit", "7000"], ["merge.renames", "true"],
  ["merge.renormalize", "false"], ["core.attributesFile", "/dev/null"], ["diff.algorithm", "histogram"], ["i18n.commitEncoding", "UTF-8"],
];

/**
 * HU-6379: `run` for the automatic merges that what starts at `from` (a range, or a merge, committed or in progress) is judged and measured from: the
 * same ones wherever it runs. Besides MERGE_DEFAULTS, with no `git -c` inherited from an alias or a hook (GIT_CONFIG_PARAMETERS) to win over them, it
 * gives the attributes of `from`, as the rest of the range's review reads them (HU-5201), not the system's nor the checkout's (git older than 2.41 still
 * reads those), and one date and identity to the commits it folds an octopus into, as conflict markers name them by id. Nothing turns off the clone's
 * info/attributes nor the person's own merge drivers: CI, without them, gets another baseline and does not count the approval.
 */
export const baselineRunner = (run, from) => (cmd, args) => run(cmd, args, {
  env: {
    ...gitConfigEnv(MERGE_DEFAULTS), GIT_CONFIG_PARAMETERS: "", GIT_ATTR_SOURCE: from, GIT_ATTR_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "kj", GIT_AUTHOR_EMAIL: "kj@localhost", GIT_AUTHOR_DATE: "@0 +0000",
    GIT_COMMITTER_NAME: "kj", GIT_COMMITTER_EMAIL: "kj@localhost", GIT_COMMITTER_DATE: "@0 +0000",
  },
});

/**
 * HU-6379: whether commit `sha` of a pull request is a merge that adds nothing by hand, the only kind that needs no verdict: told from the automatic
 * merge kj review judges it from, so no setting of this machine, nor the attributes a later commit adds, lets a resolution through unseen.
 */
export const isAutomaticMerge = (projectDir, sha, run) => isCleanMerge(projectDir, sha, baselineRunner(run, `${sha}^`));

// HU-6379: whether a merge's own diff, which takes a path from blob `was` (git's automatic merge) to `now` or shows it `gone`, tells how its conflict was
// solved. Where git leaves the blob of one of its `sides` as it is (a binary file, say) or a side lacks the file, an edit, a new mode or a move of what
// was kept would show alone, never the choice: only the other side's blob, or the file gone, tells it.
const tellsConflict = (sides, [was, now] = [], gone = false) => gone || (sides.length === 2 && was !== now && (!sides.includes(was) || sides.includes(now)));

/**
 * HU-6379: the merges of `byHand`, by sha, each with where its own diff starts, for publish-pr and verify-pr too: git's automatic merge of its
 * parents (commitBaseline). The reviewer gets each of those diffs whole (ownCommits): the net one, from `tree` (rangeResolution's) to `to`, has
 * nothing of a resolution a later commit put back, nor of one the range's start already merges to. A merge that is the whole range is left out: the
 * net diff is its own. null when one's own diff does not tell how each of its conflicts was solved (tellsConflict), or when there is nothing to show.
 * git runs at the repository's `root`: only there do the merge and the diff write a path alike.
 */
async function solvedMerges({ root, from, to, tree, work, byHand, run }) {
  const changed = (...args) => gitLines(root, run, ["diff", SUBMODULE_DIFF_ARG, "-z", "--raw", "--no-abbrev", "--no-renames", ...args], "\0")
    .then((fields) => new Map(fields.flatMap((path, i) => (i % 2 ? [[path, fields[i - 1].split(" ").slice(2, 4)]] : [])))); // each path's blobs, before and after
  // Markers that name `from`, of any size, are the automatic merge's own: the baseline has them too, so the net diff leaves that conflict out.
  if ((await changed(`-S< ${from}`, from, to)).size > 0) return null;
  const solved = new Map();
  for (const { sha, parents } of byHand.filter((commit) => commit.parents.length > 1)) {
    const conflicts = new Map();
    const { from: start } = await commitBaseline(root, sha, run, conflicts);
    const [own, gone] = await Promise.all([changed(start, sha), changed("-M", "--diff-filter=D", start, sha)]); // -M: the reviewer sees a move as a rename
    if (![...conflicts].every(([path, sides]) => tellsConflict(sides, own.get(path), gone.has(path)))) return null;
    if (!(work.length === 1 && parents[0] === from)) solved.set(sha, start);
  }
  if (solved.size > 0) return solved;
  // With no merge to show there is still the net diff or, when the range has more commits, the own diff of the one it starts with (HU-5937).
  const starts = work.length > 1 ? byHand.filter(({ parents }) => parents.length === 1 && parents[0] === from) : [];
  for (const [start, end] of [[tree, to], ...starts.map(({ sha }) => [from, sha])]) if ((await changed(start, end)).size > 0) return solved;
  return null;
}

/**
 * HU-6379: what a committed range that merges the base adds by hand, judged as a merge in progress is: `tree` is git's automatic merge of the
 * range's start with what its merges bring of the base, so `tree`..`to` holds the resolutions and the changes of the other commits, and nothing
 * the base brings unchanged. For one merge from its first parent, `tree` is remergedTree. `work` holds the shas of the range's commits that are
 * not in the base, `automatic` its merges that add nothing by hand (isAutomaticMerge, by the attributes of each one's first parent: those of `from` may
 * have changed since), `solved` the others to show each on its own (solvedMerges), `clean` whether all of `work` is automatic, `parents` those of its
 * only commit (null for more). null is the whole range: no merge of the base in it, one that merges anything else, something done by hand that would
 * not be seen (solvedMerges), or git failing for any reason.
 * @param {{projectDir: string, range: {from: string, to: string}, base: string, run: Function}} input `base` is the branch's name on origin
 * @returns {Promise<{tree: string, work: Set<string>, solved: Map<string, string>, automatic: Set<string>, parents: string[]|null, clean: boolean}|null>}
 */
export async function rangeResolution({ projectDir, range, base, run }) {
  if (!base) return null;
  try {
    const [root, from, to] = await gitLines(projectDir, run, ["rev-parse", "--show-toplevel", `${range.from}^{commit}`, `${range.to}^{commit}`]);
    const { work, tips } = (await branchWork({ projectDir, from, to, base, run })) ?? {};
    if (!work) return null;
    const git = (args) => baselineRunner(run, from)("git", ["-C", root, ...args]);
    const tree = await mergeBaselineTree(git, to, [from, ...tips]);
    const automatic = new Set();
    for (const { sha, parents } of work) if (parents.length > 1 && (await isAutomaticMerge(projectDir, sha, run))) automatic.add(sha);
    const byHand = work.filter(({ sha }) => !automatic.has(sha));
    const clean = byHand.length === 0;
    const solved = clean ? new Map() : await solvedMerges({ root, from, to, tree, work, byHand, run });
    return solved && { tree, work: new Set(work.map(({ sha }) => sha)), solved, automatic, parents: work.length === 1 ? work[0].parents : null, clean };
  } catch { return null; }
}

/** HU-6379: where what a reviewed range adds starts, for its Sonar proof and its approval (baselineBindingHolds): rangeResolution's tree, else its own start. `baseRef` is origin/<base>, or "". */
export async function rangeBaseline(projectDir, range, baseRef, run) {
  const base = baseRef?.startsWith("origin/") ? baseRef.slice("origin/".length) : "";
  return (await rangeResolution({ projectDir, range, base, run }))?.tree ?? range.from;
}

/**
 * HU-6379: whether a stored verdict counts for the range in play (`judged`, null for a staged diff) of a change that goes to `base`: one that names the
 * base it was given for, whose review rules and Sonar layout judged it, counts only for that one; one given without what the base brings names too the
 * `baseline` its diff started at (rangeResolution's tree), and counts only for the same two commits from that same tree; one without it judged
 * the whole diff, or a merge in progress (mergeBindingHolds' to say), and always does.
 * @param {{range?: {from: string, to: string, base?: string, baseline?: string}}|null} verdict
 * @param {{from: string, to: string, baseline?: string}|null} judged
 * @param {string} [base] left out, no base is compared
 * @returns {boolean}
 */
export function baselineBindingHolds(verdict, judged, base = verdict?.range?.base) {
  const bound = verdict?.range;
  if (bound?.base !== undefined && bound.base !== base) return false;
  if (bound?.baseline === undefined) return true;
  return rangeBindingHolds(verdict, judged ?? {}) && bound.baseline === judged.baseline;
}
