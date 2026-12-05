// HU-5436 (ADR 0074): weighs each kj models proposal with what kj's usage record holds for the
// proposal's agent and role. Reading the record never fails the command: an error leaves a note.
import fs from "node:fs";
import path from "node:path";

import { readUsage } from "../usage/record.js";
import { getKarajanHome } from "../utils/paths.js";

export const TRIAL = "no record yet: run a trial on standard cards before the deep tier";
const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;

/** Every call of every month file; a missing usage dir is an empty record, not an error. */
export function readAllUsage({ home = getKarajanHome() } = {}) {
  const dir = path.join(home, "usage");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((name) => MONTH_FILE.exec(name)?.[1]).filter(Boolean).flatMap((month) => readUsage(month, { home }));
}

const mean = (values) => {
  const known = values.filter(Number.isFinite);
  return known.length ? Math.round(known.reduce((sum, v) => sum + v, 0) / known.length) : null;
};
// cachedTokens are not added (HU-5436).
const tokensOf = (call) => (Number.isFinite(call.tokensIn) && Number.isFinite(call.tokensOut) ? call.tokensIn + call.tokensOut : null);

// HU-5441: rejected over the calls that recorded a verdict; null when none did.
const rejectionRate = (mine) => {
  const judged = mine.filter((c) => c.verdict === "approved" || c.verdict === "rejected");
  return judged.length ? judged.filter((c) => c.verdict === "rejected").length / judged.length : null;
};

/** { calls, meanTokens, meanDurationMs, rejectionRate } of one model for an agent and role. */
export function usageFigures(calls, { agent, role, model }) {
  const mine = calls.filter((c) => c.provider === agent && c.role === role && c.model === model);
  if (!mine.length) return { calls: 0, meanTokens: null, meanDurationMs: null, rejectionRate: null };
  return { calls: mine.length, meanTokens: mean(mine.map(tokensOf)), meanDurationMs: mean(mine.map((c) => c.durationMs)), rejectionRate: rejectionRate(mine) };
}

function readCallsOrNote(readCalls, notes) {
  try { return readCalls(); } catch (error) {
    notes.push(`usage record unreadable, figures show no record (${error.message.split("\n")[0]})`);
    return [];
  }
}

/** Adds { usage: { current, proposed }, trial } to each proposal of a radar result. */
export function weighProposals(result, { readCalls = readAllUsage } = {}) {
  const calls = readCallsOrNote(readCalls, result.notes);
  result.proposals = result.proposals.map((p) => {
    const usage = { current: usageFigures(calls, { ...p, model: p.current }), proposed: usageFigures(calls, { ...p, model: p.proposed }) };
    return { ...p, usage, trial: usage.proposed.calls ? null : TRIAL };
  });
  return result;
}
