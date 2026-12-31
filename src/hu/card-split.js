// HU-6282: a card is being split when the size limit blocks, the staged diff fits in both limits and the uncommitted work
// as a whole does not: the staged part is reviewed and committed, the rest waits for the next commit. Reads only.
import { SUBMODULE_DIFF_ARG, withMovedSubmodules } from "../utils/git-diff-format.js";
import { execFileSync } from "node:child_process";
import { loadConfig } from "../config.js";
import { loadUsableProjectConfig } from "../config/loader.js";
import { uncommittedSize } from "../commands/pr-size.js";
import { commitSizeLimit } from "../review/commit-budget.js";
import { waitingPaths } from "./card-cycle.js";

// review-gate.js reaches card-flow.js through board-sync.js: loaded when asked, the cycle cannot catch a module half loaded.
const stagedSizeRefusal = async (args) => (await import("../commands/review-gate.js")).stagedSizeRefusal(args);

const hasStaged = (projectDir) => {
  try { execFileSync("git", ["diff", SUBMODULE_DIFF_ARG, "--cached", "--quiet"], { cwd: projectDir, stdio: "ignore" }); return false; } catch { return true; }
};

/** The paths git lists for `diff` (NUL-separated, renames off), the lists kj commit compares: they are not quoted, so an accent is no change. */
const changedPaths = (projectDir, flags) =>
  execFileSync("git", ["diff", ...flags, "--name-only", "--no-renames", "-z"], { cwd: projectDir, encoding: "utf8" }).split("\0").filter(Boolean);

/** HU-6282: a staged path that also has unstaged changes is no split: kj commit takes whole files only (assertIndexIsTheReview). */
const stagedWithUnstaged = (projectDir) => {
  const unstaged = new Set(withMovedSubmodules((options) => changedPaths(projectDir, options)));
  return changedPaths(projectDir, [SUBMODULE_DIFF_ARG, "--cached"]).some((path) => unstaged.has(path));
};

/**
 * The config kj review --staged decides with: loadConfig's merge of the person's, the project's and the local file. When
 * that loader cannot give one (it refuses a project config with no global one), the project's own file, as before.
 */
const splitConfig = async (projectDir) => {
  try {
    return (await loadConfig(projectDir)).config;
  } catch {
    return (await loadUsableProjectConfig(projectDir)) ?? {};
  }
};

/**
 * Whether the card is being split. `beside` is the work beyond the staged diff: with none, or nothing staged, nothing is
 * measured. The config is splitConfig's, so kj next, kj commit, the step gate and the cycle agree with kj review --staged.
 */
export async function cardSplitting(projectDir, beside, cardId = null) {
  if (!beside.length || !hasStaged(projectDir) || stagedWithUnstaged(projectDir)) return false;
  const config = await splitConfig(projectDir);
  // HU-6364: the parts a split recorded as waiting are a split whatever their lines add up to.
  const waiting = new Set(cardId ? waitingPaths(projectDir, cardId) : []);
  if (beside.every((path) => waiting.has(path))) return !(await stagedSizeRefusal({ config, projectDir }));
  const budget = commitSizeLimit({ projectDir, config, ci: true });
  if (!budget.block || (budget.limit <= 0 && !budget.fromWorkflow)) return false;
  if (await stagedSizeRefusal({ config, projectDir })) return false;
  const whole = await uncommittedSize(projectDir);
  return whole.codeBudget > budget.limit || whole.testBudget > budget.testLimit;
}

/** HU-6282: what kj next names as waiting for the next commit: the paths outside the index of a code_written card being split, else null. */
export const splitWaiting = async (projectDir, state, outside, cardId = null) =>
  (state === "code_written" && (await cardSplitting(projectDir, outside, cardId)) ? outside : null);
