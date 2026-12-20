// HU-5903: regression tests for HU-5834 board sync — missing base branch, failed gh read,
// transition with no injected board manager, and merged PR whose body only mentions a card.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { nextCommand } from "../../src/commands/next.js";
import {
  resolveActiveBoards,
  syncCardBoard,
  syncMerged,
  syncStep,
} from "../../src/hu/board-sync.js";
import { loadPlan, savePlan } from "../../src/plan/plan-store.js";

const PR_URL = "https://github.com/acme/app/pull/5903";
const MERGED_PR = { state: "merged", number: 5903, url: PR_URL, mergedAt: "2026-12-20T03:00:00Z" };
const GITHUB_CFG = { backend: "github", repo: "acme/app" };
const LOCAL_CFG = { backend: "local" };
const PG_CONFIG = { state_backend: "planning-game", planning_game: { enabled: true, project: "KJC" } };

let dir, plansDir, binDir, ghLog, headHash, logger, env0;

const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const put = (rel, body) => {
  fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const git = (...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
    env: isolatedGitEnv(),
    encoding: "utf8",
  });
const makeManager = () => ({ move: vi.fn(async (id, status) => ({ short_id: id, status })) });
const seedCard = (shortId = "HU-5903", status = "running", planId = "p-5903") =>
  savePlan(dir, {
    planId,
    version: 2,
    hus: [{ id: `hu_${shortId.toLowerCase().replaceAll("-", "_")}`, short_id: shortId, title: `MARKER_CARD_${shortId}`, status }],
  });
const installFakeGh = () => {
  const ghBin = path.join(binDir, "gh");
  const script = ["#!/bin/sh", `printf '%s\\n' "$*" >> '${ghLog}'`, "printf '[]\\n'", "exit 0"].join("\n");
  fs.writeFileSync(ghBin, `${script}\n`, { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${env0.PATH ?? ""}`;
};
const mergedPrView = ({ number = 5903, title = "feat: MARKER_PR (HU-5903)", body = "", commits = null } = {}) =>
  JSON.stringify({
    state: "MERGED",
    number,
    url: PR_URL,
    mergedAt: "2026-12-20T03:00:00Z",
    title,
    body,
    commits: commits ?? [{
      oid: headHash,
      messageHeadline: "feat: MARKER_COMMIT_HU5903",
      messageBody: "",
      authoredDate: "2026-12-20T02:30:00Z",
      authors: [{ name: "tester" }],
    }],
  });

beforeEach(() => {
  env0 = {
    KJ_PLANS_DIR: process.env.KJ_PLANS_DIR,
    PATH: process.env.PATH,
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  };
  dir = mkTmp("kj-hu5903-repo-");
  plansDir = mkTmp("kj-hu5903-plans-");
  binDir = mkTmp("kj-hu5903-bin-");
  ghLog = path.join(binDir, "gh-calls.log");
  process.env.KJ_PLANS_DIR = plansDir;
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  logger = createNoopLoggerWithContext();

  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("README.md", "MARKER_BASE_HU5903\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "feat/HU-5903-board-sync-regressions");
  put("src.js", "export const MARKER_CODE_HU5903 = 1;\n");
  git("add", "src.js");
  git("commit", "-qm", "feat: MARKER_COMMIT_HU5903");
  headHash = git("rev-parse", "HEAD").trim();
});

afterEach(() => {
  for (const [k, v] of Object.entries(env0)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  for (const tmp of [dir, plansDir, binDir]) fs.rmSync(tmp, { recursive: true, force: true });
});

describe("AC1a: missing base branch warns naming the board and blocks no step (HU-5903)", () => {
  it("syncStep with a missing base warns naming the HU Board, leaves the card unchanged and blocks no step", async () => {
    await seedCard("HU-5903", "pending");
    const res = await syncStep({ config: { projectDir: dir }, projectDir: dir, logger, cardId: "HU-5903", base: "MARKER_MISSING_BASE" });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(res.blocked).toBe(false);
    expect(res.status).toBeNull();
    expect(res.warnings).toEqual([expect.stringMatching(/the HU Board.*MARKER_MISSING_BASE/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/the HU Board.*MARKER_MISSING_BASE/i));
    expect(hu.status).toBe("pending");
    expect(hu.card_state).toBeUndefined();
  });

  it("syncStep with a missing base and GitHub configured warns naming GitHub and blocks no step", async () => {
    put(".karajan/board.yml", "backend: github\nrepo: acme/app\n");
    const res = await syncStep({ config: { projectDir: dir }, projectDir: dir, logger, cardId: "HU-5903", base: "MARKER_MISSING_BASE" });

    expect(res.blocked).toBe(false);
    expect(res.status).toBeNull();
    expect(res.warnings).toEqual([expect.stringMatching(/github.*MARKER_MISSING_BASE/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/github.*MARKER_MISSING_BASE/i));
  });

  it("syncCardBoard on merged with a missing base moves the HU Board card to done, warns naming the board and blocks no step", async () => {
    await seedCard("HU-5903", "running");
    const res = await syncCardBoard({
      projectDir: dir,
      cardId: "HU-5903",
      state: "merged",
      base: "MARKER_MISSING_BASE",
      pr: MERGED_PR,
      config: {},
      logger,
      deps: { boardConfig: async () => LOCAL_CFG },
    });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(res.blocked).toBe(false);
    expect(res.status).toBe("done");
    expect(res.warnings).toEqual([expect.stringMatching(/the HU Board.*MARKER_MISSING_BASE/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/the HU Board.*MARKER_MISSING_BASE/i));
    expect(hu).toMatchObject({ status: "done", card_state: "merged", pr: expect.objectContaining({ number: 5903, url: PR_URL }) });
    expect(hu.commits).toBeUndefined();
  });
});

describe("AC1b: failed gh read warns naming the board and blocks no step (HU-5903)", () => {
  it("syncMerged with a failing gh pr view moves the HU Board card to done, warns naming the board and blocks no step", async () => {
    await seedCard("HU-5903", "running");
    const ghError = Object.assign(new Error("gh exited 1"), { stderr: "HTTP 502 MARKER_GH_DOWN\n" });
    const runGh = vi.fn(async () => { throw ghError; });
    const warnings = await syncMerged({ projectDir: dir, cardId: "HU-5903", base: "main", pr: { state: "merged", number: 5903 }, config: {}, runGh });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(warnings).toEqual([expect.stringMatching(/the HU Board.*MARKER_GH_DOWN/i)]);
    expect(hu).toMatchObject({ status: "done", card_state: "merged", pr: expect.objectContaining({ number: 5903 }) });
  });

  it("kj next when gh pr view fails on the merged PR detail read warns naming the board and still completes", async () => {
    await seedCard("HU-5903", "running");
    const ghError = Object.assign(new Error("gh failed"), { stderr: "MARKER_GH_DETAIL_FAIL\n" });
    const runGh = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ state: "MERGED", number: 5903 }))
      .mockRejectedValueOnce(ghError);
    const lines = [];
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5903", base: "main" }, log: (l) => lines.push(l), runGh });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(next.state).toBe("merged");
    expect(next.warning).toMatch(/the HU Board/i);
    expect(next.warning).toMatch(/MARKER_GH_DETAIL_FAIL/);
    expect(lines.join("\n")).toMatch(/the HU Board.*MARKER_GH_DETAIL_FAIL/i);
    expect(hu).toMatchObject({ status: "done", card_state: "merged" });
  });

  it("syncMerged when gh pr view returns no url warns naming the board and blocks no step", async () => {
    await seedCard("HU-5903", "running");
    const runGh = vi.fn(async () => JSON.stringify({ state: "MERGED", number: 5903 }));
    const warnings = await syncMerged({ projectDir: dir, cardId: "HU-5903", base: "main", pr: { state: "merged", number: 5903 }, config: {}, runGh });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(warnings).toEqual([expect.stringMatching(/the HU Board.*no url/i)]);
    expect(hu).toMatchObject({ status: "done", card_state: "merged" });
  });
});

describe("AC1c: transition with no injected board manager warns naming the board and blocks no step (HU-5903)", () => {
  it("Planning Game chosen with no injected manager warns naming Planning Game, blocks no step and writes no local HU Board", async () => {
    const deps = { boardConfig: async () => LOCAL_CFG };
    const active = await resolveActiveBoards({ projectDir: dir, config: PG_CONFIG, deps });
    const res = await syncCardBoard({ projectDir: dir, cardId: "KJC-TSK-5903", state: "code_written", config: PG_CONFIG, logger, deps });

    expect(active).toEqual([{ kind: "planning-game", byHand: true }]);
    expect(res.blocked).toBe(false);
    expect(res.status).toBe("running");
    expect(res.warnings).toEqual([expect.stringMatching(/planning game.*no manager|by hand/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/planning game/i));
    expect(fs.readdirSync(plansDir)).toEqual([]);
  });

  it("syncStep with Planning Game chosen and no injected manager warns naming Planning Game and blocks no step", async () => {
    const res = await syncStep({ config: { projectDir: dir, ...PG_CONFIG }, projectDir: dir, logger, cardId: "KJC-TSK-5903", base: "main" });

    expect(res.blocked).toBe(false);
    expect(res.status).toBe("running");
    expect(res.warnings).toEqual([expect.stringMatching(/planning game.*no manager|by hand/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/planning game/i));
  });

  it("GitHub configured plus Planning Game with no injected manager still moves GitHub and warns naming Planning Game", async () => {
    const github = makeManager();
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github) };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5903", state: "approved", config: PG_CONFIG, logger, deps });

    expect(res.blocked).toBe(false);
    expect(github.move).toHaveBeenCalledWith("HU-5903", "running", expect.objectContaining({ state: "approved" }));
    expect(res.warnings).toEqual([expect.stringMatching(/planning game.*no manager|by hand/i)]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/planning game/i));
  });
});

describe("AC2: merged PR whose body only mentions a card writes no board on kj next (HU-5903)", () => {
  it("kj next --card <id> on a merged PR whose body only mentions the card writes no local HU Board plan", async () => {
    git("checkout", "-qb", "feat/HU-5834-other-work");
    await seedCard("HU-5903", "running");
    const runGh = vi.fn(async () => mergedPrView({
      title: "feat: MARKER_UNRELATED_PR (HU-5834)",
      body: "Follow-up tracked in HU-5903 and #5903; see HU-5903 for context.",
    }));
    const lines = [];
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5903", base: "main" }, log: (l) => lines.push(l), runGh });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(next.state).toBe("merged");
    expect(hu.status).toBe("running");
    expect(hu.card_state).toBeUndefined();
    expect(hu.pr).toBeUndefined();
    expect(hu.commits).toBeUndefined();
    expect(next.warning).toMatch(/the HU Board/i);
    expect(next.warning).toMatch(/could not tie/i);
    expect(lines.join("\n")).toMatch(/the HU Board/i);
  });

  it("kj next --card <id> on a merged PR whose body only mentions the card writes neither GitHub nor any local board", async () => {
    git("checkout", "-qb", "feat/HU-5834-other-work");
    put(".karajan/board.yml", "backend: github\nrepo: acme/app\n");
    installFakeGh();
    const runGh = vi.fn(async () => mergedPrView({
      title: "feat: MARKER_UNRELATED_PR (HU-5834)",
      body: "Related to HU-5903 and #5903 (not closing it here).",
    }));
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5903", base: "main" }, log: () => {}, runGh });
    const ghCalls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8") : "";

    expect(next.state).toBe("merged");
    expect(next.warning).toMatch(/github/i);
    expect(next.warning).toMatch(/could not tie/i);
    expect(ghCalls).toBe("");
    expect(fs.readdirSync(plansDir)).toEqual([]);
  });

  it("contrast: when the merged PR body explicitly closes the card, kj next does move it to done", async () => {
    git("checkout", "-qb", "feat/HU-5834-other-work");
    await seedCard("HU-5903", "running");
    const runGh = vi.fn(async () => mergedPrView({
      title: "feat: MARKER_CLOSING_PR (HU-5834)",
      body: "Closes HU-5903",
    }));
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5903", base: "main" }, log: () => {}, runGh });
    const hu = (await loadPlan(dir, "p-5903")).hus[0];

    expect(next.state).toBe("merged");
    expect(next.warning).toBeNull();
    expect(hu).toMatchObject({ status: "done", card_state: "merged", pr: expect.objectContaining({ number: 5903, url: PR_URL }) });
  });
});
