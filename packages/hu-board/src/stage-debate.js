/**
 * KJC-TSK-2040 (ADR 0076): the debate of a card's notebook, so the factory shows who
 * agreed what. Asked by the maintainer on 2026-12-20: the factory shows the debate of
 * a card's notebook. The format is the one src/commands/notebook.js writes.
 *
 * The roles are read from the notebook, never assumed: its Panel line and its turns name
 * them (coder, reviewer and solomon today; tester, coder and reviewer after HU-5930).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { inPlainDir } from '../../../src/utils/plain-dir.js';

export const NOTEBOOKS_DIR = ['.karajan', 'notebooks'];
const MAX_BYTES = 512 * 1024;
const NAME = /^([\w-]+)\.md$/;
const LABELS = [['Use cases', 'use_cases'], ['Corner cases', 'corner_cases'], ['Security', 'security'], ['Applicable rules', 'rules']];
const KIND_OF = new Map(LABELS);
const SIGNER = /^([\w-]+): (\S+) \((.+)\)$/;
const TITLE = /^# Notebook ([\w-]+)(?::.*)?$/;
const STOPPED = 'Stopped without a contract:';

/** `role: agent (model)` as { role, agent, model }, model null for the default; else null. */
function signerOf(text) {
  const m = SIGNER.exec(text.trim());
  return m ? { role: m[1], agent: m[2], model: m[3] === 'default model' ? null : m[3] } : null;
}

function panelOf(line) {
  return line.slice('Panel: '.length).replace(/\.$/, '').split('; ').map(signerOf).filter(Boolean);
}

/** A turn's `- Label: text` line as an item, or null. */
function turnItem(line) {
  for (const [label, kind] of LABELS) {
    if (line.startsWith(`- ${label}: `)) return { kind, text: line.slice(label.length + 4).trim() };
  }
  return null;
}

/** As kj notebook counts it: it agreed and added nothing an earlier turn had not said. */
function closeTurn(state) {
  const turn = state.turn;
  state.turn = null;
  if (!turn || turn.said === null) return; // cut short before its Agrees line: not read
  const fresh = turn.items.filter((item) => !state.known.has(`${item.kind}\n${item.text}`));
  for (const item of turn.items) state.known.add(`${item.kind}\n${item.text}`);
  state.rounds.at(-1).push({ role: turn.role, agree: turn.said && fresh.length === 0, items: turn.items });
}

function onHeading(state, line) {
  closeTurn(state);
  if (/^## Round \d+$/.test(line)) { state.section = 'round'; state.rounds.push([]); }
  else if (line === '## Contract') { state.section = 'contract'; state.hasContract = true; }
  else if (line === '## Signatures') state.section = 'signatures';
  else state.section = 'skip'; // «Proposed contract items» and anything else: nobody's turn
}

function onRoundLine(state, line) {
  if (line.startsWith('### ')) {
    closeTurn(state);
    const who = signerOf(line.slice(4));
    if (who) state.turn = { role: who.role, said: null, items: [] };
  } else if (state.turn && /^Agrees: (yes|no)$/.test(line)) state.turn.said = line.endsWith('yes');
  else if (state.turn && state.turn.said !== null) {
    const item = turnItem(line);
    if (item) state.turn.items.push(item);
  }
}

function onContractLine(state, line) {
  if (line.startsWith('### ')) state.kind = KIND_OF.get(line.slice(4).trim()) ?? null;
  else if (state.kind && line.startsWith('- ') && line !== '- (none)') state.contract.push({ kind: state.kind, text: line.slice(2).trim() });
}

function onLine(state, line) {
  if (line.startsWith('## ')) return onHeading(state, line);
  if (line.startsWith(STOPPED)) { closeTurn(state); state.stopped = true; return; }
  if (state.section === 'round') onRoundLine(state, line);
  else if (state.section === 'contract') onContractLine(state, line);
  else if (state.section === 'signatures' && line.startsWith('- ')) state.signed = true;
  else if (state.section === 'head' && line.startsWith('Panel: ')) state.panel = panelOf(line);
}

/** 'signed' when it holds the contract and its signatures, 'stopped' after its Stopped line, else null. */
function endedOf({ hasContract, signed, stopped }) {
  if (hasContract && signed) return 'signed';
  return stopped ? 'stopped' : null;
}

/** A notebook's text as { card, panel, rounds, contract, ended }, or null when it is not one. */
export function parseDebate(text) {
  const lines = String(text ?? '').split('\n');
  const title = TITLE.exec(lines[0] ?? '');
  if (!title) return null;
  const state = { section: 'head', panel: [], rounds: [], contract: [], known: new Set(), turn: null, kind: null, hasContract: false, signed: false, stopped: false };
  for (const line of lines.slice(1)) onLine(state, line);
  closeTurn(state);
  return { card: title[1], panel: state.panel, rounds: state.rounds, contract: state.contract, ended: endedOf(state) };
}

/** The file's text when it is a regular file of at most MAX_BYTES, never through a link nor waiting on a FIFO; else null. */
function readPlain(file) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const buf = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.subarray(0, read).toString('utf8');
  } catch { return null; } finally { closeSync(fd); }
}

const mtimeOf = (name) => { try { return lstatSync(name).mtimeMs; } catch { return null; } };
const exists = (name) => mtimeOf(name) !== null;

/** Who speaks next: the panel's role after the last turn of the last round. */
function nextRole({ panel, rounds }) {
  const spoken = rounds.at(-1)?.length ?? 0;
  return (panel[spoken] ?? panel[0])?.role ?? null;
}

function withState(debate, lockName) {
  const state = debate.ended ?? (exists(lockName) ? 'debating' : 'stopped');
  return { ...debate, state, turn: state === 'debating' ? nextRole(debate) : null };
}

/** From inside the notebooks folder, by bare names: the notebook written last that can be read and names its own file's card, with its state; else null. */
function lastDebate() {
  const notebooks = readdirSync('.').map((name) => NAME.exec(name)).filter(Boolean)
    .map(([name, id]) => ({ id, name, at: mtimeOf(name) }))
    .filter((n) => n.at !== null)
    .toSorted((a, b) => b.at - a.at);
  for (const { id, name } of notebooks) {
    const debate = parseDebate(readPlain(name));
    // A heading that names another card (a renamed or copied notebook) would pair its debate with this file's lock: skipped.
    if (debate?.card === id) return withState(debate, `${id}.lock`);
  }
  return null;
}

/**
 * The lane's notebook written last that can be read and names its own file's card, with its state and who speaks next; else null.
 * It works from inside the lane's notebooks folder, entered by inPlainDir one checked part at a time as kj notebook enters it, and by
 * bare names only (the listing, the times, the opening and the lock): a folder swapped for a link is never followed out of the lane.
 * All of it is synchronous: the working directory it moves into is the whole process's, so nothing in it may wait.
 * A missing folder answers null, and so does any error (a link, ENOTPLAINDIR, or another): the factory's state never fails for this.
 */
export function debateOf(projectDir) {
  try {
    return inPlainDir(projectDir, NOTEBOOKS_DIR, lastDebate, { create: false });
  } catch {
    return null;
  }
}
