// HU-6213, HU-6277: what git holds for a path besides the file on disk: whether it is uncommitted, whether the index stages
// a change to it, and the bytes and executable bit its index entry holds. Every pathspec is literal.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

// A porcelain index letter that stages nothing: the index holds HEAD's version, or the path is untracked.
const NOTHING_STAGED = new Set([" ", "?"]);

/** git in projectDir with literal pathspecs: its output as text, or as raw bytes with encoding "buffer" (a blob, read whole). */
const git = (projectDir, args, encoding = "utf8") => execFileSync("git", args, {
  cwd: projectDir, encoding, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C" },
});

/** The line git died on, the first "fatal:" of its stderr: a warning or a trace can come before it. */
const fatalLine = (err) => String(err.stderr).split("\n").find((line) => line.startsWith("fatal: ")) ?? "";

/**
 * HU-6396: whether projectDir is in a repository; git's refusal for any other reason (a folder of another owner, a .git that
 * links to a repository that is gone) is thrown. Only the start of git's line tells them apart: a path in it can hold any words.
 */
export function inRepository(projectDir) {
  try {
    git(projectDir, ["rev-parse", "--git-dir"]);
    return true;
  } catch (err) {
    if (/^fatal: not a git repository \(or any/i.test(fatalLine(err))) return false; // "(or any of the parent directories)" or "(or any parent up to mount point /mnt)"
    throw err;
  }
}

export const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Whether git tracks the executable bit here: core.fileMode, true unless set false (git init sets it so on Windows). */
export const tracksMode = (projectDir) => git(projectDir, ["config", "--type=bool", "--default=true", "core.fileMode"]).trim() === "true";

/** projectDir's path from the repository's root, "app/" ("" at the root): git status and git diff name paths from there. */
export const repoPrefix = (projectDir) => git(projectDir, ["rev-parse", "--show-prefix"]).replace(/\r?\n$/, "");

/** HU-6396: the root of the worktree projectDir is in: `git add -A` stages all of it, from a subfolder too. */
export const repoRoot = (projectDir) => git(projectDir, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "");

/**
 * The paths git shows uncommitted (untracked but not ignored, or changed against HEAD) among `files`, each mapped to
 * whether the index stages a change to it. A staged deletion with the file back on disk is two entries: both are read.
 * Porcelain names each path from the repository's root; the map, like the record, from projectDir.
 * HU-6396: with no optional locks git answers without rewriting the index: a command that stops says it wrote nothing.
 * HU-6430: `withMode` counts the executable bit even where git does not track it (core.fileMode false).
 */
export function uncommitted(projectDir, files, { withMode = false } = {}) {
  const prefix = repoPrefix(projectDir);
  const config = withMode ? ["-c", "core.fileMode=true"] : [];
  const status = git(projectDir, [...config, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--no-renames", "-z", "--", ...files]);
  const open = new Map();
  for (const entry of status.split("\0").filter(Boolean)) {
    const file = entry.slice(3 + prefix.length); // every pathspec is under projectDir
    open.set(file, open.get(file) === true || !NOTHING_STAGED.has(entry[0]));
  }
  return open;
}

/** Whether the index holds any entry at `file`: a file, a link, a submodule or a conflict (indexState is null for the last three). */
export const hasIndexEntry = (projectDir, file) => git(projectDir, ["ls-files", "--stage", "-z", "--", file]).split("\0").some((line) => line.endsWith(`\t${file}`));

/**
 * Whether the index stages a change of `file`'s executable bit against HEAD (git update-index --chmod), which git keeps
 * even with core.fileMode false: a path HEAD lacks, or a repository with no commit yet, holds it not executable.
 */
export function stagesModeChange(projectDir, file) {
  const [head, index] = git(projectDir, ["diff", "--cached", "--raw", "--no-renames", "-z", "--", file]).slice(1).split(" ");
  return (head === "100755") !== (index === "100755");
}

/** The file as the index holds it, {sha256, executable} from its blob read raw and its mode, or null when it holds no file there. */
export function indexState(projectDir, file) {
  const entry = git(projectDir, ["ls-files", "--stage", "-z", "--", file]).split("\0").find((line) => line.endsWith(`\t${file}`));
  const [mode, oid, stage] = entry ? entry.split("\t")[0].split(" ") : [];
  if (stage !== "0" || !mode.startsWith("100")) return null; // a conflict, a link or a submodule: no file's bytes
  return { sha256: sha256Of(git(projectDir, ["cat-file", "blob", oid], "buffer")), executable: mode === "100755" };
}
