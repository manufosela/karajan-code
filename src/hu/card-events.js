// HU-5923 (ADR 0090): the card's events, one JSON line each: a chain's start, then a hop per step of its cycle (command,
// agent, model, outcome, next), the last one carrying `stop` (done, human or anomaly). `kj hu events --card <id> --follow` reads them.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const CARD_ID = /^[\w-]+$/;

/** The card's events file in the lane; a card id kj cannot name a file after throws. */
export function cardEventsFile(projectDir, cardId) {
  if (!CARD_ID.test(String(cardId ?? ""))) throw new Error(`not a card id kj can name a file after: ${cardId}`);
  return join(projectDir, ".karajan", "traces", "card-events", `${cardId}.jsonl`);
}

const textOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

/**
 * Appends one event, stamped with its time; returns it. An interrupted append leaves its line open: the next one closes it in
 * the same single write as its own. No lock needed: a card has one writer at a time, as its chain runs one step at a time.
 */
export function appendCardEvent(projectDir, cardId, event) {
  const file = cardEventsFile(projectDir, cardId);
  const line = { at: new Date().toISOString(), card: cardId, ...event };
  fs.mkdirSync(dirname(file), { recursive: true });
  const text = textOf(file);
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  fs.appendFileSync(file, `${sep}${JSON.stringify(line)}\n`);
  return line;
}

/** The card's events, oldest first; only whole lines (a line being written is read on the next pass), and none an interrupted append left broken. */
export function readCardEvents(projectDir, cardId) {
  const lines = textOf(cardEventsFile(projectDir, cardId)).split("\n").slice(0, -1);
  return lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}

const STOP_WORDS = { done: "done", human: "human review", anomaly: "anomaly" };

function hopLine({ start, command, agent, model, outcome, next }) {
  if (!command) return null;
  const who = [agent, model].filter(Boolean).join(" ");
  const step = who ? `${command} (${who})` : command;
  if (start) return `started: ${step}`;
  return next ? `${step}: ${outcome} → ${next}` : `${step}: ${outcome}`;
}

function stopLine({ stop, reason, recommendation }) {
  if (!stop) return null;
  const line = `${STOP_WORDS[stop] ?? stop}: ${reason ?? ""}`;
  return recommendation ? `${line} (recommendation: ${recommendation})` : line;
}

/** One event as the terminal reads it: the chain's start or a hop, then its stop when it ends the chain. */
export const formatCardEvent = (event) => [hopLine(event), stopLine(event)].filter(Boolean).join("\n");

/**
 * Prints the card's events as `format` writes them, the history first, and returns the stop that ends the chain. A history
 * that ends in a stop is a chain already over, or the one before a chain about to start: its stop is returned once
 * `graceMs` pass with no new event, while a new one opens a chain, followed to its own stop. Any other is an open chain.
 */
export async function followCardEvents({ projectDir, cardId, print, format = formatCardEvent, pollMs = 20, graceMs = 10_000 }) {
  const history = readCardEvents(projectDir, cardId);
  history.forEach((event) => print(format(event)));
  const last = history.at(-1);
  const graceEnds = performance.now() + graceMs;
  let seen = history.length;
  for (;;) {
    await sleep(pollMs);
    const fresh = readCardEvents(projectDir, cardId).slice(seen);
    for (const event of fresh) {
      print(format(event));
      if (event.stop) return event;
    }
    seen += fresh.length;
    if (last?.stop && seen === history.length && performance.now() >= graceEnds) return last;
  }
}
