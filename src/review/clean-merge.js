/**
 * KJC-BUG-0391: "Update branch" puts a merge of the base on top of a PR. A
 * clean merge brings no work of the PR: its tree is exactly what git merges
 * from its parents, so it needs no cross-AI verdict. A merge whose tree differs
 * (conflicts resolved by hand, or anything slipped in) is work and still needs
 * one. Exit codes only, never git's messages, which follow the user's language.
 */
import { runCommand } from "../utils/process.js";
import { lastMergeSides } from "./range-commits.js";

/** The parents of commit `sha`, in git's order (HU-6057: a verdict of a merge's resolution counts for those alone). */
export async function commitParents(projectDir, sha, run = runCommand) {
  const parents = await run("git", ["-C", projectDir, "rev-list", "--parents", "-n", "1", sha]);
  if (parents.exitCode !== 0) throw new Error(`git rev-list ${sha.slice(0, 7)} failed: ${(parents.stderr || "").trim()}`);
  return parents.stdout.trim().split(/\s+/).slice(1);
}

/**
 * True when `sha` is a merge whose tree is the clean merge of its parents, as git merges them with the settings `run` gives it.
 * HU-6379: whether a commit of a pull request needs no verdict is isAutomaticMerge's to say (merge-scope.js), the same on every machine. The
 * merge is the one its review is measured from (remergedTree): an octopus is folded parent by parent, and unrelated histories merge too.
 */
export async function isCleanMerge(projectDir, sha, run = runCommand) {
  const git = (...args) => run("git", ["-C", projectDir, ...args]);
  const ids = await commitParents(projectDir, sha, run);
  if (ids.length < 2) return false;
  const conflicts = new Map();
  const sides = await lastMergeSides((args) => git(...args), sha, ids, conflicts);
  // Exit 1 means conflicts, as does any met folding an octopus: the merge commit then holds a resolution, which is work.
  const merged = await git("merge-tree", "--write-tree", "--allow-unrelated-histories", ...sides);
  if (merged.exitCode !== 0 || conflicts.size > 0) return false;
  const tree = await git("rev-parse", `${sha}^{tree}`);
  if (tree.exitCode !== 0) throw new Error(`git rev-parse ${sha.slice(0, 7)} failed: ${(tree.stderr || "").trim()}`);
  return merged.stdout.trim().split("\n")[0] === tree.stdout.trim();
}
