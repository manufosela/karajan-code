/**
 * HU-6107: whether a directory is a lane, in a module of its own so that the CLI ledger takes it without importing
 * the RAG card ledger, which imports the CLI ledger: no import cycle.
 */
import { execFileSync } from "node:child_process";

/** A linked worktree: `git rev-parse --git-dir` differs from `--git-common-dir`. */
export function isLane(dir) {
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const [gitDir, common] = out.trim().split("\n");
    return Boolean(gitDir) && Boolean(common) && gitDir !== common;
  } catch { return false; }
}
