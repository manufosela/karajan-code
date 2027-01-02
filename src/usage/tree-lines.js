// HU-4619: how many lines the working tree adds and removes against HEAD, new untracked files included,
// so kj code can put its coder's lines in the usage record (a difference of two counts, before and after).
import { KJ_STATE_PATHS } from "../hu/lane-kj-state.js";
import { LOCAL_ARTIFACTS, sharedByContract, sharedByRule } from "../review/gate-gitignore.js";
import { SUBMODULE_DIFF_ARG, SUBMODULE_TREE_ARG, withMovedSubmodules } from "../utils/git-diff-format.js";
import { lstatOf } from "../utils/plain-dir.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// kj's own state (run log, traces) is written during the call too; it is never the coder's work, tracked or not.
// HU-6430: the rest of .karajan counts as any other path when git tracks it or, untracked, when the contract or the repository's own .gitignore shares it (untrackedPaths).
const KJ_STATE = [...LOCAL_ARTIFACTS, ...KJ_STATE_PATHS].filter((p) => p.startsWith(".karajan/")).map((p) => p.replace(/\/$/, ""));
const NOT_KJ_STATE = ["--", ".", ...new Set([".kj", ...KJ_STATE].map((p) => `:(exclude)${p}`))];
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
  const untracked = untrackedPaths(projectDir).filter((file) => !file.endsWith("/"));
  return git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "HEAD", ...NOT_KJ_STATE], { maxBuffer: DIFF_BUFFER }) + untrackedDiff(projectDir, untracked);
};

// HU-5329: clean = nothing staged, changed or untracked; changes = one {status, path} per path in the tree against `base`, the index against HEAD or untracked ("A"); renames split, the tree's status first, a path gone from disk deleted.
const gitFields = (projectDir, args, opts = {}) => git(projectDir, [...args, "-z", ...NOT_KJ_STATE], opts).split("\0").filter(Boolean);
/** A path of .karajan with its folders, from the one right under .karajan down. */
const belowKarajan = (file) => file.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/")).slice(1);
/**
 * HU-6430: of these untracked files of .karajan, the ones the repository's own .gitignore shares (sharedByRule). git names the last rule of each path, and a
 * folder's only when asked for the folder; it exits 1 when no rule matches any: a file nothing ignores is not shared, it can be kj's state the .gitignore does not know.
 */
function sharedByRepo(projectDir, files) {
  const asked = [...new Set(files.flatMap(belowKarajan))];
  let fields = []; // four per path: the rule's file, its line, its pattern, the path
  try {
    fields = git(projectDir, ["check-ignore", "-v", "-z", "--no-index", "--stdin"], { input: asked.join("\0"), stdio: "pipe", maxBuffer: DIFF_BUFFER }).split("\0");
  } catch (err) { if (err.status !== 1) throw err; }
  const shared = new Set(fields.filter((_, i) => i % 4 === 3 && sharedByRule(fields[i - 3], fields[i - 1])));
  return files.filter((file) => belowKarajan(file).some((p) => shared.has(p)));
}
const untrackedPaths = (projectDir) => {
  const files = gitFields(projectDir, ["ls-files", "--others", "--exclude-standard"], { maxBuffer: DIFF_BUFFER });
  const unknown = files.filter((file) => /^\.karajan(?:\/|$)/.test(file) && !sharedByContract(file));
  if (!unknown.length) return files;
  const leftOut = new Set(unknown).difference(new Set(sharedByRepo(projectDir, unknown)));
  return files.filter((file) => !leftOut.has(file));
};
// HU-6430: git status is asked for the untracked files too, or it would not look for them inside a submodule; its own "??" rows are untrackedPaths' to judge.
export const treeIsClean = (projectDir) => gitFields(projectDir, ["status", "--porcelain", "--untracked-files=all"], { maxBuffer: DIFF_BUFFER }).every((row) => row.startsWith("?? ")) && !untrackedPaths(projectDir).length;
export const headCommit = (projectDir) => git(projectDir, ["rev-parse", "HEAD"]).trim();
// HU-6233: in a repository with no commit yet HEAD names nothing: the tree is judged against git's empty tree.
const baseOf = (projectDir, ref) => {
  if (ref !== "HEAD") return ref;
  try { git(projectDir, ["rev-parse", "--verify", "-q", "HEAD"]); return ref; } catch { return git(projectDir, ["hash-object", "-t", "tree", "--stdin"], { input: "", stdio: "pipe" }).trim(); }
};
// HU-6315: a submodule as withMovedSubmodules lists it for the person, or as the one option `submodules` says (SUBMODULE_TREE_ARG: what watches an agent).
const nameStatus = (projectDir, against, submodules, config = []) => {
  const refs = against.map((ref) => baseOf(projectDir, ref));
  const ask = (options) => gitFields(projectDir, [...config, "diff", ...options, "--relative", "--name-status", "--no-renames", ...refs], { maxBuffer: DIFF_BUFFER }).flatMap((status, i, all) => (i % 2 ? [] : [{ status, path: all[i + 1] }]));
  return submodules ? ask([submodules]) : withMovedSubmodules(ask, (change) => change.path);
};
// HU-6430: the tracked files `bitCounts` picks that differ from `base` once their executable bit counts, which git leaves out where it does not track it (core.fileMode false). A submodule has no bit.
const bitChanges = (projectDir, base, bitCounts) => nameStatus(projectDir, [base], "--ignore-submodules=all", ["-c", "core.fileMode=true"]).filter((change) => bitCounts(change.path));
export const treeChanges = (projectDir, base, { submodules, bitCounts } = {}) => [...nameStatus(projectDir, [base], submodules), ...(bitCounts ? bitChanges(projectDir, base, bitCounts) : []), ...nameStatus(projectDir, ["--cached", "HEAD"], submodules), ...untrackedPaths(projectDir).map((file) => ({ status: "A", path: file }))]
  .filter((c, i, all) => all.findIndex((o) => o.path === c.path) === i).map((c) => (fs.existsSync(path.join(projectDir, c.path)) ? c : { ...c, status: "D" }));
// HU-5828: the paths the tree holds apart from the index (an edit left unstaged, an untracked file), and the ones the index stages against HEAD.
export const unstagedPaths = (projectDir) => [...withMovedSubmodules((options) => gitFields(projectDir, ["diff", ...options, "--relative", "--name-only", "--no-renames"])), ...untrackedPaths(projectDir)];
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
  const stat = lstatOf(full);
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
  const listed = [...gitFields(projectDir, [...diff, "--name-only", "HEAD"], opts), ...untrackedPaths(projectDir)];
  const onDisk = listed.map((file) => `${file}\t${diskPrint(path.join(projectDir, file))}`);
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
  for (const file of untrackedPaths(projectDir)) {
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
