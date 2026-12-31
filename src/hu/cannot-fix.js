// HU-6393: a side answers that it cannot fix a review thread within what it may touch. kj records the answer as an event of the
// card (`cannotFix: { finding, side, reason }`), hands the thread to the other side with that reason, and takes one both refused to Solomon.
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { printable } from "../trust/sensitive.js";

export const SIDES = Object.freeze(["tester", "coder"]);
export const otherSide = (side) => (side === "tester" ? "coder" : "tester");

/** Told to a side with the threads it is handed. */
export const CANNOT_FIX_RULE = 'If you cannot fix one of these threads within what you may touch, change no file at all and answer only with {"cannotFix":{"finding":"<thread id>","reason":"<why you cannot fix it>"}}, one thread per answer: kj hands it to the other side with your reason, and the other threads stay yours.';

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** The side's answer that it cannot fix a thread, or null when it gives none; one that names no thread or no reason keeps that part empty, for cannotFixProblem to refuse it. */
export function cannotFixIn(output) {
  const said = parseMaybeJsonString(agentAnswerText(String(output ?? "")))?.cannotFix;
  return said === undefined ? null : { finding: text(said?.finding), reason: text(said?.reason) };
}

/** Why kj refuses the answer, or null: the run changed files, the thread is not one of the `handed` ones the side's brief held in this run, or it gives no reason. */
export function cannotFixProblem({ finding, reason }, { side, handed, changed }) {
  const said = `the ${side}'s answer that it cannot fix a review thread`;
  if (changed.length) return `${said} came with file changes, and that answer changes no file: ${changed.join(", ")}`;
  if (!handed.has(finding)) return `${said} names ${finding ? printable(finding) : "no thread"}, and only a thread handed to the ${side} in this run can go to the other side`;
  return reason ? null : `${said} gives no reason why it cannot fix ${finding}`;
}

/** What each side last said of a thread it cannot fix, by side: `{ reason, at }`, `at` its place in the events. */
export function refusalsOf(events, id) {
  return Object.fromEntries(events.flatMap(({ cannotFix }, at) => (cannotFix?.finding === id ? [[cannotFix.side, { reason: cannotFix.reason, at }]] : [])));
}

/** Whether both sides said they cannot fix it: only Solomon's ruling, or a person, goes on from there. */
export const refusedByBoth = (refusals) => SIDES.every((side) => refusals[side]);

/** Whether the side a thread was handed to answered, after that hand-over, that it cannot fix it. */
export const refusedSince = (refusals, { side, at }) => (refusals[side]?.at ?? -1) > at;

/** The sides' reasons, a line each. */
export const reasonsText = (refusals) => SIDES.filter((side) => refusals[side]).map((side) => `The ${side} cannot fix it: ${refusals[side].reason}`).join("\n");
