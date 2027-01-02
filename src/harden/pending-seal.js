// HU-6213: the files only a person commits (kj harden --commit) that kj harden wrote and nobody committed yet. kj harden
// records the sha256 and the executable bit of each one it wrote in .karajan/harness (git-ignored, out of the agents' reach);
// a path is pending while git shows it uncommitted (untracked or changed against HEAD) with exactly those bytes and, where
// git tracks it (core.fileMode), that bit, on disk and, when a change to it is staged, in the index too. Anything else
// counts as today.
import fs from "node:fs";
import path from "node:path";
import { isSealedConfig } from "./supervisor-commit.js";
import { ownedByKj, readOwnership } from "../environment/contract-ownership.js";
import { indexState, sha256Of, tracksMode, uncommitted } from "../git/index-state.js";
import { lstatOf } from "../utils/plain-dir.js";

export { indexState, repoPrefix, uncommitted } from "../git/index-state.js"; // read from here too, as before they moved (HU-6277)
export const PENDING_SEAL_FILE = ".karajan/harness/pending-seal.json";
export const UNSEALED_NOTICE = "kj: this installation is not sealed yet: the files kj wrote stay out of the card; a person seals them by typing kj harden --commit in their own terminal";

const KARAJAN_PREFIX = ".karajan/";
const HOOKS_PREFIX = `${KARAJAN_PREFIX}hooks/`;
const isSealOnly = (file) => file.startsWith(HOOKS_PREFIX) || isSealedConfig(file);
/** A file kj keeps under .karajan/ that no seal covers (its rules, its lock): while untracked it is kj's, not a card's. */
export const isKjOwnFile = (file) => file.startsWith(KARAJAN_PREFIX) && !isSealOnly(file);

/** The file on disk as kj records it, {sha256, executable} (git's bit: the owner's), or null when it is not a regular file kj can read. */
function diskState(projectDir, file) {
  const full = path.join(projectDir, file);
  const stat = lstatOf(full);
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
 * HU-6213: the seal-only paths kj harden wrote that are still uncommitted as it wrote them (bytes and, where git tracks
 * it, executable bit): on disk and, when a change to them is staged, in the index as well. A staged edit, deletion or
 * change of mode is the card's work, kj's bytes on disk or not. HU-6430: `withMode` counts the bit, in both, whether git tracks it or not.
 */
export function pendingSeal(projectDir, { withMode = false } = {}) {
  const recorded = readRecord(projectDir);
  const files = Object.keys(recorded);
  if (!files.length) return [];
  const open = uncommitted(projectDir, files, { withMode });
  const bitCounts = withMode || tracksMode(projectDir); // git update-index --chmod stages a bit that git does not track on disk
  const holdsRecorded = (file) => holds(recorded[file], diskState(projectDir, file), bitCounts)
    && (!open.get(file) || holds(recorded[file], indexState(projectDir, file), bitCounts));
  return files.filter((file) => open.has(file) && holdsRecorded(file));
}

/**
 * HU-6277: the contract files kj env install wrote and nobody committed (contract-ownership.js) that still hold the bytes
 * it recorded, or are still gone when it removed them, on disk and in the index (ownedByKj). The seal-only ones are
 * pendingSeal's alone, which reads their executable bit too: a hook kj wrote whose bit changed is the card's work.
 */
function ownedContract(projectDir) {
  const files = Object.keys(readOwnership(projectDir)).filter((file) => !isSealOnly(file));
  return files.length ? [...ownedByKj(projectDir, uncommitted(projectDir, files).keys())] : [];
}

/** The paths (or {path} changes) that are the card's work: the pending seal-only files and kj's own contract left out. */
export function withoutPendingSeal(projectDir, entries) {
  const pending = new Set([...pendingSeal(projectDir), ...ownedContract(projectDir)]);
  if (!pending.size) return entries;
  return entries.filter((entry) => !pending.has(typeof entry === "string" ? entry : entry.path));
}

const ATRIL_LOCK = ".karajan/atril.lock.json";
/** Whether there is a lock of atril's, on disk or for git to delete: with none, no change of it is left to deliver. */
const hasAtrilLock = (projectDir) => fs.existsSync(path.join(projectDir, ATRIL_LOCK)) || uncommitted(projectDir, [ATRIL_LOCK]).size > 0;

/**
 * HU-6430: of the paths a run changed, the ones kj did not write itself. What kj wrote is told by what it recorded, never by the path:
 * an edit over a file that already waited for its seal or its commit is the run's work, and so is one of atril's lock.
 * So is another executable bit, where git does not track it (core.fileMode false) too: it is kj's only when the seal's record holds it.
 * The contract's record tells no bit there, so one the run changed in its files (`modeChanged`) is the run's.
 */
export function withoutKjWrites(projectDir, paths, modeChanged = []) {
  const untold = modeChanged.length && !tracksMode(projectDir) ? modeChanged : [];
  const kjs = new Set([...pendingSeal(projectDir, { withMode: true }), ...ownedContract(projectDir).filter((file) => !untold.includes(file))]);
  return paths.filter((file) => !kjs.has(file) && (file !== ATRIL_LOCK || hasAtrilLock(projectDir)));
}

/** The unsealed notice when there is something to seal, else null. */
export const unsealedNotice = (projectDir) => (pendingSeal(projectDir).length ? UNSEALED_NOTICE : null);
