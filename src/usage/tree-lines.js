// HU-4619: how many lines the working tree adds and removes against HEAD, new untracked files included,
// so kj code can put its coder's lines in the usage record (a difference of two counts, before and after).
import { SUBMODULE_DIFF_ARG, SUBMODULE_TREE_ARG, withMovedSubmodules } from "../utils/git-diff-format.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// kj's own state (run log, traces) is written during the call too; it is never the coder's work.
const NOT_KJ_STATE = ["--", ".", ":(exclude).kj", ":(exclude).karajan"];
const git = (projectDir, args, opts = {}) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
// HU-5926: the tree's diff, its new files included, can outgrow execFileSync's 1 MiB default.
const DIFF_BUFFER = 64 * 1024 * 1024;

function textLines(file) {
  const content = fs.readFileSync(file, "utf8");
  if (content.includes("\0")) return 0;
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

/**
 * HU-5926: the untracked files as git diffs them once added with --intent-to-add, through a throwaway index and object
 * directory (git add writes the empty blob there), so the person's index and repository are never written. Git lstats
 * each path (a symlink shows the path it holds, never the file or directory it points to) and quotes the names; a file
 * that adds no line (empty or binary) has no hunk and stays out.
 */
function untrackedDiff(projectDir, files) {
  if (!files.length) return "";
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kj-untracked-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index"), GIT_LITERAL_PATHSPECS: "1" };
  try {
    fs.mkdirSync(path.join(scratch, "objects"));
    const quarantine = { ...env, GIT_OBJECT_DIRECTORY: path.join(scratch, "objects") };
    git(projectDir, ["add", "--intent-to-add", "--pathspec-from-file=-", "--pathspec-file-nul"], { env: quarantine, input: files.join("\0"), stdio: "pipe" });
    const diff = git(projectDir, ["diff", "--no-color"], { env, maxBuffer: DIFF_BUFFER });
    return diff.split(/^(?=diff --git )/m).filter((file) => /^@@ /m.test(file)).join("");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * HU-4872, HU-5926: the unified diff of the tree against HEAD, tracked files first, then the untracked ones as new
 * files. An untracked nested repository ("dir/") is another repository's tree, not a file of this one: it stays out.
 */
export const treeDiff = (projectDir) => {
  const untracked = git(projectDir, ["ls-files", "--others", "--exclude-standard", "-z", ...NOT_KJ_STATE]).split("\0").filter((file) => file && !file.endsWith("/"));
  return git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "HEAD", ...NOT_KJ_STATE], { maxBuffer: DIFF_BUFFER }) + untrackedDiff(projectDir, untracked);
};

// HU-5329: clean = nothing staged, changed or untracked; changes = one {status, path} per path in the tree against `base`, the index against HEAD or untracked ("A"); renames split, the tree's status first, a path gone from disk deleted.
const gitFields = (projectDir, args, opts = {}) => git(projectDir, [...args, "-z", ...NOT_KJ_STATE], opts).split("\0").filter(Boolean);
export const treeIsClean = (projectDir) => !gitFields(projectDir, ["status", "--porcelain", "--untracked-files=all"]).length;
export const headCommit = (projectDir) => git(projectDir, ["rev-parse", "HEAD"]).trim();
// HU-6233: in a repository with no commit yet HEAD names nothing: the tree is judged against git's empty tree.
const baseOf = (projectDir, ref) => {
  if (ref !== "HEAD") return ref;
  try { git(projectDir, ["rev-parse", "--verify", "-q", "HEAD"]); return ref; } catch { return git(projectDir, ["hash-object", "-t", "tree", "--stdin"], { input: "", stdio: "pipe" }).trim(); }
};
// HU-6315: a submodule as withMovedSubmodules lists it for the person, or as the one option `submodules` says (SUBMODULE_TREE_ARG: what watches an agent).
const nameStatus = (projectDir, against, submodules) => {
  const refs = against.map((ref) => baseOf(projectDir, ref));
  const ask = (options) => gitFields(projectDir, ["diff", ...options, "--relative", "--name-status", "--no-renames", ...refs]).flatMap((status, i, all) => (i % 2 ? [] : [{ status, path: all[i + 1] }]));
  return submodules ? ask([submodules]) : withMovedSubmodules(ask, (change) => change.path);
};
export const treeChanges = (projectDir, base, { submodules } = {}) => [...nameStatus(projectDir, [base], submodules), ...nameStatus(projectDir, ["--cached", "HEAD"], submodules), ...gitFields(projectDir, ["ls-files", "--others", "--exclude-standard"]).map((file) => ({ status: "A", path: file }))]
  .filter((c, i, all) => all.findIndex((o) => o.path === c.path) === i).map((c) => (fs.existsSync(path.join(projectDir, c.path)) ? c : { ...c, status: "D" }));
// HU-5828: the paths the tree holds apart from the index (an edit left unstaged, an untracked file), and the ones the index stages against HEAD.
export const unstagedPaths = (projectDir) => [...withMovedSubmodules((options) => gitFields(projectDir, ["diff", ...options, "--relative", "--name-only", "--no-renames"])), ...gitFields(projectDir, ["ls-files", "--others", "--exclude-standard"])];
export const stagedPaths = (projectDir) => gitFields(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--relative", "--name-only", "--no-renames", "--cached", "HEAD"]);

/**
 * HU-6364: the staged diff as it would be with `paths` staged too, as they are on disk (even one git ignores), read through a
 * throwaway copy of the index, so the person's is never written. The copy keeps its time: by it git knows which entries to read again.
 */
export function stagedDiffWith(projectDir, paths) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kj-index-copy-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index"), GIT_LITERAL_PATHSPECS: "1" };
  try {
    const index = path.resolve(projectDir, git(projectDir, ["rev-parse", "--git-path", "index"]).trim());
    fs.cpSync(index, env.GIT_INDEX_FILE, { preserveTimestamps: true });
    git(projectDir, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: paths.join("\0"), stdio: "pipe" });
    return git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--cached"], { env, maxBuffer: DIFF_BUFFER });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// HU-6104: a path on disk as git reads it: its mode and a hash of a file's bytes, of a symlink's target (never the file it
// points to) or of a directory's own treeStamp (a submodule's, a nested repository's); "gone" when nothing is there.
function diskPrint(full) {
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return "gone";
  const mode = stat.mode.toString(8);
  if (stat.isFile()) return `${mode}:${sha256(fs.readFileSync(full))}`;
  if (stat.isSymbolicLink()) return `${mode}:${sha256(fs.readlinkSync(full))}`;
  return stat.isDirectory() ? `${mode}:${sha256(treeStamp(full))}` : mode; // a fifo is never opened: it would block
}
/**
 * HU-6104: a stamp of the tree against HEAD: HEAD's commit, the index's entry (mode, blob) of each path it stages and,
 * apart, each path the tree changes or adds as git reads it on disk (diskPrint), so a change staged, written, committed,
 * or staged and then undone on disk changes it. Throws outside a git repo with a commit or on a path it cannot read.
 */
export function treeStamp(projectDir) {
  const opts = { maxBuffer: DIFF_BUFFER };
  const diff = ["diff", "--relative", "--no-renames", SUBMODULE_TREE_ARG]; // a submodule counts whatever its config ignores
  const staged = gitFields(projectDir, [...diff, "--cached", "--raw", "--no-abbrev", "HEAD"], opts)
    .flatMap((entry, i, all) => (i % 2 ? [] : [`${all[i + 1]}\tindex ${entry}`]));
  const listed = [[...diff, "--name-only", "HEAD"], ["ls-files", "--others", "--exclude-standard"]];
  const onDisk = listed.flatMap((args) => gitFields(projectDir, args, opts)).map((file) => `${file}\t${diskPrint(path.join(projectDir, file))}`);
  return [headCommit(projectDir), ...staged, ...onDisk].join("\n");
}

/** {added, removed} of the tree against HEAD; binary files count 0. Throws outside a git repo with a commit. */
export function treeLines(projectDir) {
  let added = 0;
  let removed = 0;
  for (const row of git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--numstat", "HEAD", ...NOT_KJ_STATE]).split("\n").filter(Boolean)) {
    const [plus, minus] = row.split("\t");
    if (plus === "-") continue;
    added += Number(plus);
    removed += Number(minus);
  }
  for (const file of git(projectDir, ["ls-files", "--others", "--exclude-standard", "-z", ...NOT_KJ_STATE]).split("\0").filter(Boolean)) {
    added += textLines(path.join(projectDir, file));
  }
  return { added, removed };
}

/** A measure for the coder's call: the lines it added and removed since `before`, never below zero. */
export function linesSince(projectDir, before) {
  return () => {
    const after = treeLines(projectDir);
    return { linesAdded: Math.max(0, after.added - before.added), linesRemoved: Math.max(0, after.removed - before.removed) };
  };
}
