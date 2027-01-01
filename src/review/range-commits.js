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
 * HU-5937: the ends of `A..B` or `A...B` ({from, to, dots}), both written, neither an option; null for anything else, such as one revision
 * (diffed against the working tree) or a path. git splits a range at its first `..`, as here.
 */
export function rangeEnds(range) {
  const at = typeof range === "string" ? range.indexOf("..") : -1;
  if (at < 0) return null;
  const dots = range[at + 2] === "." ? "..." : "..";
  const [from, to] = [range.slice(0, at), range.slice(at + dots.length)];
  const written = (end) => end !== "" && !end.startsWith("-") && !end.includes("..");
  return written(from) && written(to) ? { from, to, dots } : null;
}

/**
 * HU-5937: the two ends of `ends` (rangeEnds), each read once as the full id of the commit it names: `--end-of-options` reads an end as
 * no option whatever it holds, and one that names no commit throws (`^{commit}`), named. `git` gives a git command's stdout; it throws.
 */
export async function commitEnds(git, { from, to }) {
  const commit = async (end) => {
    try { return (await git(["rev-parse", "--verify", "--end-of-options", `${end}^{commit}`])).trim(); }
    catch (err) { throw new Error(`${end}: ${err.message}`, { cause: err }); }
  };
  return { from: await commit(from), to: await commit(to) };
}

/**
 * HU-5937: what an approval of `A..B` is born bound to, the full shas of its two commits (commitEnds; null for any other range): a diff hash
 * never says which range was judged, a revert gives the range from its parent a later commit's diff.
 */
export async function rangeBinding(git, range) {
  const ends = rangeEnds(range);
  return ends?.dots === ".." ? commitEnds(git, ends) : null;
}

/** HU-5937: `range` with each end read once, as the id git names now, and its rangeBinding: one reading, wherever the refs go; any other range as given. */
export async function pinnedRange(git, range) {
  const ends = rangeEnds(range);
  if (!ends) return { range, binding: null };
  const id = (end) => git(["rev-parse", "--verify", "--end-of-options", end]).then((out) => out.trim(), (err) => { throw new Error(`${end}: ${err.message}`); });
  const pinned = `${await id(ends.from)}${ends.dots}${await id(ends.to)}`;
  // Both ends exist, so a binding git refuses has an end that is no commit (a tree): git still diffs it, and nothing binds it.
  return { range: pinned, binding: await rangeBinding(git, pinned).catch(() => null) };
}

/** HU-5937: whether a stored verdict was born bound to exactly the range from commit `from` to commit `to` (full shas). */
export const rangeBindingHolds = (verdict, { from, to }) => Boolean(from && to) && verdict?.range?.from === from && verdict?.range?.to === to;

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
 * @param {Map<string, string[]>} [conflicts] HU-6379: as in mergeBaselineTree; the markers here name `sha`, so a merge committed with git's own differs
 * @returns {Promise<string>} the tree's id
 */
export async function remergedTree(run, sha, extraParents = [], conflicts = null) {
  return mergeBaselineTree(run, sha, [`${sha}^1`, `${sha}^2`, ...extraParents], conflicts);
}

/**
 * HU-5981: the same baseline for any parents, folded in order as remergedTree folds a merge's; a merge in
 * progress passes HEAD and its MERGE_HEAD parents.
 * @param {(args: string[]) => Promise<{exitCode: number, stdout: string, stderr?: string}>} run git, exit code kept
 * @param {string} name what is measured, named in git's errors
 * @param {string[]} parents two or more, ours first
 * @param {Map<string, string[]>} [conflicts] HU-6379: takes the paths in conflict (conflictedPaths), which git writes from the folder `run` works in
 * @returns {Promise<string>} the tree's id
 */
export async function mergeBaselineTree(run, name, parents, conflicts = null) {
  return mergedTree(run, name, ...(await lastMergeSides(run, name, parents, conflicts)), conflicts);
}

/** HU-6379: the two sides of that fold's last merge, which isCleanMerge merges too: two parents, themselves; of an octopus, a commit merging all but the last, and the last. */
export async function lastMergeSides(run, name, [first, second, ...extraParents], conflicts) {
  let sides = [first, second];
  for (const parent of extraParents) {
    // merge-tree takes commits: one holding the merge so far lets git find the next merge base itself.
    sides = [await treeCommit(run, name, await mergedTree(run, name, ...sides, conflicts), sides), parent];
  }
  return sides;
}

/** A dangling commit of `tree`, never referenced; its own identity, so a machine without one can measure. */
async function treeCommit(run, sha, tree, parents) {
  const identity = ["-c", "user.name=kj", "-c", "user.email=kj@localhost"];
  const res = await run([...identity, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "kj octopus baseline"]);
  if (res.exitCode !== 0) throw new Error(`git commit-tree for ${sha} failed: ${(res.stderr || "").trim()}`);
  return res.stdout.trim();
}

/**
 * HU-6379: the paths in conflict, each with the blobs the two sides of the merge hold there (fewer when a side lacks it: deleted or moved there), from
 * what `git merge-tree -z` prints after the tree: `<mode> <object> <stage>\t<path>` for each version of one (2 and 3 are the sides) and, after an empty
 * field, each message: how many paths it names, those paths, its kind (never translated) and its text. "", which no diff holds, stands for a conflict
 * that names none of them, such as a folder renamed to several.
 */
function conflictedPaths(fields) {
  const end = fields.indexOf("");
  const versions = Map.groupBy(fields.slice(0, end), (version) => version.slice(version.indexOf("\t") + 1));
  const paths = new Map([...versions].map(([path, held]) => [path, held.flatMap((version) => /^\d+ (\w+) [23]\t/.exec(version)?.[1] ?? [])]));
  const messages = fields.slice(end + 1);
  while (messages.length > 1) {
    const [, ...named] = messages.splice(0, Number(messages[0]) + 1);
    const [kind] = messages.splice(0, 2);
    if (kind.startsWith("CONFLICT") && !named.some((path) => paths.has(path))) paths.set("", []);
  }
  return paths.size > 0 ? paths : new Map([["", []]]);
}

async function mergedTree(run, sha, ours, theirs, conflicts) {
  // Unrelated histories too: --remerge-diff re-merges them over an empty base, and so does this.
  const res = await run(["merge-tree", "--write-tree", ...(conflicts ? ["-z"] : []), "--allow-unrelated-histories", ours, theirs]);
  const [first, ...rest] = (res.stdout || "").split(conflicts ? "\0" : "\n");
  const tree = first.trim();
  // Exit 1 is a merge with conflicts: the tree still comes first, its markers in it.
  if (![0, 1].includes(res.exitCode) || !/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new Error(`git merge-tree of ${sha} gave no tree: ${(res.stderr || "").trim()}`);
  }
  // One in conflict twice, in an octopus, has more than two sides: no pair of blobs tells them, as when a side lacks it.
  if (conflicts && res.exitCode === 1) for (const [path, sides] of conflictedPaths(rest)) conflicts.set(path, conflicts.has(path) ? [] : sides);
  return tree;
}
