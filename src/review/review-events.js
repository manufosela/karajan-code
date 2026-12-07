// HU-5501: the append-only log of every verdict kj saves, which the 3-rejection gate counts: a verdict file is keyed by its
// diff, so reviewing that diff again overwrites it. It lives inside .karajan/reviews, which the Sentinel protects and git ignores.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const eventsDir = (projectDir) => path.join(projectDir, ".karajan", "reviews", "events");

/**
 * Logs one review under a name digested from its id, never a value read from a record: logging it again is a no-op,
 * so a review whose logging failed is logged later, and no event is ever rewritten.
 */
export async function appendReviewEvent(projectDir, record) {
  const dir = eventsDir(projectDir);
  await fs.mkdir(dir, { recursive: true });
  const name = crypto.createHash("sha256").update(reviewId(record)).digest("hex");
  try {
    await fs.writeFile(path.join(dir, `${name}.json`), `${JSON.stringify(record)}\n`, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error; // EEXIST: this review is in the log already
  }
}

/** Which review a record is: its event id or, for a verdict saved before reviews had one, its diff and time. */
export const reviewId = (record) => record.eventId ?? `${record.diffHash}@${record.timestamp}`;

/** An approval or a Solomon ruling (a binding refusal too) closes its branch's loop of rejections. */
export const closesLoop = (record) => record.verdict === "approved" || Boolean(record.arbitration);

let lastSeq = 0n;

/**
 * The order key of a review: it only grows within this process (from its monotonic clock), so two reviews saved in
 * the same millisecond keep the order they were saved in. Zero-padded to the 20 digits of a uint64, its text order is its number order.
 */
export function nextSeq() {
  const now = process.hrtime.bigint();
  lastSeq = now > lastSeq ? now : lastSeq + 1n;
  return String(lastSeq).padStart(20, "0");
}

/** Oldest first: by time, then by order key (a record saved before reviews had one goes first in its millisecond). */
export function byTime(a, b) {
  const byClock = String(a.timestamp).localeCompare(String(b.timestamp));
  return byClock || String(a.seq ?? "").localeCompare(String(b.seq ?? ""));
}

/** The .json files of a folder: none when it does not exist; any other failure to list it is thrown, never read as no reviews. */
async function jsonFiles(dir) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => name.endsWith(".json")).map((name) => path.join(dir, name));
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** What a review file holds: one that cannot be read throws, one that is no JSON fails loudly, naming it. */
async function readJson(file) {
  const text = await fs.readFile(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`malformed review file ${file}: ${error.message}`, { cause: error });
  }
}

/** One logged review: kj alone appends them, so one holding no object fails loudly too, naming it. */
async function readEvent(file) {
  const record = await readJson(file);
  if (!isRecord(record)) throw new Error(`malformed review file ${file}: not a JSON object`);
  return record;
}

/**
 * Logs the verdict file a new review of its diff is about to overwrite, unless it is logged already (saved before kj
 * logged reviews, or its own logging failed). No file, or one holding no object (HU-5492), is no review to keep.
 */
export async function logOverwrittenVerdict(projectDir, file) {
  let record;
  try {
    record = await readJson(file);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (isRecord(record) && record.diffHash) await appendReviewEvent(projectDir, record);
}

/** Every review of the project once, by its id: the events, plus the verdict files saved before kj logged them. */
export async function reviewRecords(projectDir) {
  const events = await Promise.all((await jsonFiles(eventsDir(projectDir))).map(readEvent));
  const verdicts = await Promise.all((await jsonFiles(path.dirname(eventsDir(projectDir)))).map(readJson));
  // HU-5492: a verdict file holding no object (null, a number, a list) is no record
  const records = [...events, ...verdicts.filter(isRecord)];
  return [...new Map(records.map((r) => [reviewId(r), r])).values()];
}

/**
 * Sheds the events older than `maxAgeDays` whose loop has closed: a later approval or arbitration on their branch.
 * A loop still open keeps its events however old they are: they are the rejections the 3-rejection gate counts.
 */
export async function pruneReviewEvents(projectDir, { maxAgeDays, now = Date.now }) {
  const cutoff = now() - maxAgeDays * 86400000;
  const events = [];
  for (const file of await jsonFiles(eventsDir(projectDir))) {
    const { mtimeMs } = await fs.stat(file);
    events.push({ file, record: await readEvent(file), aged: mtimeMs < cutoff });
  }
  const closers = events.map((event) => event.record).filter(closesLoop);
  const closed = (record) => closers.some((closer) => closer.branch === record.branch && byTime(record, closer) < 0);
  for (const { file, record, aged } of events) {
    if (aged && closed(record)) await fs.unlink(file);
  }
}
