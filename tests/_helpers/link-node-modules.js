import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const VITEST_BIN = process.platform === "win32" ? "vitest.cmd" : "vitest";

function resolveRepoNodeModules(repoRoot = REPO_ROOT) {
  const candidates = [path.join(repoRoot, "node_modules")];
  try {
    if (fs.lstatSync(path.join(repoRoot, ".git")).isFile()) {
      const commonDir = execFileSync("git", ["-C", repoRoot, "rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
      candidates.push(path.resolve(repoRoot, commonDir, "..", "node_modules"));
    }
  } catch { /* not a linked worktree */ }
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, ".bin", VITEST_BIN))) return fs.realpathSync(candidate);
  }
  throw new Error(`Cannot link node_modules: vitest binary not found under ${candidates.join(" or ")}`);
}

function excludePath(projectDir) {
  const dotGit = path.join(projectDir, ".git");
  if (!fs.existsSync(dotGit)) return null;
  if (fs.lstatSync(dotGit).isDirectory()) return path.join(dotGit, "info", "exclude");
  const commonDir = execFileSync("git", ["-C", projectDir, "rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
  return path.resolve(projectDir, commonDir, "info", "exclude");
}

/** Links this repository's node_modules into projectDir and excludes the link in git's info/exclude. */
export function linkRepoNodeModules(projectDir, { repoRoot = REPO_ROOT } = {}) {
  const sourceModules = resolveRepoNodeModules(repoRoot);
  const linkPath = path.join(projectDir, "node_modules");
  const existing = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (existing) {
    const sameTarget = existing.isSymbolicLink() && fs.existsSync(linkPath) && fs.realpathSync(linkPath) === sourceModules;
    if (!sameTarget) throw new Error(`Cannot link node_modules: ${linkPath} already exists`);
  } else {
    fs.symlinkSync(sourceModules, linkPath, process.platform === "win32" ? "junction" : "dir");
  }
  const excludeFile = excludePath(projectDir);
  if (excludeFile) {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    const content = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : "";
    if (!content.split(/\r?\n/).includes("node_modules")) {
      const prefix = content && !content.endsWith("\n") ? "\n" : "";
      fs.writeFileSync(excludeFile, `${content}${prefix}node_modules\n`);
    }
  }
  return { sourceModules, linkPath, excludeFile };
}
