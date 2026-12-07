// HU-5501: the append-only review log behind the 3-rejection gate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { currentLoop, reviewCorrectionRounds } from "../../src/review/correction-rounds.js";
import { eventsDir, reviewRecords } from "../../src/review/review-events.js";
import { VERDICT_TTL_DAYS, diffHash, saveVerdict } from "../../src/review/verdict-store.js";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-events-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const reject = (summary) => saveVerdict(dir, "diff", { verdict: "rejected", branch: "feat/x", summary });
const summaries = async () => (await reviewRecords(dir)).map((r) => r.summary).toSorted();

describe("review events (HU-5501)", () => {
  it("keeps one record per save of the same diff, counts a logged verdict file once, and an approval of that diff counts the rejection before it", async () => {
    await reject("one");
    const approved = await saveVerdict(dir, "diff", { verdict: "approved", branch: "feat/x", summary: "two" });
    expect([await summaries(), await reviewCorrectionRounds(dir, approved), fs.readdirSync(eventsDir(dir)).length]).toEqual([["one", "two"], 1, 2]);
  });

  it("still reads a verdict file saved before the log existed; a file it cannot parse, an event that is no record or a log it cannot list fails loudly, naming it", async () => {
    await reject("new");
    const store = path.dirname(eventsDir(dir));
    fs.writeFileSync(path.join(store, "legacy.json"), JSON.stringify({ summary: "legacy", diffHash: "old" }));
    fs.writeFileSync(path.join(store, "null.json"), "null");
    const failure = async (file, body) => {
      fs.writeFileSync(file, body);
      const outcome = await reviewRecords(dir).then(() => "read", (error) => error.message);
      fs.rmSync(file);
      return outcome;
    };
    const outcomes = [await summaries(), await failure(path.join(store, "broken.json"), "{"), await failure(path.join(eventsDir(dir), "null.json"), "null")];
    fs.rmSync(eventsDir(dir), { recursive: true });
    outcomes.push(await failure(eventsDir(dir), "not a folder"));
    const named = (...parts) => expect.stringContaining(path.join(store, ...parts));
    expect(outcomes).toEqual([["legacy", "new"], named("broken.json"), named("events", "null.json"), named("events")]);
  });

  it("logs a verdict file saved before the log existed before a new review of its diff overwrites it", async () => {
    const legacy = path.join(path.dirname(eventsDir(dir)), `${diffHash("diff")}.json`);
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, JSON.stringify({ verdict: "rejected", branch: "feat/x", summary: "legacy", diffHash: diffHash("diff"), timestamp: "2026-10-14T04:00:00Z" }));
    await reject("again");
    expect([fs.readdirSync(eventsDir(dir)).length, await summaries()]).toEqual([2, ["again", "legacy"]]);
  });

  it("never overwrites a verdict file it cannot parse, logs a review only once its verdict is saved, and one whose logging failed before its diff's next review", async () => {
    const verdictFile = path.join(path.dirname(eventsDir(dir)), `${diffHash("diff")}.json`);
    const outcome = (summary) => reject(summary).then(() => "saved", (error) => error.message);
    fs.mkdirSync(path.dirname(verdictFile), { recursive: true });
    fs.writeFileSync(verdictFile, "{");
    const corrupt = await outcome("corrupt");
    fs.rmSync(verdictFile);
    fs.symlinkSync(path.join(dir, "missing", "verdict.json"), verdictFile); // read as no verdict yet, written to nowhere
    const phantom = await outcome("phantom");
    fs.rmSync(verdictFile);
    fs.writeFileSync(eventsDir(dir), "not a folder");
    const unlogged = await outcome("unlogged");
    fs.rmSync(eventsDir(dir));
    await reject("next");
    expect([corrupt, phantom !== "saved", unlogged !== "saved", await summaries(), fs.readdirSync(eventsDir(dir)).length])
      .toEqual([expect.stringContaining(`malformed review file ${verdictFile}`), true, true, ["next", "unlogged"], 2]);
  });

  it("sheds an aged event once a later approval closed its loop, never an event of a loop still open", async () => {
    await reject("closed");
    await saveVerdict(dir, "diff", { verdict: "approved", branch: "feat/x", summary: "approval" });
    await saveVerdict(dir, "open diff", { verdict: "rejected", branch: "feat/y", summary: "open" });
    const aged = new Date(Date.now() - (VERDICT_TTL_DAYS + 1) * 24 * 60 * 60 * 1000);
    for (const name of fs.readdirSync(eventsDir(dir))) fs.utimesSync(path.join(eventsDir(dir), name), aged, aged);
    await saveVerdict(dir, "other diff", { verdict: "rejected", summary: "fresh" });
    const logged = fs.readdirSync(eventsDir(dir)).map((name) => JSON.parse(fs.readFileSync(path.join(eventsDir(dir), name), "utf8")).summary);
    expect(logged.toSorted()).toEqual(["approval", "fresh", "open"]);
  });

  it("keeps the order of reviews saved in the same millisecond, so an approval clears only the rejections before it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => vi.useRealTimers());
    await reject("one");
    await saveVerdict(dir, "diff", { verdict: "approved", branch: "feat/x", summary: "two" });
    await reject("three");
    await reject("four");
    const loop = currentLoop(await reviewRecords(dir), { branch: "feat/x" });
    expect(loop.map((r) => r.summary)).toEqual(["three", "four"]);
  });
});
