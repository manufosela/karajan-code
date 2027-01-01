// HU-6277: kj records the digest (the sha256, and the executable bit where git tracks it) of the uncommitted contract files it wrote
// in a local file git never sees; a file is kj's only while it holds that digest.
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hasIndexEntry, indexState, inRepository, repoPrefix, sha256Of, stagesModeChange, tracksMode, uncommitted } from "../git/index-state.js";
import { excludeLocalArtifacts } from "../review/gate-gitignore.js";
import { inPlainDir, readPlainFile } from "../utils/plain-dir.js";
import { contractChanges, isContract } from "./contract-commit.js";

export const OWNERSHIP_FILE = ".karajan/env-install-written.json";
const RECORD = basename(OWNERSHIP_FILE); // its bare name, used from inside the checked .karajan folder
export const ABSENT = "absent"; // a contract file kj removed (a migrated CLAUDE.md, say)
const EXECUTABLE = "+x"; // after the sha256 of a file whose executable bit is set where git tracks it

/**
 * A file's digest, alike on disk and in the index: the sha256 of its bytes, with EXECUTABLE when its executable bit (the
 * owner's) is set and git tracks it (core.fileMode, asked only then). An entry recorded without it never matches an
 * executable file, so it is the person's.
 */
const withMode = (projectDir, sha256, executable) => (executable && tracksMode(projectDir) ? `${sha256}${EXECUTABLE}` : sha256);

/** The digest of a regular file on disk, ABSENT when nothing is there, null for what kj never writes (a link, a folder) or cannot read. */
const digestOf = (projectDir, file) => {
  try {
    const stat = lstatSync(join(projectDir, file), { throwIfNoEntry: false });
    if (!stat) return ABSENT;
    return stat.isFile() ? withMode(projectDir, sha256Of(readFileSync(join(projectDir, file))), (stat.mode & 0o100) !== 0) : null;
  } catch { return null; } // unreadable, gone between lstat and read, or its mode unknown to git: unverifiable, so the person's
};

/** The record `{ file: digest }` of contract files alone, read by bare name in a real .karajan (never a link nor a FIFO); missing or unreadable, it owns nothing. */
export function readOwnership(projectDir) {
  try {
    const parsed = JSON.parse(inPlainDir(projectDir, [dirname(OWNERSHIP_FILE)], () => readPlainFile(RECORD), { create: false }) ?? "{}");
    return Object.fromEntries(Object.entries(parsed).filter(([file, digest]) => isContract(file) && typeof digest === "string"));
  } catch {
    return {};
  }
}

/**
 * Of `files`, those holding the digest `digests` names for them (bytes, and executable bit where git tracks it) on disk
 * and, when the index stages a change to them, in the index too: a staged edit or change of mode is the person's, kj's
 * digest on disk or not, and a commit that ran `git add` on it would lose it.
 * @param {string[]} files
 * @param {Map<string, string>} digests
 */
function holdingDigests(projectDir, files, digests) {
  const onDisk = files.filter((file) => digests.has(file) && digests.get(file) === digestOf(projectDir, file));
  const staged = onDisk.length > 0 && inRepository(projectDir) ? uncommitted(projectDir, onDisk) : new Map();
  return onDisk.filter((file) => !staged.get(file) || stagedDigest(projectDir, file) === digests.get(file));
}

/** Whether the index stages a change of mode against HEAD, or git cannot say. */
const stagedModeUnverified = (projectDir, file) => { try { return stagesModeChange(projectDir, file); } catch { return true; } };

/**
 * The digest of what the index holds at `file`, as digestOf's on disk: ABSENT only when it has no entry at all; a link,
 * a submodule or a conflict is never kj's (null). Where git does not track the bit on disk, a change of mode staged
 * against HEAD is still the person's (null), and so is one git cannot verify.
 */
function stagedDigest(projectDir, file) {
  const state = indexState(projectDir, file);
  if (!state) return hasIndexEntry(projectDir, file) ? null : ABSENT;
  if (!tracksMode(projectDir) && stagedModeUnverified(projectDir, file)) return null;
  return withMode(projectDir, state.sha256, state.executable);
}

/**
 * The changed contract files that still hold what kj wrote, bytes and executable bit where git tracks it, on disk and in the index.
 * @param {string} projectDir
 * @param {Iterable<string>} files
 * @returns {Set<string>}
 */
export function ownedByKj(projectDir, files) {
  return new Set(holdingDigests(projectDir, [...files], new Map(Object.entries(readOwnership(projectDir)))));
}

/** The contract files that changed and are the person's: what kj does not own. */
export function personsChanges(projectDir, changes) {
  const owned = ownedByKj(projectDir, changes);
  return new Set([...changes].filter((file) => !owned.has(file)));
}

/**
 * Records as kj's the files with a digest, the one kj's steps left (`digests`) or theirs now (an unreadable one has none); none, and the record goes.
 * @param {string} projectDir
 * @param {string[]} files the contract files kj wrote and left uncommitted
 */
export async function recordOwned(projectDir, files, digests = new Map()) {
  const owned = files.toSorted().map((file) => [file, digests.get(file) ?? digestOf(projectDir, file)]).filter(([, digest]) => typeof digest === "string");
  // HU-6396: outside a repository there is no exclude to write: it would leave half a .git. In a subfolder, **/ : git reads the bare path from the root.
  if (owned.length > 0 && inRepository(projectDir)) await excludeLocalArtifacts(projectDir, undefined, [repoPrefix(projectDir) ? `**/${OWNERSHIP_FILE}` : OWNERSHIP_FILE]);
  const keep = () => (owned.length > 0 ? replaceRecord(`${JSON.stringify(Object.fromEntries(owned), null, 2)}\n`) : rmSync(RECORD, { force: true }));
  inPlainDir(projectDir, [dirname(OWNERSHIP_FILE)], keep, { create: owned.length > 0 }); // a linked .karajan throws, nothing is written
}

/** By bare name in the folder kj is in: a new file (wx follows no link) renamed over the record, so a link there is replaced, never written through. */
function replaceRecord(text) {
  const tmp = `${RECORD}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, text, { flag: "wx" }); renameSync(tmp, RECORD); } finally { rmSync(tmp, { force: true }); }
}

/**
 * HU-6277: the digest kj's steps left in each contract file they wrote, taken as each `step(write)` (or `begin`/`end`) ends.
 * A step's change is kj's only over HEAD's version or kj's own; what changes between steps, its bytes or its bit, is never kj's.
 * @param {Iterable<string>} changes the contract files changed when the run starts
 */
export function writeJournal(projectDir, changes) {
  const fingerprints = () => new Map([...contractChanges(projectDir)].map((file) => [file, digestOf(projectDir, file)]));
  const record = readOwnership(projectDir);
  const written = new Map([...ownedByKj(projectDir, changes)].map((file) => [file, record[file]]));
  let started = null;
  const begin = () => { started = fingerprints(); };
  const end = () => {
    if (!started) return;
    const now = fingerprints();
    for (const file of written.keys()) if (!now.has(file)) written.delete(file); // a step returned it to HEAD
    for (const [file, digest] of now) {
      const was = started.get(file);
      if (digest && digest !== was && (was === undefined || was === written.get(file))) written.set(file, digest);
    }
    started = null;
  };
  const step = async (write) => {
    begin();
    try { return await write(); } finally { end(); }
  };
  /** The contract files changed now that hold exactly the digest a step of kj left in them, on disk and in the index. */
  const stillWritten = () => holdingDigests(projectDir, [...contractChanges(projectDir)], written);
  return { step, begin, end, stillWritten, written };
}
