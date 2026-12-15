// HU-5708: findings kj review found outside a card's signed contract, kept in its notebook for the next kj notebook run.
import fs from "node:fs";
import { join } from "node:path";
import { errorAfterFreeing, freeLock, holdCard, inPlainDir } from "../utils/plain-dir.js";

export const PROPOSED_HEADING = "## Proposed contract items (kj review)";
const PROPOSED_NOTE = "Findings kj review raised outside the signed contract: agree them into the contract, or leave them out.";
const NOTEBOOK_DIR = [".karajan", "notebooks"];
const UNREAD = new Set(["ENOENT", "ELOOP", "ENOTPLAINFILE"]); // no notebook, or a link or a FIFO kj never wrote: nothing to carry

/** The items under every proposed heading of a notebook's text, each once. */
export function proposedItems(text) {
  const items = [];
  let inside = false;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("## ")) inside = line === PROPOSED_HEADING;
    else if (inside && line.startsWith("- ")) items.push(line.slice(2).trim());
  }
  return [...new Set(items.filter(Boolean))];
}

/** The proposed section a notebook carries, or an empty list when there is nothing to propose. */
export function proposedSection(items) {
  return items.length === 0 ? [] : [PROPOSED_HEADING, "", PROPOSED_NOTE, "", ...items.map((item) => `- ${item}`), ""];
}

/** name, opened by bare name in the directory kj is in, never through a link (O_NOFOLLOW) nor waiting on a FIFO (O_NONBLOCK): its descriptor only when fstat says it is a regular file. */
function openPlainFile(name, flags) {
  const fd = fs.openSync(name, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let plain = false;
  try { plain = fs.fstatSync(fd).isFile(); } finally { if (!plain) fs.closeSync(fd); }
  if (plain) return fd;
  throw Object.assign(new Error(`${name} is not a plain file: kj neither reads nor writes a FIFO or a device`), { code: "ENOTPLAINFILE" });
}

/**
 * What kj review proposed in the notebook name, read by bare name in the directory kj is in (kj notebook, before it replaces the notebook).
 * @param {string} name
 * @returns {string[]} none when there is no notebook, or it is a link, a FIFO or a device (never followed, never waited on)
 */
export function previousProposals(name) {
  let fd;
  try { fd = openPlainFile(name, fs.constants.O_RDONLY); } catch (err) {
    if (UNREAD.has(err.code)) return [];
    throw err;
  }
  try { return proposedItems(fs.readFileSync(fd, "utf8")); } finally { fs.closeSync(fd); }
}

/**
 * Appends new items to the card's notebook by bare name from inside its checked .karajan/notebooks, under kj notebook's own card lock
 * (so kj notebook never replaces the notebook meanwhile): never through a link, never waiting on a FIFO.
 * @param {{projectDir: string, cardId: string, items: string[]}} args
 * @returns {{proposed: string[], lockLeft: string|null}} the items appended (those the notebook did not propose yet), and why kj left the card's lock when it was no longer this run's
 * @throws {Error} code ECARDHELD when kj notebook holds the card, ENOTPLAINFILE or ELOOP when the notebook is not a plain file, ENOTPLAINDIR when a part of its directory is a link
 */
export function appendProposedItems({ projectDir, cardId, items }) {
  const none = { proposed: [], lockLeft: null };
  if (!/^[\w-]+$/.test(cardId)) return none;
  return inPlainDir(projectDir, NOTEBOOK_DIR, () => {
    const lock = holdCard(`${cardId}.lock`, join(projectDir, ...NOTEBOOK_DIR, `${cardId}.lock`)); // exactly as kj notebook takes the card
    let proposed;
    try { proposed = appendFresh(`${cardId}.md`, items); } catch (err) { throw errorAfterFreeing(lock, err); } // the card free again, or why its lock was left
    return { proposed, lockLeft: freeLock(lock) }; // only once the notebook is closed is the card free again
  }, { create: false }) ?? none;
}

/** Appends the items the notebook name does not propose yet through one descriptor, extending its proposed section or opening one. */
function appendFresh(name, items) {
  const fd = openPlainFile(name, fs.constants.O_RDWR | fs.constants.O_APPEND);
  try {
    const text = fs.readFileSync(fd, "utf8");
    const known = new Set(proposedItems(text));
    const fresh = [...new Set(items)].filter((item) => item && !known.has(item));
    if (fresh.length === 0) return [];
    const bullets = fresh.map((item) => `- ${item}`);
    const lines = proposedTail(text) ? bullets : ["", PROPOSED_HEADING, "", PROPOSED_NOTE, "", ...bullets];
    fs.appendFileSync(fd, `${text.endsWith("\n") ? "" : "\n"}${lines.join("\n")}\n`);
    return fresh;
  } finally {
    fs.closeSync(fd);
  }
}

/** True when the notebook ends inside a proposed section, so new items extend it instead of opening another. */
const proposedTail = (text) => text.split("\n").findLast((line) => line.startsWith("## ")) === PROPOSED_HEADING;
