// What kj keeps of the review threads it settles, in the lane's state and never in the card's events (kj next reads the last one): a JSON line
// each, by card. The replies it posted, Solomon's rulings that leave a thread open (HU-6395) and what the reviewer said of a side's answer (HU-6351).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const fileIn = (folder) => ({ projectDir, cardId }) => join(projectDir, ".karajan", "traces", folder, `${cardId}.jsonl`);
/** kj's own record of its replies: only it says a reply was posted, never a marker anyone can copy into a comment. */
export const repliesFile = fileIn("pr-thread-replies");
export const rulingsFile = fileIn("pr-thread-rulings");
export const reviewsFile = fileIn("pr-thread-reviews");

export const linesOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []);

/** Appends the record as a line of its own, even after an append that was cut short. */
export function appendRecord(file, record) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `\n${record}\n`);
}

/** The record's lines that `isWhole` takes, oldest first, and by number the ones kj cannot read as one; a blank line is neither (appendRecord writes them). */
function readRecords(file, isWhole) {
  const records = [], unreadable = [];
  for (const [at, line] of linesOf(file).entries()) {
    let record = null;
    try { record = JSON.parse(line); } catch { /* not a whole line: told below */ }
    if (isWhole(record)) records.push(record);
    else if (line.trim()) unreadable.push(`line ${at + 1}`);
  }
  return { records, unreadable };
}

const ofThread = (record) => typeof record?.thread === "string" && Number.isInteger(record.lastAt);

export const KEPT = ["reject", "human"]; // the only rulings kj keeps: the ones that can leave a thread open
export const readRulings = (ctx) => readRecords(rulingsFile(ctx), (rule) => ofThread(rule) && KEPT.includes(rule.ruling) && typeof rule.reasoning === "string");

/** HU-6351: what the reviewer said of each answer, `{ thread, lastAt, stands, reason, head }`: `lastAt` is the answer's place in the card's events, `head` the pushed head it judged. */
export const readReviews = (ctx) => readRecords(reviewsFile(ctx), (said) => ofThread(said) && typeof said.stands === "boolean" && typeof said.reason === "string" && typeof said.head === "string");

/** The thread's rounds of disagreement so far, a place in the events each: the reviewer's "it stands" since the last one it, or Solomon, settled. */
export function openRounds(ctx, thread) {
  const ruledAt = Math.max(-1, ...readRulings(ctx).records.filter((rule) => rule.thread === thread).map((rule) => rule.lastAt));
  const said = readReviews(ctx).records.filter((review) => review.thread === thread);
  return said.slice(said.findLastIndex((review) => !review.stands) + 1).map((review) => review.lastAt).filter((at) => at > ruledAt);
}

/** The places in the events of the thread's answers that the reviewer turned down and Solomon did not rule on. */
export function turnedDown(ctx, thread) {
  const ruled = new Set(readRulings(ctx).records.filter((rule) => rule.thread === thread).map((rule) => rule.lastAt));
  return readReviews(ctx).records.filter((review) => review.thread === thread && review.stands && !ruled.has(review.lastAt)).map((review) => review.lastAt);
}
