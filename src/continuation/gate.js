// KJC-TSK-1651 (ADR 0059): the turn does not end while the board holds work the agent can do.
// The work is the session's own: the cards it created or started (decision of the maintainer,
// 16-nov), followed through what kj printed in the session's transcript, with no network.
import { headIndex, shellSegments } from "../harden/sentinel/sentinel-shell.mjs";

const CARD_LINE = /HU created: (HU-\d+) \((\w+)\)|✓ (HU-\d+) → (\w+)/g;
// HU-6139: each start text of background work, the tools that print it, and where its id is.
// Claude Code prints it first in the output; a command it moved there (out of time, or so that a
// message reaches the agent), at the start of a line after its own. A quote (a diff, a test's name) does not.
const MOVED = /^Command (?:did not complete within its .*?)?was moved to the background \(ID: (\w+)\)/gm;
const STARTS = [
  { tools: ["Bash"], pattern: /^Command running in background with ID: (\w+)/g },
  { tools: ["Bash"], pattern: MOVED },
  { tools: ["Agent", "Task"], pattern: /^Async agent launched successfully[^]*?\nagentId: (\w+)/g },
  { tools: ["Monitor"], pattern: /^Monitor started \(task (\w+),/g },
];
const STOPPED = /Successfully stopped task: (\w+)/g;
const NOTICE_ID = /<task-id>(\w+)<\/task-id>/;
const STATED_STOP = /^\s*(Me paro por|Stopping because)\b/im;
const OPEN = new Set(["pending", "running"]);

// KJC-BUG-0680: a test run prints these lines from its fixtures, so a known producer must be kj hu alone.
// It is read by the shell's words: an echo, a grep or a quoted text names kj hu without running it,
// and another command that prints in the same call (kj hu list && npx vitest run) shares the output.
const nameOf = (word) => word?.split("/").at(-1);
const isKjHu = (words) => {
  const i = headIndex(words, ["kj"]);
  return nameOf(words[i]) === "kj" && words[i + 1] === "hu";
};
// A cd prints nothing of its own; tail and head with only options print just what they read (kj hu's, piped).
const INPUT_ONLY_ARG = /^(?:[-+]\S*|\d+|\d*>\S*)$/;
const addsNoText = (words) => {
  const i = headIndex(words, ["cd", "tail", "head"]);
  const name = nameOf(words[i]);
  if (name === "cd") return true;
  return (name === "tail" || name === "head") && words.slice(i + 1).every((w) => INPUT_ONLY_ARG.test(w));
};
const printsOnlyKjHu = (command) => {
  const segments = shellSegments(command ?? "");
  return segments.some(isKjHu) && segments.every((words) => isKjHu(words) || addsNoText(words));
};
// No known producer (older transcript shape): the output keeps counting.
const speaksForSession = ({ tool, command }) => !tool || (tool === "Bash" && printsOnlyKjHu(command));

/** Each card the session created or moved, with the last status kj printed for it, in order. */
export function sessionCards(texts) {
  const status = new Map();
  for (const output of texts) {
    const { kind, text } = output;
    if (kind !== "output" || !speaksForSession(output)) continue;
    for (const m of text.matchAll(CARD_LINE)) status.set(m[1] ?? m[3], m[2] ?? m[4]);
  }
  return status;
}

/**
 * KJC-BUG-0622 (#4478): the board has the last word over the transcript. A card it knows takes its
 * status there; one someone else holds is not this session's work. `me` unknown: nothing is dropped.
 */
export function settleWithBoard(cards, board, me) {
  const settled = new Map();
  for (const [id, status] of cards) {
    const card = board.get(id);
    if (me && card?.claimed_by && card.claimed_by !== me) continue;
    settled.set(id, card?.status ?? status);
  }
  return settled;
}

// HU-6139: a Bash call whose every command only shows text prints a file, which may quote a start text.
const SHOWS_TEXT = ["cat", "grep", "rg", "head", "tail", "sed", "awk", "jq", "less", "echo", "printf", "cut", "sort", "uniq", "wc"];
const onlyShowsText = (command) => {
  const segments = shellSegments(command ?? "");
  return segments.length > 0 && segments.every((words) => SHOWS_TEXT.includes(nameOf(words[headIndex(words, SHOWS_TEXT)])));
};
// Launched with run_in_background, its output is Claude Code's start text alone, whatever the command.
const showsFile = ({ tool, command, background }) => tool === "Bash" && !background && onlyShowsText(command);
const idsIn = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
// Of a file shown, only the last line that is not blank can be Claude Code's: there it writes
// that it moved the command to the background (a tail -f that ran out of time).
const movedAtEnd = (text) => idsIn(text.trimEnd().split("\n").at(-1), MOVED);
// No known producer keeps counting, as in sessionCards.
const printsStart = (tool, tools) => !tool || tools.includes(tool);
const startedIn = (output) => (showsFile(output) ? movedAtEnd(output.text)
  : STARTS.filter(({ tools }) => printsStart(output.tool, tools)).flatMap(({ pattern }) => idsIn(output.text, pattern)));
const stoppedIn = ({ tool, text }) => (!tool || tool === "TaskStop" ? idsIn(text, STOPPED) : []);
// HU-6139: a notice ends its task only with a <status>; without one it tells an event of a monitor.
const endedIn = (text) => text.split("<task-notification>").slice(1)
  .filter((notice) => notice.includes("<status>"))
  .flatMap((notice) => notice.match(NOTICE_ID)?.[1] ?? []);

/** The background tasks the session started that have not ended: no completion notice, not stopped. */
export function runningBackground(texts) {
  const started = [];
  const ended = new Set();
  for (const output of texts) {
    if (output.kind === "output") {
      started.push(...startedIn(output));
      for (const id of stoppedIn(output)) ended.add(id);
    }
    if (output.kind === "user") for (const id of endedIn(output.text)) ended.add(id);
  }
  return started.filter((id) => !ended.has(id));
}

const closesWithQuestion = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).some((l) => l.endsWith("?"));

/**
 * `{ hold: false }`, or `{ hold: true, next, reason }` when the session's cards wait and the final
 * message does not name a stop kj can check: an open handoff, a closing question, a running task.
 */
export function judgeStop({ text, cards, handoffsOpen, background }) {
  const open = [...cards].filter(([, status]) => OPEN.has(status)).map(([id]) => id);
  if (open.length === 0) return { hold: false };
  const stated = STATED_STOP.test(text);
  if (stated && (handoffsOpen || closesWithQuestion(text) || background.length > 0)) return { hold: false };
  const next = open[0];
  const why = stated
    ? "el motivo que das no es uno que kj pueda comprobar"
    : "el mensaje final no dice por qué te paras";
  return {
    hold: true,
    next,
    reason: `quedan cards de esta sesión sin terminar (${open.join(", ")}) y ${why}. Sigue con ${next}. `
      + "Solo puedes parar con «Me paro por <motivo>» si esperas un encargo humano (kj handoff), "
      + "una respuesta del usuario (pregunta al final del mensaje) o una tarea en segundo plano; "
      + "una card que no puedes hacer se mueve a failed o skipped.",
  };
}
