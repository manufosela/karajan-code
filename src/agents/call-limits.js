// HU-6350: the limits every one-shot agent call runs with, and how a call that reached one is said.
import { DEFAULTS } from "../config/defaults.js";

const MINUTE_MS = 60_000;
const LONGEST_MS = 2 ** 31 - 1;

/** Kept within what a timer takes: Node fires a longer one at once, and 0 would be no limit. */
const msOf = (minutes, fallback) => {
  const ms = Math.round((Number.isFinite(minutes) && minutes > 0 ? minutes : fallback) * MINUTE_MS);
  return Math.min(Math.max(ms, 1), LONGEST_MS);
};

/**
 * Silence and total limit of one call, from config.session; a value that is no positive number takes its default.
 * HU-6397: `author` is the call that writes the work (the coder of kj code, the tester of kj test): its total is max_total_minutes.
 */
export function callLimits(config, { author = false } = {}) {
  const total = author ? "max_total_minutes" : "max_iteration_minutes";
  return {
    silenceTimeoutMs: msOf(config?.session?.max_agent_silence_minutes, DEFAULTS.session.max_agent_silence_minutes),
    timeoutMs: msOf(config?.session?.[total], DEFAULTS.session[total]),
  };
}

/** What an adapter adds to its answer when kj killed the CLI at a limit: the flags and, as its error, for how long. */
export function timeoutOf(res) {
  if (!res?.timedOut) return {};
  const ms = /after (\d+)ms/.exec(res.stderr ?? "")?.[1];
  const minutes = Number((Number(ms) / MINUTE_MS).toFixed(2));
  const what = /without output/.test(res.stderr) ? "without output" : "without finishing";
  const left = res.leftRunning ? "; it may still change files, so no backup is asked: end it before you try again" : "";
  return { timedOut: true, leftRunning: res.leftRunning, error: `Timed out after ${minutes} minute(s) ${what} (${res.stderr})${left}` };
}

/** Whether a backup may take the turn of a call that reached a limit: not while what that call started may still run, as both would change the same files. */
export const backupMayRun = (result) => Boolean(result?.timedOut) && !result.leftRunning;

/** The link of a role's chain that takes the turn of `provider` at a limit, or null. The last resort (the primary's default model) is no backup of its own provider, the agent that just did not answer. */
export function backupAtLimit(result, provider, link) {
  if (!link || !backupMayRun(result)) return null;
  return link.lastResort && link.provider === provider ? null : link;
}

/** Why an agent's turn goes to its backup, as it is said after the agent's name. */
export const whyGone = (result) => (result?.timedOut ? `did not answer: ${result.error}` : "hit its quota or rate limit");
