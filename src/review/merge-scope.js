import { commitParents } from "./clean-merge.js";
import { remergedTree } from "./range-commits.js";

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
 * @returns {Promise<{parents: string[], from: string}>}
 */
export async function commitBaseline(projectDir, sha, run) {
  const parents = await commitParents(projectDir, sha, run);
  if (parents.length < 2) return { parents, from: `${sha}^` };
  const git = (args) => run("git", ["-C", projectDir, ...args]);
  return { parents, from: await remergedTree(git, sha, parents.slice(2)) };
}
