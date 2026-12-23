import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedRagLedger } from "./_seed-rag-ledger.js";
import { readRagLedger } from "../../src/review/rag-ledger.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { checkRagRequirement, checkRagVerdict } from "../../src/review/rag-requirement.js";
import * as cardLedger from "../../src/review/rag-card-ledger.js";
import { keepCardQueries, forgetClosedCards, isLane, joinSessions, readCardQueries, keepCardQueriesOrWarn, forgetCardsClosedOnBoard } from "../../src/review/rag-card-ledger.js";

let tmp, main, lane;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
const harness = (dir) => path.join(dir, ".karajan", "harness");
const cardFile = (id) => path.join(harness(lane), "rag-cards", `${id}.json`);
const query = { ts: 1, text: "MARKER_FIRST_QUERY", hits: ["src/marker-first.js"] };
const session = (at, q = query) => ({ at, rag_queries: [q], rag_hits: q.hits });
const writeState = (sessions) => fs.writeFileSync(path.join(harness(lane), "sentinel-state.json"), JSON.stringify({ sessions }));
const writeCard = (id, value) => {
  fs.mkdirSync(path.dirname(cardFile(id)), { recursive: true });
  fs.writeFileSync(cardFile(id), JSON.stringify(value));
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-card-rag-")));
  main = path.join(tmp, "main");
  lane = path.join(tmp, "lane");
  fs.mkdirSync(main);
  git(main, "init", "-q");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-q", "--detach", lane);
  seedRagLedger(lane);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("HU-6054 card RAG ledger", () => {
  it("retains the first round after more than five later sessions replace it", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    keepCardQueries(lane, "HU-1");
    writeState(Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`later${i}`, session(i + 2, { ts: i + 2, text: `MARKER_LATER_${i}`, hits: [`later/file${i}.js`] })])));
    const ledger = readRagLedger(lane, { cardId: "HU-1" });
    expect(ledger.queries).toContainEqual(query);
    expect(ledger.hits).toContain("src/marker-first.js");
  });

  it("deduplicates repeated keeps and the live session by timestamp and text", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    keepCardQueries(lane, "HU-1");
    const kept = keepCardQueries(lane, "HU-1");
    const ledger = readRagLedger(lane, { cardId: "HU-1" });
    expect(kept.queries).toEqual([query]);
    expect(kept.hits).toEqual(["src/marker-first.js"]);
    expect(ledger.queries).toEqual([query]);
    expect(ledger.hits).toEqual(["src/marker-first.js"]);
  });

  it("makes kept evidence available without a live session and isolates cards", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    keepCardQueries(lane, "HU-1");
    writeState({});
    expect(readRagLedger(lane, { cardId: "HU-1" })).toMatchObject({ available: true, queries: [query], hits: ["src/marker-first.js"] });
    expect(readRagLedger(lane, { cardId: "HU-2" })).toMatchObject({ available: false, queries: [], hits: [] });
    expect(readRagLedger(lane)).toMatchObject({ available: false, queries: [], hits: [] });
  });

  it("keeps the outgoing card's live queries when another card starts", () => {
    const first = { ts: 11, text: "MARKER_HU1_QUERY", hits: ["src/marker-hu1.js"] };
    cardLedger.startCardQueries(lane, "HU-1", { now: 10 });
    writeState({ first: session(11, first) });
    cardLedger.startCardQueries(lane, "HU-2", { now: 20 });
    writeState({});
    expect(readRagLedger(lane, { cardId: "HU-1" })).toMatchObject({ queries: [first], hits: first.hits });
    expect(readRagLedger(lane, { cardId: "HU-2" })).toMatchObject({ queries: [], hits: [] });
  });

  it("assigns shared session queries at the new card's start to the new card", () => {
    const first = { ts: 11, text: "MARKER_HU1_BOUNDARY", hits: ["src/marker-hu1-boundary.js"] };
    const boundary = { ts: 20, text: "MARKER_HU2_BOUNDARY", hits: ["src/marker-hu2-boundary.js"] };
    const later = { ts: 21, text: "MARKER_HU2_LATER", hits: ["src/marker-hu2-later.js"] };
    cardLedger.startCardQueries(lane, "HU-1", { now: 10 });
    writeState({ shared: { at: 21, rag_queries: [first, boundary, later], rag_hits: [...first.hits, ...boundary.hits, ...later.hits] } });
    cardLedger.startCardQueries(lane, "HU-2", { now: 20 });
    expect(readCardQueries(lane, "HU-1")).toEqual({ queries: [first], hits: first.hits });
    expect(keepCardQueries(lane, "HU-2")).toEqual({ queries: [boundary, later], hits: [...boundary.hits, ...later.hits] });
  });

  it("keeps only the active card's queries and their own hits from a shared session", () => {
    const first = { ts: 11, text: "MARKER_HU1_FIRST", hits: ["src/marker-hu1.js"] };
    const second = { ts: 21, text: "MARKER_HU2", hits: ["src/marker-hu2.js"] };
    cardLedger.startCardQueries(lane, "HU-1", { now: 10 });
    writeState({ shared: { at: 11, rag_queries: [first], rag_hits: first.hits } });
    expect(keepCardQueries(lane, "HU-1")).toEqual({ queries: [first], hits: first.hits });
    cardLedger.startCardQueries(lane, "HU-2", { now: 20 });
    writeState({ shared: { at: 21, rag_queries: [first, second], rag_hits: [...first.hits, ...second.hits] } });
    expect(keepCardQueries(lane, "HU-2")).toEqual({ queries: [second], hits: second.hits });
    expect(keepCardQueries(lane, "HU-1")).toEqual({ queries: [first], hits: first.hits });
    expect(readRagLedger(lane, { cardId: "HU-2" }).queries).toContainEqual(first);
    expect(readRagLedger(lane, { cardId: "HU-2" }).hits).toContain(first.hits[0]);
    writeState({});
    expect(readRagLedger(lane, { cardId: "HU-2" })).toMatchObject({ queries: [second], hits: second.hits });
  });

  it("adds a returning card's new queries without taking the intervening card's queries", () => {
    const first = { ts: 11, text: "MARKER_FIRST", hits: ["src/marker-first.js"] };
    const second = { ts: 21, text: "MARKER_SECOND", hits: ["src/marker-second.js"] };
    const returned = { ts: 31, text: "MARKER_RETURNED", hits: ["src/marker-returned.js"] };
    cardLedger.startCardQueries(lane, "HU-1", { now: 10 });
    writeState({ shared: { at: 11, rag_queries: [first], rag_hits: first.hits } });
    keepCardQueries(lane, "HU-1");
    cardLedger.startCardQueries(lane, "HU-2", { now: 20 });
    writeState({ shared: { at: 21, rag_queries: [first, second], rag_hits: [...first.hits, ...second.hits] } });
    keepCardQueries(lane, "HU-2");
    cardLedger.startCardQueries(lane, "HU-1", { now: 30 });
    writeState({ shared: { at: 31, rag_queries: [first, second, returned], rag_hits: [...first.hits, ...second.hits, ...returned.hits] } });
    expect(keepCardQueries(lane, "HU-1")).toEqual({ queries: [first, returned], hits: [...first.hits, ...returned.hits] });
  });

  it("does not move the start when the active card starts again", () => {
    const first = { ts: 11, text: "MARKER_FIRST", hits: ["src/marker-first.js"] };
    cardLedger.startCardQueries(lane, "HU-1", { now: 10 });
    writeState({ shared: session(11, first) });
    cardLedger.startCardQueries(lane, "HU-1", { now: 20 });
    expect(keepCardQueries(lane, "HU-1")).toEqual({ queries: [first], hits: first.hits });
  });

  it("checks the verdict after all querying sessions disappear", () => {
    writeState({ first: session(1) });
    const review = checkRagRequirement({ stagedFiles: ["src/marker-first.js"], ledger: readRagLedger(lane) });
    expect(review).toMatchObject({ ok: true, mode: "pass", covered: ["src/marker-first.js"] });
    writeState({});
    const { harness, verified, notInstalled, mismatched, drift } = readRagLedger(lane);
    expect(checkRagVerdict({ stagedFiles: ["src/marker-first.js"], rag: { mode: review.mode, covered: review.covered }, harness, verified, notInstalled, mismatched, drift })).toMatchObject({ ok: true, mode: "pass" });
  });

  it("treats a broken card file as empty without throwing", () => {
    writeState({});
    writeCard("HU-1", {});
    fs.writeFileSync(cardFile("HU-1"), "{broken");
    expect(() => readRagLedger(lane, { cardId: "HU-1" })).not.toThrow();
    expect(readRagLedger(lane, { cardId: "HU-1" })).toMatchObject({ available: false, queries: [], hits: [] });
  });

  it("preserves harness verification and blocks when a hook is tampered with", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    keepCardQueries(lane, "HU-1");
    writeState({});
    const baseline = readRagLedger(lane);
    const kept = readRagLedger(lane, { cardId: "HU-1" });
    expect(kept).toMatchObject({ verified: baseline.verified, mismatched: baseline.mismatched });
    expect(kept.verified).toBe(true);
    const settingsFile = path.join(lane, ".claude", "settings.local.json");
    const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    delete settings.hooks.PostToolUse;
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const plain = readRagLedger(lane);
    const tampered = readRagLedger(lane, { cardId: "HU-1" });
    expect(plain).toMatchObject({ available: false, queries: [], hits: [] });
    expect(tampered).toMatchObject({ available: plain.available, reason: plain.reason, queries: plain.queries, hits: plain.hits });
    expect(tampered).toMatchObject({ verified: plain.verified, mismatched: plain.mismatched });
    expect(plain.verified).toBe(false);
    expect(tampered.mismatched.length).toBeGreaterThan(0);
    expect(checkRagRequirement({ stagedFiles: ["src/marker-first.js"], ledger: plain }).ok).toBe(false);
    expect(checkRagRequirement({ stagedFiles: ["src/marker-first.js"], ledger: tampered }).ok).toBe(false);
  });

  it("removes only closed cards and leaves running and unknown cards", () => {
    const statuses = { "HU-1": "done", "HU-2": "failed", "HU-3": "skipped", "HU-4": "running" };
    for (const id of [...Object.keys(statuses), "HU-5"]) writeCard(id, { card: id, queries: [query], hits: query.hits });
    forgetClosedCards(lane, { statusOf: (id) => statuses[id] ?? null });
    expect(["HU-1", "HU-2", "HU-3"].map((id) => fs.existsSync(cardFile(id)))).toEqual([false, false, false]);
    expect(["HU-4", "HU-5"].map((id) => fs.existsSync(cardFile(id)))).toEqual([true, true]);
  });

  it("removes closed card evidence using the shared board's local copy", async () => {
    fs.writeFileSync(path.join(lane, ".karajan", "board.yml"), "backend: github\nrepo: marker/project\n");
    fs.writeFileSync(path.join(lane, ".karajan", "board-cache.json"), JSON.stringify({ hus: [{ short_id: "HU-1", status: "done" }, { short_id: "HU-2", status: "running" }] }));
    for (const id of ["HU-1", "HU-2"]) writeCard(id, { card: id, queries: [query], hits: query.hits });
    const warnings = [];
    const removed = await forgetCardsClosedOnBoard(lane, { warn: (message) => warnings.push(message) });
    expect(removed).toEqual(["HU-1"]);
    expect(fs.existsSync(cardFile("HU-1"))).toBe(false);
    expect(fs.existsSync(cardFile("HU-2"))).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("removes closed card evidence using local plans and their short IDs", async () => {
    const previousPlans = process.env.KJ_PLANS_DIR;
    process.env.KJ_PLANS_DIR = path.join(tmp, "plans");
    try {
      await savePlan(lane, { planId: "marker-plan", version: 2, hus: [
        { id: "hu_generated_one", short_id: "HU-1", status: "done" },
        { id: "hu_generated_two", short_id: "HU-2", status: "running" },
      ] });
      for (const id of ["HU-1", "HU-2", "HU-3"]) writeCard(id, { card: id, queries: [query], hits: query.hits });
      const warnings = [];
      const removed = await forgetCardsClosedOnBoard(lane, { warn: (message) => warnings.push(message) });
      expect(removed).toEqual(["HU-1"]);
      expect(fs.existsSync(cardFile("HU-1"))).toBe(false);
      expect(fs.existsSync(cardFile("HU-2"))).toBe(true);
      expect(fs.existsSync(cardFile("HU-3"))).toBe(true);
      expect(warnings).toEqual([]);
    } finally {
      if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR;
      else process.env.KJ_PLANS_DIR = previousPlans;
    }
  });

  it("starts card queries without failing the command when the active card cannot be saved", () => {
    const warnings = [];
    cardLedger.startCardQueriesOrWarn(lane, "HU-1", { warn: (message) => warnings.push(message) });
    expect(JSON.parse(fs.readFileSync(path.join(harness(lane), "rag-active-card.json"), "utf8")).card).toBe("HU-1");
    fs.rmSync(path.join(harness(lane), "rag-active-card.json"));
    fs.mkdirSync(path.join(harness(lane), "rag-active-card.json"));
    expect(() => cardLedger.startCardQueriesOrWarn(lane, "HU-2", { warn: (message) => warnings.push(message) })).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("HU-2");
  });

  it("leaves evidence alone without a shared board local copy and does not warn", async () => {
    fs.writeFileSync(path.join(lane, ".karajan", "board.yml"), "backend: github\nrepo: marker/project\n");
    writeCard("HU-1", { card: "HU-1", queries: [query], hits: query.hits });
    const warnings = [];
    const removed = await forgetCardsClosedOnBoard(lane, { warn: (message) => warnings.push(message) });
    expect(removed).toEqual([]);
    expect(fs.existsSync(cardFile("HU-1"))).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("recognizes linked worktrees and joins session evidence in timestamp order", () => {
    const later = { ts: 2, text: "MARKER_SECOND", hits: ["src/marker-second.js"] };
    expect(isLane(lane)).toBe(true);
    expect(isLane(main)).toBe(false);
    expect(joinSessions([session(2, later), session(1), session(1)])).toEqual({ queries: [query, later], hits: ["src/marker-second.js", "src/marker-first.js"] });
  });

  it("reads only valid card evidence in a lane", () => {
    writeCard("HU-1", { queries: [query], hits: query.hits });
    expect(readCardQueries(lane, "HU-1")).toEqual({ queries: [query], hits: query.hits });
    expect(readCardQueries(lane, "HU-2")).toBeNull();
    expect(readCardQueries(lane, "../HU-1")).toBeNull();
    expect(readCardQueries(main, "HU-1")).toBeNull();
  });

  it("warns rather than failing when card evidence cannot be kept", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    fs.writeFileSync(path.join(harness(lane), "rag-cards"), "MARKER_BLOCKED_DIRECTORY");
    const warnings = [];
    expect(() => keepCardQueriesOrWarn(lane, "HU-1", { warn: (message) => warnings.push(message) })).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("HU-1");
  });

  it("does not write for path-like card ids or the main tree", () => {
    writeState({ first: session(1) });
    seedRagLedger(main, ["src/marker-main.js"]);
    keepCardQueries(lane, "../MARKER_ESCAPE");
    keepCardQueries(main, "HU-1");
    expect(fs.existsSync(path.join(harness(lane), "MARKER_ESCAPE.json"))).toBe(false);
    expect(fs.existsSync(path.join(harness(lane), "rag-cards"))).toBe(false);
    expect(fs.existsSync(path.join(harness(main), "rag-cards"))).toBe(false);
  });

  it("does not create card evidence when there is no ledger", () => {
    writeState({});
    keepCardQueries(lane, "HU-1");
    expect(fs.existsSync(cardFile("HU-1"))).toBe(false);
  });

  it("passes the review requirement for a file only the kept query returned", () => {
    cardLedger.startCardQueries(lane, "HU-1", { now: 0 });
    writeState({ first: session(1) });
    keepCardQueries(lane, "HU-1");
    writeState({ later: session(2, { ts: 2, text: "MARKER_OTHER", hits: ["other/file.js"] }) });
    const ledger = readRagLedger(lane, { cardId: "HU-1" });
    expect(checkRagRequirement({ stagedFiles: ["src/marker-first.js"], ledger })).toMatchObject({ ok: true, mode: "pass", covered: ["src/marker-first.js"] });
    expect(checkRagRequirement({ stagedFiles: ["src/marker-first.js"], ledger: readRagLedger(lane, { cardId: "HU-2" }) }).ok).toBe(false);
  });
});
