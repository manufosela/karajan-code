import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { appendRecord, openRounds, readReviews, readRulings, repliesFile, reviewsFile, rulingsFile, turnedDown } from "../../src/review/thread-records.js";
import { positionOf, returnedReasons, reviewAnswers } from "../../src/review/thread-review.js";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";

let projectDir, ctx;
beforeEach(() => { projectDir = mkdtempSync(join(tmpdir(), "kj-thread-interface-")); ctx = { projectDir, cardId: "HU-6351" }; });
afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

it("keeps independent records and counts disagreement rounds per thread", () => {
  const review = (thread, lastAt, stands) => JSON.stringify({ thread, lastAt, stands, reason: "MARKER_REASON", head: "MARKER_HEAD" });
  expect(new Set([repliesFile(ctx), reviewsFile(ctx), rulingsFile(ctx)]).size).toBe(3);
  appendRecord(reviewsFile(ctx), review("MARKER_A", 1, true));
  appendRecord(reviewsFile(ctx), review("MARKER_B", 2, true));
  appendRecord(reviewsFile(ctx), review("MARKER_A", 3, false));
  appendRecord(reviewsFile(ctx), review("MARKER_A", 4, true));
  appendRecord(rulingsFile(ctx), JSON.stringify({ thread: "MARKER_B", lastAt: 2, ruling: "reject", reasoning: "MARKER_RULING" }));
  expect(readReviews(ctx).records).toHaveLength(4);
  expect(readRulings(ctx).records).toHaveLength(1);
  expect(openRounds(ctx, "MARKER_A")).toEqual([4]);
  expect(openRounds(ctx, "MARKER_B")).toEqual([]);
  expect(turnedDown(ctx, "MARKER_B")).toEqual([]);
});

it("reports unreadable records instead of treating a cut-off line as a review", () => {
  appendRecord(reviewsFile(ctx), JSON.stringify({ thread: "MARKER_A", lastAt: 1, stands: true, reason: "MARKER_REASON", head: "MARKER_HEAD" }));
  writeFileSync(reviewsFile(ctx), '{"thread":', { flag: "a" });
  appendRecord(reviewsFile(ctx), JSON.stringify({ thread: "MARKER_B", lastAt: 2, stands: false, reason: "MARKER_REASON", head: "MARKER_HEAD" }));
  expect(readReviews(ctx)).toMatchObject({ records: [expect.objectContaining({ thread: "MARKER_A" }), expect.objectContaining({ thread: "MARKER_B" })], unreadable: [expect.stringMatching(/line/)] });
});

it("reviews all answers together and returns each result and position", async () => {
  const answer = { at: 1, commit: "MARKER_COMMIT", test: "MARKER_TEST" };
  const askReviewer = vi.fn(async () => ({ ok: true, output: JSON.stringify({ threads: [{ id: "MARKER_A", stands: false, reason: "MARKER_FIXED" }, { id: "MARKER_B", stands: true, reason: "MARKER_STANDS" }] }) }));
  const weighed = ["MARKER_A", "MARKER_B"].map((id) => ({ thread: { id, body: `MARKER_COMMENT_${id}` }, side: "coder", answer }));
  const result = await reviewAnswers({ ...ctx, prHead: "MARKER_HEAD", askReviewer, run: async () => ({ exitCode: 0, stdout: "MARKER_DIFF" }) }, weighed, async () => false);
  expect(positionOf(answer)).toContain("MARKER_COMMIT");
  expect(positionOf(answer)).toContain("MARKER_TEST");
  expect(positionOf({ position: "MARKER_DISPUTE" })).toBe("MARKER_DISPUTE");
  expect(askReviewer).toHaveBeenCalledOnce();
  expect(askReviewer.mock.calls[0][0].prompt).toContain("MARKER_COMMENT_MARKER_A");
  expect(askReviewer.mock.calls[0][0].prompt).toContain("MARKER_COMMENT_MARKER_B");
  expect(result.get("MARKER_A")).toMatchObject({ stands: false, reason: "MARKER_FIXED" });
  expect(result.get("MARKER_B")).toMatchObject({ stands: true, reason: "MARKER_STANDS" });
});

it("returns the reason for an answer the reviewer turned down", () => {
  appendCardEvent(projectDir, ctx.cardId, { refusedFixed: [{ finding: "MARKER_A", problem: "MARKER_MISSING_TEST" }] });
  appendRecord(reviewsFile(ctx), JSON.stringify({ thread: "MARKER_B", lastAt: 1, stands: true, reason: "MARKER_STILL_STANDS", head: "MARKER_HEAD" }));
  const reasons = returnedReasons({ ...ctx, ids: ["MARKER_A", "MARKER_B"] });
  expect(reasons).toContain("MARKER_MISSING_TEST");
  expect(reasons).toContain("MARKER_STILL_STANDS");
});

it.each([
  ["already fixed", { at: 1, commit: "MARKER_COMMIT_LONG_COMMENT", test: "MARKER_TEST_LONG_COMMENT" }],
  ["disputed", { at: 2, position: "MARKER_DISPUTE_LONG_COMMENT" }],
])("keeps the %s position and thread details beside a clipped comment", async (_kind, answer) => {
  const thread = { id: "MARKER_THREAD_LONG", path: "MARKER_PATH.js", line: 42, author: "MARKER_AUTHOR", url: "https://example.test/MARKER_THREAD_LONG", body: `MARKER_COMMENT_START${"x".repeat(DIFF_CLIP_CHARS + 100)}` };
  const askReviewer = vi.fn(async () => ({ ok: true, output: '{"threads":[]}' }));
  await reviewAnswers({ ...ctx, prHead: "MARKER_HEAD", askReviewer, run: async () => ({ exitCode: 0, stdout: "" }) }, [{ thread, side: "coder", answer }], async () => false);
  const prompt = askReviewer.mock.calls[0][0].prompt;
  expect(prompt).toContain(positionOf(answer));
  expect(prompt).toContain(thread.id);
  expect(prompt).toContain(thread.path);
  expect(prompt).toContain(String(thread.line));
  expect(prompt).toContain(thread.author);
  expect(prompt).toContain("MARKER_COMMENT_START");
  expect(prompt).toMatch(/NOTE FROM KJ:[^\n]*https:\/\/example\.test\/MARKER_THREAD_LONG/);
});

it.each([
  ["alreadyFixed", { at: 1, commit: "MARKER_COMMIT", test: `MARKER_TEST_${"x".repeat(DIFF_CLIP_CHARS + 100)}` }],
  ["dispute", { at: 2, position: `MARKER_DISPUTE_${"x".repeat(DIFF_CLIP_CHARS + 100)}` }],
])("identifies the card event and %s field when an answer is clipped", async (field, answer) => {
  const askReviewer = vi.fn(async () => ({ ok: true, output: '{"threads":[]}' }));
  await reviewAnswers({ ...ctx, prHead: "MARKER_HEAD", askReviewer, run: async () => ({ exitCode: 0, stdout: "" }) }, [{ thread: { id: "MARKER_LONG_ANSWER", body: "MARKER_COMMENT" }, side: "coder", answer }], async () => false);
  const prompt = askReviewer.mock.calls[0][0].prompt;
  expect(prompt).toMatch(new RegExp(`NOTE FROM KJ:[^\\n]*\\.karajan/traces/card-events/HU-6351\\.jsonl[^\\n]*${field}`));
});

it("keeps every answer and the start of every long comment when evidence exceeds the prompt budget", async () => {
  const weighed = Array.from({ length: 12 }, (_, index) => ({
    thread: { id: `MARKER_THREAD_${index}`, path: `MARKER_PATH_${index}.js`, body: `MARKER_COMMENT_START_${index}_${"x".repeat(DIFF_CLIP_CHARS + 100)}` },
    side: "coder",
    answer: index % 2 ? { at: index, position: `MARKER_DISPUTE_${index}_${"y".repeat(1500)}_MARKER_END_${index}` } : { at: index, commit: `MARKER_COMMIT_${index}`, test: `MARKER_TEST_${index}_${"z".repeat(1500)}_MARKER_END_${index}` },
  }));
  const askReviewer = vi.fn(async () => ({ ok: true, output: '{"threads":[]}' }));
  await reviewAnswers({ ...ctx, prHead: "MARKER_HEAD", askReviewer, run: async () => ({ exitCode: 0, stdout: "MARKER_EVIDENCE".repeat(1500) }) }, weighed, async () => false);
  const prompt = askReviewer.mock.calls[0][0].prompt;
  expect(askReviewer).toHaveBeenCalledOnce();
  for (const [index, item] of weighed.entries()) {
    expect(prompt).toContain(positionOf(item.answer));
    expect(prompt).toContain(`MARKER_COMMENT_START_${index}_`);
  }
});
