/**
 * HU-6107: the branch checked out in a directory, read synchronously so the RAG ledgers can tell which card a query
 * was asked for: one card, one branch.
 */
import { execFileSync } from "node:child_process";

/** The short name of the branch checked out in `dir`; null on a detached HEAD or where git cannot answer. */
export function checkedOutBranch(dir) {
  try {
    const out = execFileSync("git", ["-C", dir, "symbolic-ref", "--quiet", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim() || null;
  } catch { return null; }
}
