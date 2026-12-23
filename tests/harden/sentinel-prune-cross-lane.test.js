import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prunePendingMoves, readLaneSentinelState } from "../../src/harden/sentinel-lane-state.js";

let tmp, main, laneA, laneB;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
const statePath = (dir) => path.join(dir, ".karajan", "harness", "sentinel-state.json");
const write = (dir, state) => {
  const file = statePath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
};
const bytes = (dir) => fs.readFileSync(statePath(dir), "utf8");
const read = (dir) => JSON.parse(bytes(dir));
const mark = (sid, lane) => {
  const dir = path.join(main, ".git", "kj-lanes");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `session-${sid}.json`), JSON.stringify({ sid, lane }));
};
const moved = (at) => ({
  at, pending_moves: [{ card: "MARKER_SETTLED" }, { card: "MARKER_REMAINING" }],
  rag_hits: ["MARKER_HIT"], lanes: { MARKER_LANE: { edited_sources: ["MARKER_SOURCE"] } },
});

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-prune-cross-lane-")));
  main = path.join(tmp, "main");
  laneA = path.join(tmp, "lane-a");
  laneB = path.join(tmp, "lane-b");
  fs.mkdirSync(main);
  git(main, "init", "-q");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-q", "--detach", laneA);
  git(main, "worktree", "add", "-q", "--detach", laneB);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("HU-6062 pruning a session across lanes", () => {
  it("prunes the origin file and preserves the session and other sessions on the next read", () => {
    const original = moved(5);
    const staying = { at: 9, pending_moves: [{ card: "MARKER_SETTLED" }], rag_hits: ["MARKER_OTHER"] };
    write(laneA, { marker: "MARKER_STATE", sessions: { moved: original, staying } });
    mark("moved", laneB);
    const expected = { ...original, pending_moves: [{ card: "MARKER_REMAINING" }] };
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(original);
    expect(prunePendingMoves(laneB, "moved", ["MARKER_SETTLED"])).toBe(true);
    expect(read(laneA)).toEqual({ marker: "MARKER_STATE", sessions: { moved: expected, staying } });
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(expected);
  });

  it.each([[5, 10], [10, 5]])("prunes the latest external record (main %i, lane A %i)", (mainAt, originAt) => {
    write(main, { sessions: { moved: moved(mainAt) } });
    write(laneA, { sessions: { moved: moved(originAt) } });
    mark("moved", laneB);
    const selected = mainAt > originAt ? main : laneA;
    const unchanged = selected === main ? laneA : main;
    const before = bytes(unchanged);
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(moved(Math.max(mainAt, originAt)));
    expect(prunePendingMoves(laneB, "moved", ["MARKER_SETTLED"])).toBe(true);
    expect(read(selected).sessions.moved).toEqual({ ...moved(Math.max(mainAt, originAt)), pending_moves: [{ card: "MARKER_REMAINING" }] });
    expect(bytes(unchanged)).toBe(before);
    expect(readLaneSentinelState(laneB).sessions.moved.pending_moves).toEqual([{ card: "MARKER_REMAINING" }]);
  });

  it.each([[5, 10], [10, 5]])("prunes the latest record across lanes A and C (A %i, C %i)", (atA, atC) => {
    const laneC = path.join(tmp, "lane-c");
    git(main, "worktree", "add", "-q", "--detach", laneC);
    write(laneA, { sessions: { moved: moved(atA) } });
    write(laneC, { sessions: { moved: moved(atC) } });
    mark("moved", laneB);
    const selected = atA > atC ? laneA : laneC;
    const unchanged = selected === laneA ? laneC : laneA;
    const before = bytes(unchanged);
    expect(readLaneSentinelState(laneB).records).toEqual([statePath(selected)]);
    expect(prunePendingMoves(laneB, "moved", ["MARKER_SETTLED"])).toBe(true);
    expect(read(selected).sessions.moved).toEqual({ ...moved(Math.max(atA, atC)), pending_moves: [{ card: "MARKER_REMAINING" }] });
    expect(bytes(unchanged)).toBe(before);
    expect(readLaneSentinelState(laneB).records).toEqual([statePath(selected)]);
    expect(readLaneSentinelState(laneB).sessions.moved.pending_moves).toEqual([{ card: "MARKER_REMAINING" }]);
  });

  it("prefers the destination lane's record even when the origin is newer", () => {
    write(laneA, { sessions: { moved: moved(10) } });
    write(laneB, { sessions: { moved: moved(5) } });
    mark("moved", laneB);
    const before = bytes(laneA);
    expect(prunePendingMoves(laneB, "moved", ["MARKER_SETTLED"])).toBe(true);
    expect(read(laneB).sessions.moved).toEqual({ ...moved(5), pending_moves: [{ card: "MARKER_REMAINING" }] });
    expect(bytes(laneA)).toBe(before);
    expect(readLaneSentinelState(laneB).sessions.moved.pending_moves).toEqual([{ card: "MARKER_REMAINING" }]);
  });

  it.each(["absent", "unmarked"])("does not change files for a session that is %s in the lane", (condition) => {
    write(main, { sessions: { other: moved(1) } });
    write(laneA, { sessions: { [condition === "unmarked" ? "moved" : "other"]: moved(5) } });
    write(laneB, { sessions: { own: moved(2) } });
    const before = [main, laneA, laneB].map(bytes);
    expect(prunePendingMoves(laneB, "moved", ["MARKER_SETTLED"])).toBe(false);
    expect([main, laneA, laneB].map(bytes)).toEqual(before);
  });

  it("still prunes the main tree's own session", () => {
    write(main, { sessions: { moved: moved(5) } });
    write(laneA, { sessions: { moved: moved(10) } });
    const before = bytes(laneA);
    expect(prunePendingMoves(main, "moved", ["MARKER_SETTLED"])).toBe(true);
    expect(read(main).sessions.moved).toEqual({ ...moved(5), pending_moves: [{ card: "MARKER_REMAINING" }] });
    expect(bytes(laneA)).toBe(before);
    expect(readLaneSentinelState(main).sessions.moved.pending_moves).toEqual([{ card: "MARKER_REMAINING" }]);
  });
});
