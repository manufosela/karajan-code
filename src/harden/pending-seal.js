// HU-6213: the files only a person commits (kj harden --commit) that kj harden wrote and nobody committed yet. kj harden
// records the sha256 and the executable bit of each one it wrote in .karajan/harness (git-ignored, out of the agents' reach);
// a path is pending while git shows it uncommitted (untracked or changed against HEAD) with exactly those bytes and, where
// git tracks it (core.fileMode), that bit, on disk and, when a change to it is staged, in the index too. Anything else
// counts as today.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSealedConfig } from "./supervisor-commit.js";
import { ABSENT, ownedByKj, readOwnership } from "../environment/contract-ownership.js";

export const PENDING_SEAL_FILE = ".karajan/harness/pending-seal.json";
export const UNSEALED_NOTICE = "kj: this installation is not sealed yet: the files kj wrote stay out of the card; a person seals them by typing kj harden --commit in their own terminal";

const KARAJAN_PREFIX = ".karajan/";
const HOOKS_PREFIX = `${KARAJAN_PREFIX}hooks/`;
const isSealOnly = (file) => file.startsWith(HOOKS_PREFIX) || isSealedConfig(file);
/** A file kj keeps under .karajan/ that no seal covers (its rules, its lock): while untracked it is kj's, not a card's. */
export const isKjOwnFile = (file) => file.startsWith(KARAJAN_PREFIX) && !isSealOnly(file);
// A porcelain index letter that stages nothing: the index holds HEAD's version, or the path is untracked.
const NOTHING_STAGED = new Set([" ", "?"]);

/** git in projectDir with literal pathspecs: its output as text, or as raw bytes with encoding "buffer" (a blob, read whole). */
const git = (projectDir, args, encoding = "utf8") => execFileSync("git", args, {
  cwd: projectDir, encoding, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" },
});

const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Whether git tracks the executable bit here: core.fileMode, true unless set false (git init sets it so on Windows). */
const tracksMode = (projectDir) => git(projectDir, ["config", "--type=bool", "--default=true", "core.fileMode"]).trim() === "true";

/** projectDir's path from the repository's root, "app/" ("" at the root): git status and git diff name paths from there. */
export const repoPrefix = (projectDir) => git(projectDir, ["rev-parse", "--show-prefix"]).replace(/\r?\n$/, "");

/** The file on disk as kj records it, {sha256, executable} (git's bit: the owner's), or null when it is not a regular file kj can read. */
function diskState(projectDir, file) {
  const full = path.join(projectDir, file);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  return { sha256: sha256Of(fs.readFileSync(full)), executable: (stat.mode & 0o100) !== 0 };
}

/** Whether `state` (on disk or in the index) holds the recorded entry: its bytes and, when git tracks it, its executable bit. */
const holds = (entry, state, withMode) => state?.sha256 === entry.sha256 && (!withMode || state.executable === entry.executable);
// A recorded entry: the sha256 of the bytes and the executable bit kj wrote. One without the bit is no entry.
const isEntry = (entry) => /^[0-9a-f]{64}$/.test(String(entry?.sha256)) && typeof entry.executable === "boolean";

/** The recorded {path: {sha256, executable}}, or an empty one when there is no record or it cannot be read. */
function readRecord(projectDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(projectDir, PENDING_SEAL_FILE), "utf8"));
    const files = parsed?.files;
    if (!files || typeof files !== "object" || Array.isArray(files)) return {};
    return Object.fromEntries(Object.entries(files).filter(([file, entry]) => isSealOnly(file) && isEntry(entry)));
  } catch {
    return {};
  }
}

/**
 * Records the seal-only files kj harden wrote in this run, or found copied into a lane from the main checkout (HU-6214),
 * at their bytes and executable bit on disk; an earlier entry stays only while the file still holds what was recorded
 * for it. Paths outside the seal-only set are never recorded.
 */
export function recordPendingSeal(projectDir, written) {
  const withMode = tracksMode(projectDir);
  const kept = Object.entries(readRecord(projectDir)).filter(([file, entry]) => holds(entry, diskState(projectDir, file), withMode));
  const fresh = written.filter(isSealOnly).map((file) => [file, diskState(projectDir, file)]).filter(([, state]) => state);
  const files = Object.fromEntries([...kept, ...fresh].toSorted(([a], [b]) => a.localeCompare(b)));
  const target = path.join(projectDir, PENDING_SEAL_FILE);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify({ files }, null, 2)}\n`);
  return Object.keys(files);
}

/**
 * The paths git shows uncommitted (untracked but not ignored, or changed against HEAD) among `files`, each mapped to
 * whether the index stages a change to it. A staged deletion with the file back on disk is two entries: both are read.
 * Porcelain names each path from the repository's root; the map, like the record, from projectDir.
 */
export function uncommitted(projectDir, files) {
  const prefix = repoPrefix(projectDir);
  const status = git(projectDir, ["status", "--porcelain", "--untracked-files=all", "--no-renames", "-z", "--", ...files]);
  const open = new Map();
  for (const entry of status.split("\0").filter(Boolean)) {
    const file = entry.slice(3 + prefix.length); // every pathspec is under projectDir
    open.set(file, open.get(file) === true || !NOTHING_STAGED.has(entry[0]));
  }
  return open;
}

/** The file as the index holds it, {sha256, executable} from its blob read raw and its mode, or null when it holds no file there. */
export function indexState(projectDir, file) {
  const entry = git(projectDir, ["ls-files", "--stage", "-z", "--", file]).split("\0").find((line) => line.endsWith(`\t${file}`));
  const [mode, oid, stage] = entry ? entry.split("\t")[0].split(" ") : [];
  if (stage !== "0" || !mode.startsWith("100")) return null; // a conflict, a link or a submodule: no file's bytes
  return { sha256: sha256Of(git(projectDir, ["cat-file", "blob", oid], "buffer")), executable: mode === "100755" };
}

/**
 * HU-6213: the seal-only paths kj harden wrote that are still uncommitted as it wrote them (bytes and, where git tracks
 * it, executable bit): on disk and, when a change to them is staged, in the index as well. A staged edit, deletion or
 * change of mode is the card's work, kj's bytes on disk or not.
 */
export function pendingSeal(projectDir) {
  const recorded = readRecord(projectDir);
  const files = Object.keys(recorded);
  if (!files.length) return [];
  const open = uncommitted(projectDir, files);
  const withMode = tracksMode(projectDir);
  const holdsRecorded = (file) => holds(recorded[file], diskState(projectDir, file), withMode)
    && (!open.get(file) || holds(recorded[file], indexState(projectDir, file), withMode));
  return files.filter((file) => open.has(file) && holdsRecorded(file));
}

/**
 * HU-6277: the contract files kj env install wrote and nobody committed (contract-ownership.js) that still hold the bytes
 * it recorded, or are still gone when it removed them: on disk and, when a change to them is staged, in the index too.
 */
function ownedContract(projectDir) {
  const recorded = readOwnership(projectDir);
  const files = Object.keys(recorded);
  if (!files.length) return [];
  const open = uncommitted(projectDir, files);
  const inIndex = (file) => (indexState(projectDir, file)?.sha256 ?? ABSENT) === recorded[file];
  return [...ownedByKj(projectDir, open.keys())].filter((file) => !open.get(file) || inIndex(file));
}

/** The paths (or {path} changes) that are the card's work: the pending seal-only files and kj's own contract left out. */
export function withoutPendingSeal(projectDir, entries) {
  const pending = new Set([...pendingSeal(projectDir), ...ownedContract(projectDir)]);
  if (!pending.size) return entries;
  return entries.filter((entry) => !pending.has(typeof entry === "string" ? entry : entry.path));
}

/** The unsealed notice when there is something to seal, else null. */
export const unsealedNotice = (projectDir) => (pendingSeal(projectDir).length ? UNSEALED_NOTICE : null);
