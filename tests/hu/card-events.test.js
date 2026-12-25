// HU-5923 (ADR 0090): card events store, terminal formatting, live --follow (with graceMs and start events) and `kj hu events`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendCardEvent, cardEventsFile, followCardEvents, formatCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { huCommand } from "../../src/commands/hu.js";

let dir;
const parseJsonLine = (line) => { try { return JSON.parse(line); } catch { return line; } };

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-card-events-"))); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("card events store, formatting and --follow", () => {
  it("refuses any card id kj cannot safely name a file after", () => {
    expect(() => cardEventsFile(dir, "../escape")).toThrow(/not a card id/);
    expect(() => cardEventsFile(dir, "a/b")).toThrow(/not a card id/);
    expect(() => cardEventsFile(dir, "")).toThrow(/not a card id/);
    expect(() => cardEventsFile(dir, "HU 1")).toThrow(/not a card id/);
    expect(cardEventsFile(dir, "HU-5923")).toMatch(/HU-5923\.jsonl$/);
  });

  it("reads only whole newline-terminated lines and ignores a trailing partial line until finished", () => {
    expect(readCardEvents(dir, "HU-5923")).toEqual([]);
    const file = cardEventsFile(dir, "HU-5923");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ card: "HU-5923", command: "kj test", outcome: "MARKER_LINE_1" })}\n{"card":"HU-5923","outcome":"MARKER_PARTIAL`);
    const partial = readCardEvents(dir, "HU-5923");
    fs.appendFileSync(file, '"}\n');
    const complete = readCardEvents(dir, "HU-5923");
    expect(partial).toHaveLength(1);
    expect(partial[0].outcome).toBe("MARKER_LINE_1");
    expect(complete).toHaveLength(2);
    expect(complete[1].outcome).toBe("MARKER_PARTIAL");
  });

  it("recovers from a trailing unterminated fragment on the next append and never returns the fragment", () => {
    const file = cardEventsFile(dir, "HU-5923");
    const first = { at: "2026-01-01T00:00:00.000Z", card: "HU-5923", command: "kj test", outcome: "MARKER_FIRST" };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(first)}\n{"card":"HU-5923","outcome":"MARKER_FRAGMENT`);
    const second = appendCardEvent(dir, "HU-5923", { command: "kj code", outcome: "MARKER_SECOND" });
    const afterFirstAppend = readCardEvents(dir, "HU-5923");
    const third = appendCardEvent(dir, "HU-5923", { command: "kj review --staged", outcome: "MARKER_THIRD" });
    const afterSecondAppend = readCardEvents(dir, "HU-5923");
    expect(afterFirstAppend).toEqual([first, second]);
    expect(afterSecondAppend).toEqual([first, second, third]);
    expect(afterSecondAppend.some((e) => JSON.stringify(e).includes("MARKER_FRAGMENT"))).toBe(false);
  });

  it("formats hops and prints each stop kind as done, human review (with recommendation) or anomaly with its reason", () => {
    const hopOnly = formatCardEvent({ command: "kj test --card HU-1 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written", next: "kj code --card HU-1 --brief --cycle" });
    const done = formatCardEvent({ command: "kj commit --card HU-1 --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_DONE_WHY" });
    const humanWithRec = formatCardEvent({ command: "kj solomon --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "ruling human", stop: "human", reason: "MARKER_HUMAN_WHY", recommendation: "MARKER_HUMAN_REC" });
    const humanNoRec = formatCardEvent({ stop: "human", reason: "MARKER_REPEAT_WHY" });
    const anomalyEv = formatCardEvent({ command: "kj code --card HU-1 --brief --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "failed", stop: "anomaly", reason: "MARKER_BOOM" });
    expect(hopOnly).toBe("kj test --card HU-1 --cycle (gemini gemini-3-pro): tests written → kj code --card HU-1 --brief --cycle");
    expect(done.split("\n")).toEqual(["kj commit --card HU-1 --cycle (claude claude-sonnet-4-6): committed abc1234 → gh pr create --fill --base main", "done: MARKER_DONE_WHY"]);
    expect(humanWithRec.split("\n")).toEqual(["kj solomon --cycle (gemini gemini-3-pro): ruling human", "human review: MARKER_HUMAN_WHY (recommendation: MARKER_HUMAN_REC)"]);
    expect(humanNoRec).toBe("human review: MARKER_REPEAT_WHY");
    expect(anomalyEv.split("\n")).toEqual(["kj code --card HU-1 --brief --cycle (claude claude-sonnet-4-6): failed", "anomaly: MARKER_BOOM"]);
  });

  it("formats a start event as started: <command> (<agent> <model>)", () => {
    const started = formatCardEvent({ start: true, command: "kj test --card HU-1 --cycle", agent: "gemini", model: "gemini-3-pro" });
    expect(started).toBe("started: kj test --card HU-1 --cycle (gemini gemini-3-pro)");
  });

  it("--follow prints history first and ends only on a stop written after it began (done, human or anomaly)", async () => {
    appendCardEvent(dir, "HU-1", { command: "kj test --card HU-1 --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_OLD_STOP" });
    const printed1 = [];
    const follow1 = followCardEvents({ projectDir: dir, cardId: "HU-1", print: (l) => printed1.push(l), pollMs: 5 });
    await new Promise((r) => setTimeout(r, 30));
    appendCardEvent(dir, "HU-1", { command: "kj commit --card HU-1 --cycle", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_NEW_DONE" });
    const end1 = await follow1;

    const printed2 = [];
    const follow2 = followCardEvents({ projectDir: dir, cardId: "HU-1", print: (l) => printed2.push(l), pollMs: 5 });
    await new Promise((r) => setTimeout(r, 30));
    appendCardEvent(dir, "HU-1", { command: "kj solomon --cycle", outcome: "ruling human", stop: "human", reason: "MARKER_HUMAN_STOP", recommendation: "MARKER_REC" });
    const end2 = await follow2;

    expect(end1.stop).toBe("done");
    expect(end1.reason).toBe("MARKER_NEW_DONE");
    expect(printed1[0]).toContain("MARKER_OLD_STOP");
    expect(printed1.at(-1)).toContain("done: MARKER_NEW_DONE");
    expect(end2.stop).toBe("human");
    expect(printed2.at(-1)).toContain("human review: MARKER_HUMAN_STOP (recommendation: MARKER_REC)");
    expect(readCardEvents(dir, "HU-1")).toHaveLength(3);
  });

  it("--follow returns the history's last stop after graceMs when the chain already ended and no new event arrives", async () => {
    appendCardEvent(dir, "HU-G1", { start: true, command: "kj review --staged --cycle", agent: "codex", model: "gpt-5.3-codex" });
    const doneEv = appendCardEvent(dir, "HU-G1", { command: "kj commit --card HU-G1 --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_ALREADY_DONE" });
    const printed = [];
    let settled = false;
    const unblock = setTimeout(() => { if (!settled) appendCardEvent(dir, "HU-G1", { stop: "anomaly", reason: "MARKER_FOLLOW_HUNG" }); }, 250);
    const stopped = await followCardEvents({ projectDir: dir, cardId: "HU-G1", print: (l) => printed.push(l), pollMs: 5, graceMs: 40 })
      .finally(() => { settled = true; clearTimeout(unblock); });
    expect(stopped).toEqual(doneEv);
    expect(printed).toHaveLength(2);
    expect(printed[0]).toBe("started: kj review --staged --cycle (codex gpt-5.3-codex)");
    expect(printed[1]).toContain("done: MARKER_ALREADY_DONE");
  });

  it("--follow follows a new chain until its own stop when a new event arrives within graceMs of an old stop", async () => {
    appendCardEvent(dir, "HU-G2", { command: "kj test --card HU-G2 --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_OLD_CHAIN_STOP" });
    const printed = [];
    const follow = followCardEvents({ projectDir: dir, cardId: "HU-G2", print: (l) => printed.push(l), pollMs: 5, graceMs: 120 });
    await new Promise((r) => setTimeout(r, 20));
    appendCardEvent(dir, "HU-G2", { start: true, command: "kj test --card HU-G2 --cycle", agent: "gemini", model: "gemini-3-pro" });
    await new Promise((r) => setTimeout(r, 150));
    const newStop = appendCardEvent(dir, "HU-G2", { command: "kj commit --card HU-G2 --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_NEW_CHAIN_DONE" });
    const stopped = await follow;
    expect(stopped).toEqual(newStop);
    expect(printed[0]).toContain("MARKER_OLD_CHAIN_STOP");
    expect(printed[1]).toBe("started: kj test --card HU-G2 --cycle (gemini gemini-3-pro)");
    expect(printed.at(-1)).toContain("done: MARKER_NEW_CHAIN_DONE");
  });

  it("--follow treats history ending in a start or an open hop as an open chain and waits past graceMs for its stop", async () => {
    appendCardEvent(dir, "HU-G3", { start: true, command: "kj test --card HU-G3 --cycle", agent: "gemini", model: "gemini-3-pro" });
    const printed3 = [];
    let resolved3 = false;
    const follow3 = followCardEvents({ projectDir: dir, cardId: "HU-G3", print: (l) => printed3.push(l), pollMs: 5, graceMs: 30 }).then((e) => { resolved3 = true; return e; });
    await new Promise((r) => setTimeout(r, 80));
    const openAfterStart = !resolved3;
    const stop3 = appendCardEvent(dir, "HU-G3", { command: "kj test --card HU-G3 --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_START_CHAIN_STOP" });
    const end3 = await follow3;

    appendCardEvent(dir, "HU-G4", { command: "kj test --card HU-G4 --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_PREV_STOP" });
    appendCardEvent(dir, "HU-G4", { command: "kj test --card HU-G4 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written", next: "kj code --card HU-G4 --brief --cycle" });
    const printed4 = [];
    let resolved4 = false;
    const follow4 = followCardEvents({ projectDir: dir, cardId: "HU-G4", print: (l) => printed4.push(l), pollMs: 5, graceMs: 30 }).then((e) => { resolved4 = true; return e; });
    await new Promise((r) => setTimeout(r, 80));
    const openAfterHop = !resolved4;
    const stop4 = appendCardEvent(dir, "HU-G4", { command: "kj solomon --cycle", outcome: "ruling human", stop: "human", reason: "MARKER_OPEN_HOP_STOP" });
    const end4 = await follow4;

    expect(openAfterStart).toBe(true);
    expect(end3).toEqual(stop3);
    expect(printed3[0]).toBe("started: kj test --card HU-G3 --cycle (gemini gemini-3-pro)");
    expect(openAfterHop).toBe(true);
    expect(end4).toEqual(stop4);
    expect(printed4.at(-1)).toContain("human review: MARKER_OPEN_HOP_STOP");
  });
});

describe("kj hu events --card <id> --follow", () => {
  it("prints one stored JSON event per line (JSON Lines), history included, with --follow --json", async () => {
    const lines = [];
    vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m)));
    appendCardEvent(dir, "HU-J1", { command: "kj test --card HU-J1 --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_PREV_JSONL" });
    appendCardEvent(dir, "HU-J1", { start: true, command: "kj test --card HU-J1 --cycle", agent: "gemini", model: "gemini-3-pro" });
    appendCardEvent(dir, "HU-J1", { command: "kj test --card HU-J1 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written", next: "kj code --card HU-J1 --brief --cycle" });
    const following = huCommand({ config: { projectDir: dir }, action: "events", flags: { card: "HU-J1", follow: true, json: true } });
    await new Promise((r) => setTimeout(r, 30));
    const liveStop = appendCardEvent(dir, "HU-J1", { command: "kj commit --card HU-J1 --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_JSONL_DONE" });
    const stopped = await following;
    const stored = readCardEvents(dir, "HU-J1");
    expect(lines).toHaveLength(stored.length);
    expect(lines.every((l) => !l.includes("\n"))).toBe(true);
    expect(lines.map(parseJsonLine)).toEqual(stored);
    expect(stopped).toEqual(liveStop);
  });

  it("prints readable text without --json when using --follow", async () => {
    const lines = [];
    vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m)));
    appendCardEvent(dir, "HU-J2", { start: true, command: "kj test --card HU-J2 --cycle", agent: "gemini", model: "gemini-3-pro" });
    appendCardEvent(dir, "HU-J2", { command: "kj test --card HU-J2 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written", next: "kj code --card HU-J2 --brief --cycle" });
    const following = huCommand({ config: { projectDir: dir }, action: "events", flags: { card: "HU-J2", follow: true } });
    await new Promise((r) => setTimeout(r, 30));
    appendCardEvent(dir, "HU-J2", { command: "kj commit --card HU-J2 --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234", next: "gh pr create --fill --base main", stop: "done", reason: "MARKER_TEXT_DONE" });
    const stopped = await following;
    expect(stopped.reason).toBe("MARKER_TEXT_DONE");
    expect(lines[0]).toBe("started: kj test --card HU-J2 --cycle (gemini gemini-3-pro)");
    expect(lines[1]).toBe("kj test --card HU-J2 --cycle (gemini gemini-3-pro): tests written → kj code --card HU-J2 --brief --cycle");
    expect(lines[2]).toContain("done: MARKER_TEXT_DONE");
    expect(lines.every((l) => !l.trim().startsWith("{"))).toBe(true);
  });
});
