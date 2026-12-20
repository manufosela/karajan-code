// HU-5834 (ADR 0087): each transition of the card's table moves the card on its configured board(s);
// PR merge closes the card with its commits and PR; a down external board warns by name without blocking.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { BoardOfflineError } from "../../src/hu/board-errors.js";
import { CARD_STATES } from "../../src/hu/card-flow.js";
import { loadPlan, savePlan } from "../../src/plan/plan-store.js";
import {
  BOARD_STATUS_FOR_STATE,
  boardStatusFor,
  resolveActiveBoards,
  syncCardBoard,
} from "../../src/hu/board-sync.js";

const PR_URL = "https://github.com/acme/app/pull/42";
const MERGED_PR = { state: "merged", number: 42, url: PR_URL, mergedAt: "2026-12-19T18:00:00Z" };
const LINEAR_CFG = {
  backend: "linear",
  linear: { team: "ENG", label: "kj:hu", states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" } },
};
const GITHUB_CFG = { backend: "github", repo: "acme/app" };
const LOCAL_CFG = { backend: "local" };
const PG_CONFIG = { state_backend: "planning-game", planning_game: { enabled: true, project: "KJC" } };

let dir, plansDir, plans0, logger;
const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const git = (...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
    env: isolatedGitEnv(),
    encoding: "utf8",
  });
const makeManager = () => ({ move: vi.fn(async (id, status) => ({ short_id: id, status })) });
const seedLocalCard = (status = "pending") => savePlan(dir, {
  planId: "p-5834",
  version: 2,
  hus: [{ id: "hu_5834", short_id: "HU-5834", title: "MARKER_LOCAL_CARD", status }],
});

beforeEach(() => {
  plans0 = process.env.KJ_PLANS_DIR;
  dir = mkTmp("kj-hu5834-unit-");
  plansDir = mkTmp("kj-hu5834-plans-");
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE_HU5834\n");
  git("add", "README.md");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "feat/HU-5834-board-sync-unit");
  fs.writeFileSync(path.join(dir, "src.js"), "export const MARKER_CHANGE = 1;\n");
  git("add", "src.js");
  git("commit", "-qm", "feat: MARKER_COMMIT_HU5834");
});

afterEach(() => {
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("board status mapping for every card table state (HU-5834)", () => {
  it("maps every state in CARD_STATES to pending, running or done and fails loud on unknown states", () => {
    expect(Object.isFrozen(BOARD_STATUS_FOR_STATE)).toBe(true);
    expect(Object.keys(BOARD_STATUS_FOR_STATE)).toEqual([...CARD_STATES]);
    expect(boardStatusFor("new")).toBe("pending");
    expect(boardStatusFor("merged")).toBe("done");
    for (const active of CARD_STATES.filter((s) => s !== "new" && s !== "merged")) {
      expect(boardStatusFor(active)).toBe("running");
    }
    expect(() => boardStatusFor("MARKER_UNKNOWN_STATE")).toThrow(/state/i);
  });
});

describe("AC1: configured board moves on transition; HU Board only when no other; PG only when chosen", () => {
  it("Linear configured: selects only Linear and moves it without requiring HU Board or Planning Game", async () => {
    const [linear, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => LINEAR_CFG, loadManager: vi.fn(async () => linear), planningGame };
    const active = await resolveActiveBoards({ projectDir: dir, config: {}, deps });
    const res = await syncCardBoard({ projectDir: dir, cardId: "ENG-42", state: "code_written", config: {}, logger, deps });
    expect(active.map((b) => b.kind)).toEqual(["linear"]);
    expect(linear.move).toHaveBeenCalledWith("ENG-42", "running", expect.objectContaining({ state: "code_written" }));
    expect(planningGame.move).not.toHaveBeenCalled();
    expect(res.warnings).toEqual([]);
    expect(res.status).toBe("running");
    expect(fs.readdirSync(plansDir)).toEqual([]);
  });

  it("GitHub configured: selects only GitHub and moves it without requiring HU Board or Planning Game", async () => {
    const [github, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github), planningGame };
    const active = await resolveActiveBoards({ projectDir: dir, config: {}, deps });
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "approved", config: {}, logger, deps });
    expect(active.map((b) => b.kind)).toEqual(["github"]);
    expect(github.move).toHaveBeenCalledWith("HU-5834", "running", expect.objectContaining({ state: "approved" }));
    expect(planningGame.move).not.toHaveBeenCalled();
    expect(res.warnings).toEqual([]);
  });

  it("no other board configured: uses the local HU Board and updates the card state on each transition", async () => {
    await seedLocalCard("pending");
    const planningGame = makeManager();
    const deps = { boardConfig: async () => LOCAL_CFG, planningGame };
    const active = await resolveActiveBoards({ projectDir: dir, config: { state_backend: "hu-board" }, deps });
    await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "red_checked", config: {}, logger, deps });
    const afterRed = (await loadPlan(dir, "p-5834")).hus[0];
    await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "settled_by_solomon", config: {}, logger, deps });
    const afterSolomon = (await loadPlan(dir, "p-5834")).hus[0];
    expect(active.map((b) => b.kind)).toEqual(["hu-board"]);
    expect(afterRed).toMatchObject({ status: "running", card_state: "red_checked" });
    expect(afterSolomon).toMatchObject({ status: "running", card_state: "settled_by_solomon" });
    expect(planningGame.move).not.toHaveBeenCalled();
  });

  it("Planning Game chosen with no other board: selects only Planning Game and requires no local HU Board", async () => {
    const planningGame = makeManager();
    const deps = { boardConfig: async () => LOCAL_CFG, planningGame };
    const active = await resolveActiveBoards({ projectDir: dir, config: PG_CONFIG, deps });
    const res = await syncCardBoard({ projectDir: dir, cardId: "KJC-TSK-0099", state: "pr_open", config: PG_CONFIG, logger, deps });
    expect(active.map((b) => b.kind)).toEqual(["planning-game"]);
    expect(planningGame.move).toHaveBeenCalledWith("KJC-TSK-0099", "running", expect.objectContaining({ state: "pr_open" }));
    expect(res.warnings).toEqual([]);
    expect(fs.readdirSync(plansDir)).toEqual([]);
  });

  it("configured shared board plus Planning Game chosen: moves both and requires no local HU Board", async () => {
    const [github, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github), planningGame };
    const active = await resolveActiveBoards({ projectDir: dir, config: PG_CONFIG, deps });
    await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "committed", config: PG_CONFIG, logger, deps });
    expect(active.map((b) => b.kind)).toEqual(["github", "planning-game"]);
    expect(github.move).toHaveBeenCalledWith("HU-5834", "running", expect.objectContaining({ state: "committed" }));
    expect(planningGame.move).toHaveBeenCalledWith("HU-5834", "running", expect.objectContaining({ state: "committed" }));
  });
});

describe("AC2: merged PR moves the card to done with its commits and PR", () => {
  it("moves Linear and Planning Game to done carrying the branch commits and merged PR", async () => {
    const [linear, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => LINEAR_CFG, loadManager: vi.fn(async () => linear), planningGame };
    const headHash = git("rev-parse", "HEAD").trim();
    const res = await syncCardBoard({ projectDir: dir, cardId: "ENG-42", state: "merged", base: "main", pr: MERGED_PR, config: PG_CONFIG, logger, deps });
    const expectedMeta = expect.objectContaining({
      state: "merged",
      pr: expect.objectContaining({ number: 42, url: PR_URL }),
      commits: expect.arrayContaining([expect.objectContaining({ hash: headHash, message: expect.stringContaining("MARKER_COMMIT_HU5834") })]),
    });
    expect(res.status).toBe("done");
    expect(linear.move).toHaveBeenCalledWith("ENG-42", "done", expectedMeta);
    expect(planningGame.move).toHaveBeenCalledWith("ENG-42", "done", expectedMeta);
  });

  it("moves the local HU Board card to done with its commits and PR when it is the only board", async () => {
    await seedLocalCard("running");
    const headHash = git("rev-parse", "HEAD").trim();
    await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "merged", base: "main", pr: MERGED_PR, config: {}, logger, deps: { boardConfig: async () => LOCAL_CFG } });
    const hu = (await loadPlan(dir, "p-5834")).hus[0];
    expect(hu.status).toBe("done");
    expect(hu.card_state).toBe("merged");
    expect(hu.pr).toMatchObject({ number: 42, url: PR_URL });
    expect(hu.commits).toEqual(expect.arrayContaining([expect.objectContaining({ hash: headHash, message: expect.stringContaining("MARKER_COMMIT_HU5834") })]));
  });
});

describe("AC3: external board down warns by name and does not block the transition", () => {
  it("Linear down: resolves without blocking, returns a warning naming Linear and logs it", async () => {
    const down = { move: vi.fn(async () => { throw new BoardOfflineError("MARKER_LINEAR_UNREACHABLE"); }) };
    const deps = { boardConfig: async () => LINEAR_CFG, loadManager: vi.fn(async () => down) };
    const res = await syncCardBoard({ projectDir: dir, cardId: "ENG-42", state: "approved", config: {}, logger, deps });
    expect(res.blocked).toBe(false);
    expect(res.warnings).toEqual([expect.stringMatching(/linear/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/linear/i));
  });

  it("Planning Game down while GitHub is up: GitHub still moves and Planning Game warns by name without blocking", async () => {
    const github = makeManager();
    const pgDown = { move: vi.fn(async () => { throw new BoardOfflineError("MARKER_PG_DOWN"); }) };
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github), planningGame: pgDown };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5834", state: "code_written", config: PG_CONFIG, logger, deps });
    expect(res.blocked).toBe(false);
    expect(github.move).toHaveBeenCalledWith("HU-5834", "running", expect.objectContaining({ state: "code_written" }));
    expect(res.warnings).toEqual([expect.stringMatching(/planning game/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/planning game/i));
  });
});
