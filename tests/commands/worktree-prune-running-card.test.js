import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { worktreeCommand } from "../../src/commands/worktree.js";
import { branchesAtBase } from "../../src/hu/lane-prune.js";
import { savePlan } from "../../src/plan/plan-store.js";

let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args]).toString();
const exists = (branch) => git("branch", "--list", branch).trim().length > 0;
const card = (id, status, refs = []) => ({ id, status, refs });
const prune = (listCards, flags = {}) => worktreeCommand({ config: { projectDir: dir }, action: "prune", flags, deps: { processes: { cwds: new Set(), unseen: 0 }, listCards } });
const mergeBranch = (branch) => {
  git("checkout", "-qb", branch);
  git("commit", "-q", "--allow-empty", "-m", "branch work");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", branch, "-m", "merge work");
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-prune-card-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "base");
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("kj worktree prune protects running cards (HU-6032)", () => {
  it("keeps a local plan card's short-id branch using the default board reader", async () => {
    const previousPlansDir = process.env.KJ_PLANS_DIR;
    const plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-prune-plans-"));
    process.env.KJ_PLANS_DIR = plansDir;
    try {
      await savePlan(dir, { planId: "plan-cards", version: 2, hus: [{ id: "MARKER_GENERATED", short_id: "HU-0001", status: "running" }] });
      git("branch", "feat/HU-0001");
      const result = await worktreeCommand({ config: { projectDir: dir }, action: "prune", flags: {}, deps: { processes: { cwds: new Set(), unseen: 0 } } });
      expect(exists("feat/HU-0001")).toBe(true);
      const reason = result.branchesKept.find((item) => item.branch === "feat/HU-0001")?.reason;
      expect(reason).toContain("HU-0001");
      expect(reason).not.toContain("MARKER_GENERATED");
    } finally {
      if (previousPlansDir === undefined) delete process.env.KJ_PLANS_DIR;
      else process.env.KJ_PLANS_DIR = previousPlansDir;
      fs.rmSync(plansDir, { recursive: true, force: true });
    }
  });

  it("classifies first-parent branch tips and excludes a merged feature tip", async () => {
    git("branch", "feat/MARKER-earlier");
    git("commit", "-q", "--allow-empty", "-m", "base advances");
    mergeBranch("feat/MARKER-merged");
    const runGit = async (args) => ({ stdout: git(...args) });
    expect(await branchesAtBase({ git: runGit, base: "main", branches: ["feat/MARKER-earlier", "feat/MARKER-merged", "feat/MARKER-earlier", "feat/MARKER-missing"] })).toEqual(["feat/MARKER-earlier"]);
    expect(await branchesAtBase({ git: runGit, base: "main", branches: [] })).toEqual([]);
  });

  it("keeps a branch at an earlier first-parent base commit for its running card and says why", async () => {
    git("branch", "feat/HU-6032");
    git("commit", "-q", "--allow-empty", "-m", "base advances");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await prune(async () => [card("HU-6032", "running")]);
    expect(exists("feat/HU-6032")).toBe(true);
    expect(result.branchesKept).toEqual(expect.arrayContaining([expect.objectContaining({ branch: "feat/HU-6032", reason: expect.stringContaining("HU-6032") })]));
    expect(log.mock.calls.flat().join("\n")).toMatch(/feat\/HU-6032.*HU-6032/);
  });

  it("matches a running card through a whole reference", async () => {
    git("branch", "kj-hu-MARKER-42");
    const result = await prune(async () => [card("HU-6032", "running", ["MARKER-42"])]);
    expect(exists("kj-hu-MARKER-42")).toBe(true);
    expect(result.branchesKept).toEqual(expect.arrayContaining([expect.objectContaining({ branch: "kj-hu-MARKER-42", reason: expect.stringContaining("HU-6032") })]));
  });

  it("does not match HU-2 inside HU-27", async () => {
    git("branch", "feat/HU-27");
    await prune(async () => [card("HU-2", "running")]);
    expect(exists("feat/HU-27")).toBe(false);
  });

  it("deletes a merge-commit branch whose card is done", async () => {
    mergeBranch("feat/HU-6032");
    await prune(async () => [card("HU-6032", "done")]);
    expect(exists("feat/HU-6032")).toBe(false);
  });

  it("deletes branches without own commits when their card is done or absent", async () => {
    git("branch", "feat/HU-6032");
    git("branch", "feat/MARKER-untracked");
    await prune(async () => [card("HU-6032", "done")]);
    expect(exists("feat/HU-6032")).toBe(false);
    expect(exists("feat/MARKER-untracked")).toBe(false);
  });

  it("keeps a branch without own commits if the board fails but deletes a merge-commit branch", async () => {
    git("branch", "feat/HU-6032");
    mergeBranch("feat/MARKER-merged");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await prune(async () => { throw new Error("MARKER_board_unavailable"); });
    expect(exists("feat/HU-6032")).toBe(true);
    expect(exists("feat/MARKER-merged")).toBe(false);
    expect(result.branchesKept).toEqual(expect.arrayContaining([expect.objectContaining({ branch: "feat/HU-6032", reason: expect.stringMatching(/board/i) })]));
    expect([...log.mock.calls, ...warn.mock.calls].flat().join("\n")).toMatch(/board/i);
  });

  it("keeps an idle lane and its branch for a running card", async () => {
    const lane = await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["HU-6032"], flags: {}, deps: { listCards: async () => [card("HU-6032", "running")] } });
    const result = await prune(async () => [card("HU-6032", "running")]);
    expect(fs.existsSync(lane.path)).toBe(true);
    expect(exists(lane.branch)).toBe(true);
    expect(result.kept.find((item) => item.slug === "HU-6032")?.reasons.join(" ")).toContain("HU-6032");
  });

  it("excludes protected branches and lanes from dry-run removal counts", async () => {
    git("branch", "kj-hu-HU-6032");
    const lane = await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["HU-6033"], flags: {}, deps: { listCards: async () => [card("HU-6033", "running")] } });
    const result = await prune(async () => [card("HU-6032", "running"), card("HU-6033", "running")], { dryRun: true });
    expect(result.wouldRemoveBranches).not.toContain("kj-hu-HU-6032");
    expect(result.wouldRemoveMerged).not.toContain("kj-hu-HU-6032");
    expect(result.wouldRemove.map((item) => item.slug)).not.toContain("HU-6033");
    expect(fs.existsSync(lane.path)).toBe(true);
    expect(exists("kj-hu-HU-6032")).toBe(true);
  });

  it("does not read the board when no branch lacks its own commits", async () => {
    mergeBranch("feat/MARKER-merged");
    const listCards = vi.fn(async () => []);
    await prune(listCards);
    expect(listCards).not.toHaveBeenCalled();
    expect(exists("feat/MARKER-merged")).toBe(false);
  });
});
