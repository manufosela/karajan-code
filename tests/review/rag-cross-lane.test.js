// HU-6043: sessions retain their original Sentinel file when entering another lane.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLaneSentinelState } from "../../src/harden/sentinel-lane-state.js";
import { readRagLedger } from "../../src/review/rag-ledger.js";
import { checkRagRequirement } from "../../src/review/rag-requirement.js";

let tmp, main, laneA, laneB;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
const statePath = (dir) => path.join(dir, ".karajan", "harness", "sentinel-state.json");
const write = (dir, state) => {
  const file = statePath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
};
const mark = (sid, lane) => {
  const dir = path.join(main, ".git", "kj-lanes");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `session-${sid}.json`), JSON.stringify({ sid, lane }));
};
const session = (at, hit = "src/marker.js") => ({
  at, rag_queries: [{ ts: at, text: `MARKER_QUERY_${at}`, hits: [hit] }], rag_hits: [hit],
});
const refusal = (ledger) => checkRagRequirement({
  stagedFiles: ["other/unanswered.js"], ledger: { ...ledger, harness: true, verified: true, notInstalled: false },
});

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cross-lane-")));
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

describe("HU-6043 cross-lane Sentinel ledger", () => {
  it("includes the marked session's queries and hits from its original lane", () => {
    const moved = session(5);
    write(laneA, { sessions: { moved } });
    mark("moved", laneB);
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(moved);
    expect(readRagLedger(laneB)).toMatchObject({ available: true, queries: moved.rag_queries, hits: moved.rag_hits });
  });

  it("excludes another live session marked in the original lane", () => {
    write(laneA, { sessions: { moved: session(5), staying: session(9, "other/staying.js") } });
    mark("moved", laneB);
    mark("staying", laneA);
    expect(Object.keys(readLaneSentinelState(laneB).sessions)).toEqual(["moved"]);
    expect(readRagLedger(laneB).hits).toEqual(["src/marker.js"]);
  });

  it("prefers the destination lane's entry even when the original is newer", () => {
    write(laneA, { sessions: { moved: session(99, "old/origin.js") } });
    write(laneB, { sessions: { moved: session(1, "own/destination.js") } });
    mark("moved", laneB);
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(session(1, "own/destination.js"));
  });

  it.each([[10, 5], [5, 10]])("chooses the latest entry outside the destination (main %i, origin %i)", (mainAt, originAt) => {
    write(main, { sessions: { moved: session(mainAt, "main/entry.js") } });
    write(laneA, { sessions: { moved: session(originAt, "origin/entry.js") } });
    mark("moved", laneB);
    expect(readLaneSentinelState(laneB).sessions.moved).toEqual(mainAt > originAt ? session(mainAt, "main/entry.js") : session(originAt, "origin/entry.js"));
  });

  it.each(["broken", "missing"])("keeps other state when the origin file is %s", (condition) => {
    write(main, { sessions: { mainSession: session(3) } });
    write(laneB, { sessions: { own: session(4) } });
    mark("mainSession", laneB);
    if (condition === "broken") {
      fs.mkdirSync(path.dirname(statePath(laneA)), { recursive: true });
      fs.writeFileSync(statePath(laneA), "{broken");
    }
    expect(Object.keys(readLaneSentinelState(laneB).sessions).sort()).toEqual(["mainSession", "own"]);
  });

  it("ignores a registered worktree that no longer exists on disk", () => {
    write(laneB, { sessions: { own: session(4) } });
    fs.rmSync(laneA, { recursive: true, force: true });
    expect(readLaneSentinelState(laneB).sessions).toEqual({ own: session(4) });
  });

  it("names the original state file in a refusal for an uncovered source", () => {
    write(laneA, { sessions: { moved: session(5) } });
    write(laneB, { sessions: {} });
    mark("moved", laneB);
    const result = refusal(readRagLedger(laneB));
    expect(result.ok).toBe(false);
    expect(result.uncovered).toEqual(["other/unanswered.js"]);
    expect(result.reason).toContain(statePath(laneA));
  });

  it("keeps the existing refusal text when no session is recorded in another lane", () => {
    write(laneB, { sessions: { own: session(5) } });
    const result = refusal(readRagLedger(laneB));
    expect(result.reason).toBe('The RAG must have answered about code before it is reviewed (1 staged source) — no query of this session returned 1 of them (other/unanswered.js): ask what they do and where else that concept lives, then run `kj review --staged` again. Only a human grant lifts this: kj policy grant --rule method.rag.code --until <iso> --reason "<why>"');
  });

  it("returns the main tree's own state unchanged", () => {
    const own = { sessions: { mainSession: session(1) } };
    write(main, own);
    write(laneA, { sessions: { moved: session(5) } });
    mark("moved", laneB);
    expect(readLaneSentinelState(main)).toEqual(own);
  });
});
