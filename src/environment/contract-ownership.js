// HU-6277: kj records the sha256 of the uncommitted contract files it wrote in a local file git never sees; a file is kj's only while it holds those bytes.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { excludeLocalArtifacts } from "../review/gate-gitignore.js";
import { inPlainDir, readPlainFile } from "../utils/plain-dir.js";
import { contractChanges, isContract } from "./contract-commit.js";

export const OWNERSHIP_FILE = ".karajan/env-install-written.json";
const RECORD = basename(OWNERSHIP_FILE); // its bare name, used from inside the checked .karajan folder
export const ABSENT = "absent"; // a contract file kj removed (a migrated CLAUDE.md, say)

/** The sha256 of a regular file, ABSENT when nothing is there, null for what kj never writes (a link, a folder) or cannot read. */
const digestOf = (projectDir, file) => {
  try {
    const stat = lstatSync(join(projectDir, file), { throwIfNoEntry: false });
    if (!stat) return ABSENT;
    return stat.isFile() ? createHash("sha256").update(readFileSync(join(projectDir, file))).digest("hex") : null;
  } catch { return null; } // unreadable, or gone between lstat and read: unverifiable, so the person's
};

/** The record `{ file: sha256 }` of contract files alone, read by bare name in a real .karajan (never a link nor a FIFO); missing or unreadable, it owns nothing. */
export function readOwnership(projectDir) {
  try {
    const parsed = JSON.parse(inPlainDir(projectDir, [dirname(OWNERSHIP_FILE)], () => readPlainFile(RECORD), { create: false }) ?? "{}");
    return Object.fromEntries(Object.entries(parsed).filter(([file, digest]) => isContract(file) && typeof digest === "string"));
  } catch {
    return {};
  }
}

/**
 * The changed contract files that are still byte for byte what kj wrote.
 * @param {string} projectDir
 * @param {Iterable<string>} files
 * @returns {Set<string>}
 */
export function ownedByKj(projectDir, files) {
  const record = readOwnership(projectDir);
  return new Set([...files].filter((file) => Object.hasOwn(record, file) && record[file] === digestOf(projectDir, file)));
}

/** The contract files that changed and are the person's: what kj does not own. */
export function personsChanges(projectDir, changes) {
  const owned = ownedByKj(projectDir, changes);
  return new Set([...changes].filter((file) => !owned.has(file)));
}

/**
 * Records as kj's the files with a digest, at the bytes kj's steps left (`digests`) or as they are now (an unreadable one has none); none, and the record goes.
 * @param {string} projectDir
 * @param {string[]} files the contract files kj wrote and left uncommitted
 */
export async function recordOwned(projectDir, files, digests = new Map()) {
  const owned = files.toSorted().map((file) => [file, digests.get(file) ?? digestOf(projectDir, file)]).filter(([, digest]) => typeof digest === "string");
  if (owned.length > 0) await excludeLocalArtifacts(projectDir, undefined, [OWNERSHIP_FILE]);
  const keep = () => (owned.length > 0 ? replaceRecord(`${JSON.stringify(Object.fromEntries(owned), null, 2)}\n`) : rmSync(RECORD, { force: true }));
  inPlainDir(projectDir, [dirname(OWNERSHIP_FILE)], keep, { create: owned.length > 0 }); // a linked .karajan throws, nothing is written
}

/** By bare name in the folder kj is in: a new file (wx follows no link) renamed over the record, so a link there is replaced, never written through. */
function replaceRecord(text) {
  const tmp = `${RECORD}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, text, { flag: "wx" }); renameSync(tmp, RECORD); } finally { rmSync(tmp, { force: true }); }
}

/**
 * HU-6277: the bytes kj's steps left in each contract file they wrote, taken as each `step(write)` (or `begin`/`end`) ends.
 * A step's change is kj's only over HEAD's bytes or kj's own; what changes between steps is never kj's.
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
  /** The contract files changed now that hold exactly the bytes a step of kj left in them. */
  const stillWritten = () => [...contractChanges(projectDir)].filter((file) => written.has(file) && written.get(file) === digestOf(projectDir, file));
  return { step, begin, end, stillWritten, written };
}
