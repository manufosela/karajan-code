/**
 * HU-5749 (ADR 0083): the commits a reviewed range spans, the unit the line budget binds. `a...b` diffs b
 * against the merge base, so its commits are a..b; a lone ref is diffed against the working tree, so its
 * commits are ref..HEAD (what is not committed yet is judged when it is staged). A merge is walked too, and
 * measured only by what it introduces beyond git's automatic merge of its parents (remergedTree): its
 * branch's commits, each judged on its own, are not counted twice.
 */

/** @param {string} range a `kj review --range` value @returns {string} the commits its diff spans, as rev-list walks them */
export function commitsRange(range) {
  const [left, right] = String(range).split(/\.{2,3}/);
  return `${left || "HEAD"}..${right || "HEAD"}`;
}

/**
 * @param {(args: string[]) => Promise<string>} git the stdout of a git command; throws when it fails
 * @param {string} range
 * @returns {Promise<{sha: string, short: string, parent: string, merge: boolean, extraParents: string[]}[]>} oldest first; a root
 *   commit's parent is the empty tree, a merge's its first parent
 */
export async function rangeCommits(git, range) {
  const out = await git(["rev-list", "--reverse", "--format=%H %h %P", commitsRange(range)]);
  const rows = out.split("\n").filter((line) => line.trim() && !line.startsWith("commit ")).map((line) => line.trim().split(" "));
  const root = rows.some(([, , parent]) => !parent) ? (await git(["hash-object", "-t", "tree", "/dev/null"])).trim() : null;
  return rows.map(([sha, short, parent, ...others]) => ({ sha, short, parent: parent || root, merge: others.length > 0, extraParents: others.slice(1) }));
}

/**
 * The tree a merge is measured against: git's automatic merge of its parents, conflict markers included, the
 * one `git show --remerge-diff` compares it with. Diffed against it, a clean merge measures 0 lines and one
 * that resolves conflicts, what its resolution introduces. An octopus, which git does not re-merge, is folded
 * parent by parent (HU-5759), so none of what its parents bring counts as its own.
 * @param {(args: string[]) => Promise<{exitCode: number, stdout: string, stderr?: string}>} run git, exit code kept
 * @param {string} sha the merge commit
 * @param {string[]} [extraParents] its third and later parents
 * @returns {Promise<string>} the tree's id
 */
export async function remergedTree(run, sha, extraParents = []) {
  return mergeBaselineTree(run, sha, [`${sha}^1`, `${sha}^2`, ...extraParents]);
}

/**
 * HU-5981: the same baseline for any parents, folded in order as remergedTree folds a merge's; a merge in
 * progress passes HEAD and its MERGE_HEAD parents.
 * @param {(args: string[]) => Promise<{exitCode: number, stdout: string, stderr?: string}>} run git, exit code kept
 * @param {string} name what is measured, named in git's errors
 * @param {string[]} parents two or more, ours first
 * @returns {Promise<string>} the tree's id
 */
export async function mergeBaselineTree(run, name, [first, second, ...extraParents]) {
  let side = first;
  let next = second;
  let tree = await mergedTree(run, name, side, next);
  for (const parent of extraParents) {
    // merge-tree takes commits: one holding the merge so far lets git find the next merge base itself.
    side = await treeCommit(run, name, tree, [side, next]);
    next = parent;
    tree = await mergedTree(run, name, side, next);
  }
  return tree;
}

/** A dangling commit of `tree`, never referenced; its own identity, so a machine without one can measure. */
async function treeCommit(run, sha, tree, parents) {
  const identity = ["-c", "user.name=kj", "-c", "user.email=kj@localhost"];
  const res = await run([...identity, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "kj octopus baseline"]);
  if (res.exitCode !== 0) throw new Error(`git commit-tree for ${sha} failed: ${(res.stderr || "").trim()}`);
  return res.stdout.trim();
}

async function mergedTree(run, sha, ours, theirs) {
  // Unrelated histories too: --remerge-diff re-merges them over an empty base, and so does this.
  const res = await run(["merge-tree", "--write-tree", "--allow-unrelated-histories", ours, theirs]);
  const tree = (res.stdout || "").split("\n")[0].trim();
  // Exit 1 is a merge with conflicts: the tree still comes first, its markers in it.
  if (![0, 1].includes(res.exitCode) || !/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new Error(`git merge-tree of ${sha} gave no tree: ${(res.stderr || "").trim()}`);
  }
  return tree;
}
