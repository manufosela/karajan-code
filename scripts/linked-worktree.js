import { statSync } from "node:fs";
import path from "node:path";

/** HU-6284: whether `dir` is the root of a linked git worktree (a kj lane): its `.git` is a file. */
export function insideLinkedWorktree(dir) {
  try {
    return statSync(path.join(dir, ".git")).isFile();
  } catch {
    return false;
  }
}
