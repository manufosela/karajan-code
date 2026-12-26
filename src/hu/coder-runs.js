/**
 * HU-6104: every agent and model kj code ran a card's coder on, so kj review judges its reviewer against what wrote the
 * card's work and not only against the declared coder: kj code routes the coder by the card (its tier, a model set on
 * the board), a backup may run instead, and a retry keeps the first attempt's work, so each pair that ran counts, a
 * failed run that changed the tree too. One file per card in the lane's traces (KJC-BUG-0527: writable under the
 * sandbox), kj's own state, never the coder's work. Without it no reviewer can be judged against what wrote the work:
 * a run kj cannot record never starts, and a record kj cannot read stops kj code and kj review.
 */
import fs from "node:fs";
import { dirname, join } from "node:path";
import { deadModelRecord } from "../agents/dead-models.js";
import { isModelCompatible } from "../config/role-resolver.js";
import { treeStamp } from "../usage/tree-lines.js";
import { CARD_ID } from "./card-events.js";

function runsFile(projectDir, cardId) {
  if (!CARD_ID.test(String(cardId ?? ""))) throw new Error(`not a card id kj can name a file after: ${cardId}`);
  return join(projectDir, ".karajan", "traces", "coder-runs", `${cardId}.json`);
}

const pairOf = ({ provider, model }) => ({ provider, model: typeof model === "string" && model ? model : null });
const samePair = (a, b) => a.provider === b.provider && a.model === b.model;
const labelOf = ({ provider, model }) => `${provider}${model ? ` (${model})` : ""}`;
// What kj writes: a provider, and a model or null. Anything else is a run kj cannot tell, never one to drop.
const isPair = (run) => typeof run?.provider === "string" && Boolean(run.provider) && samePair(run, pairOf(run));

/** The record's pairs: none when kj code never wrote it. Throws when it cannot be read or holds what kj never writes. */
function storedRuns(file) {
  if (!fs.statSync(file, { throwIfNoEntry: false })) return []; // no entry; any other error (a denied folder) throws
  const runs = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(runs) || !runs.every(isPair)) throw new Error("not a list of agent and model pairs");
  return runs.map(pairOf);
}

/**
 * The pairs the card's coder ran on, oldest first; none when kj code never ran it or the id names no file. Throws when
 * the record cannot be read: kj cannot tell then which AI wrote the card's work.
 */
export function coderRuns(projectDir, cardId) {
  if (!CARD_ID.test(String(cardId ?? ""))) return [];
  const file = runsFile(projectDir, cardId);
  try {
    return storedRuns(file);
  } catch (err) {
    throw new Error(`the coder runs of ${cardId} cannot be read (${file}: ${err.message}), so kj cannot tell which AI wrote its work: fix the file, or remove it to judge the reviewer against the declared coder alone`, { cause: err });
  }
}

/** coderRuns for a reader that goes on without them: a record kj cannot read is said, and read as none. */
export function readCoderRuns(projectDir, cardId, logger) {
  try {
    return coderRuns(projectDir, cardId);
  } catch (err) {
    logger?.warn?.(err.message);
    return [];
  }
}

/** Written whole and atomically, so a run cut short never leaves half a record. */
function writeRuns(projectDir, cardId, runs) {
  const file = runsFile(projectDir, cardId);
  fs.mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(runs)}\n`);
  fs.renameSync(tmp, file);
}

/** Adds the pair the card's coder runs on, once; true when this call added it. Throws when the record cannot be read or written. */
function addCoderRun(projectDir, cardId, run) {
  const pair = pairOf(run);
  const runs = coderRuns(projectDir, cardId);
  if (runs.some((r) => samePair(r, pair))) return false;
  writeRuns(projectDir, cardId, [...runs, pair]);
  return true;
}

/** addCoderRun for a caller that goes on without the record: one kj cannot read or write is said, and nothing is added. */
export function recordCoderRun(projectDir, cardId, run, logger) {
  try {
    return addCoderRun(projectDir, cardId, run);
  } catch (err) {
    logger?.warn?.(`the coder run of ${cardId} is not recorded (${err.message})`);
    return false;
  }
}

/** Takes back a pair recordedRun added, once its run proved to write nothing. A record kj cannot rewrite keeps it, and says so. */
function forgetCoderRun(projectDir, cardId, run, logger) {
  try {
    writeRuns(projectDir, cardId, coderRuns(projectDir, cardId).filter((r) => !samePair(r, run)));
  } catch (err) {
    logger?.warn?.(`the failed coder run of ${cardId} on ${labelOf(run)} stays recorded (${err.message})`);
  }
}

/** The model the agent passes on, as BaseAgent.getRoleModel reads it: its default instead of one of another family or retired. */
const modelUsed = (provider, model) => (model && isModelCompatible(provider, model) && !deadModelRecord(provider, model) ? model : null);

function stampOf(projectDir) {
  try {
    return { stamp: treeStamp(projectDir) };
  } catch (err) {
    return { error: err.message.split("\n")[0] };
  }
}

/**
 * Whether a run left the tree as it found it: git stamped it before and after the run, the same both times. Git failing
 * to read it either time, kj cannot tell: said, and the run is counted as one that wrote.
 */
function leftTreeAsFound({ projectDir, before, run, cardId, logger }) {
  const after = stampOf(projectDir);
  if ("stamp" in before && "stamp" in after) return before.stamp === after.stamp;
  logger?.warn?.(`the failed run of ${labelOf(run)} stays recorded for ${cardId}: git cannot tell whether it changed the tree (${before.error ?? after.error})`);
  return false;
}

/** HU-6104: a run kj cannot record never starts, as kj review would judge its reviewer against another coder. */
function addOrStop(projectDir, cardId, run) {
  try {
    return addCoderRun(projectDir, cardId, run);
  } catch (err) {
    throw new Error(`kj cannot record the coder's run on ${labelOf(run)} for ${cardId}, so it does not start: ${err.message}`, { cause: err });
  }
}

/** One run of the coder or a backup, recorded before it starts (a run cut short stays) and taken back when it failed and wrote nothing. */
async function recordedRun({ projectDir, cardId, agent, args, logger }) {
  const run = pairOf({ provider: agent.provider, model: modelUsed(agent.provider, agent.model) });
  const added = addOrStop(projectDir, cardId, run);
  const before = stampOf(projectDir);
  let result;
  try {
    result = await agent.runTask(args);
    return result;
  } finally {
    if (added && !result?.ok && leftTreeAsFound({ projectDir, before, run, cardId, logger })) forgetCoderRun(projectDir, cardId, run, logger);
  }
}

/**
 * HU-6104: the coder's agent and its backup chain (withBrainRecovery's `agent` and `fallback`) with each run recorded for
 * the card: a failed run's work stays in the tree for a retry to keep, so it counts unless it changed nothing. No card id
 * (none, or one of a board kj cannot read): both as they are.
 */
export function recordedCoderChain({ projectDir, cardId, agent, fallback, logger }) {
  if (!cardId) return { agent, fallback };
  const watched = (a) => ({ ...a, runTask: (args) => recordedRun({ projectDir, cardId, agent: a, args, logger }) });
  const links = (link) => link && { ...link, agent: watched(link.agent), fallback: links(link.fallback) };
  return { agent: watched(agent), fallback: links(fallback) };
}
