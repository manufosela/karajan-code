// HU-6159: the pull request of the current branch is the one opened from it. `gh pr view` with no branch reads the PR of the
// branch the current one tracks: a branch made from a merged PR's reads that PR, one pushed without -u sees none, and one
// renamed on this clone reads its own PR under the old name.
import { execFileSync } from "node:child_process";

const NO_PR = /no pull requests? found/i;

/** Whether gh's words say the branch has no pull request. */
export const isNoPr = (text) => NO_PR.test(text ?? "");

/** The current branch's name, or null on a detached HEAD (or outside a repo). */
export function currentBranch(projectDir) {
  try {
    return execFileSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** Whether a local branch is named `name`: git's "no such ref" is no, any other git failure throws. */
function hasLocalBranch(projectDir, name) {
  try {
    execFileSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${name}`], { cwd: projectDir, stdio: ["ignore", "ignore", "pipe"] });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

/**
 * The PR of the current branch with `fields`, or null for none. `ask(args)` runs `gh <args>` and answers the parsed PR, null
 * when gh finds none, and throws on any other failure. gh is asked as it always was (plus headRefName and state); a PR of
 * another head branch, or none, is asked again by the branch's name. The PR whose head is the branch's name wins. With none,
 * the tracked PR of another head counts only while OPEN and when no local branch has its head's name (the branch was renamed
 * from it); a merged or closed one never does. Detached: asked as before.
 */
export async function branchPullRequest({ projectDir, fields, ask }) {
  const branch = currentBranch(projectDir);
  if (!branch) return ask(["pr", "view", "--json", fields.join(",")]);
  const json = ["--json", [...new Set([...fields, "headRefName", "state"])].join(",")];
  const tracked = await ask(["pr", "view", ...json]);
  // An answer that names no head branch cannot be told apart: it is taken as gh gave it, as before HU-6159.
  if (tracked && (tracked.headRefName === branch || typeof tracked.headRefName !== "string")) return tracked;
  const named = await ask(["pr", "view", branch, ...json]);
  if (named?.headRefName === branch) return named;
  return tracked?.state === "OPEN" && !hasLocalBranch(projectDir, tracked.headRefName) ? tracked : null;
}

/** An ask over a runner that answers gh's stdout and throws its error (with stderr) on failure. */
export const askThrowing = (run) => async (args) => {
  try {
    return JSON.parse(await run(args));
  } catch (error) {
    if (isNoPr(error.stderr)) return null;
    throw error;
  }
};

/** An ask over runCommand ({ exitCode, stdout, stderr }): a failure throws with gh's own words. */
export const askResult = (run, projectDir) => async (args) => {
  const res = await run("gh", args, { cwd: projectDir });
  if (res.exitCode === 0) return JSON.parse(res.stdout);
  const reason = (res.stderr || res.stdout || "").trim();
  if (isNoPr(reason)) return null;
  throw new Error(reason || "gh pr view failed");
};
