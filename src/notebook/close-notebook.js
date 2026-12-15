// HU-5720: the card notebook is the lane's scratch: when the card closes, kj removes it, never through a link.
import fs from "node:fs";
import { join } from "node:path";
import { errorAfterFreeing, freeCard, holdCard, inPlainDir } from "../utils/plain-dir.js";

const NOTEBOOK_DIR = [".karajan", "notebooks"];

/**
 * Removes .karajan/notebooks/<id>.md from inside the checked directories, holding the card's lock as kj notebook does.
 * @returns {string|null} null when it was removed or there was none; else why something was left, for the user
 */
export function removeCardNotebook(projectDir, id) {
  if (!/^[\w-]+$/.test(id ?? "")) return null; // not a name kj gives a notebook: nothing of ours to remove
  const [name, lockName] = [`${id}.md`, `${id}.lock`];
  let lock = null;
  try {
    inPlainDir(projectDir, NOTEBOOK_DIR, () => {
      lock = holdCard(lockName, join(projectDir, ...NOTEBOOK_DIR, lockName));
      try {
        fs.rmSync(name, { force: true }); // a link is unlinked, never followed
      } catch (err) {
        throw errorAfterFreeing(lock, err);
      }
    }, { create: false });
  } catch (err) {
    return `${id}: its notebook was not removed: ${err.message}`;
  }
  const freeError = lock ? freeCard(projectDir, NOTEBOOK_DIR, lock) : null;
  return freeError ? `${id}: its notebook was removed but kj cannot free its lock: ${freeError}` : null;
}
