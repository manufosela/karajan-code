// HU-5923 (ADR 0090): kj review --cycle and kj solomon --cycle run only on the staged diff from the card's own lane, refusing --lane and --range before any AI call or card event.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { assertCycleOnStaged } from "../../src/hu/card-cycle-rulings.js";
import { checkVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const [reviewMock, solomonReviewMock] = [vi.fn(), vi.fn()];
let dir, laneDir, plansDir, cwd0, exit0, plans0, currentLogger, printed;

const makeConfig = () => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } },
});

vi.mock("../../src/cli/_shared.js", () => ({ withConfig: (_v, _name, _flags, fn) => fn({ config: makeConfig(), logger: currentLogger, fileConfig: {} }) }));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn(() => ({ reviewTask: (...a) => solomonReviewMock(...a) })) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR_HU5923", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));
vi.mock("../../src/hu/card-cycle.js", async (orig) => {
  const mod = await orig();
  return {
    ...mod,
    cycleHop: (args) => mod.cycleHop({
      ...args,
      launch: args.launch ?? (async ({ command }) => {
        if (command.startsWith("kj commit ")) {
          const { appendCardEvent } = await import("../../src/hu/card-events.js");
          appendCardEvent(args.projectDir, args.cardId, { command, outcome: "committed abc1234", stop: "done", reason: "committed abc1234" });
        }
        return { ok: true };
      }),
    }),
  };
});

const { registerPipeline } = await import("../../src/cli/register-pipeline.js");

const [CARD_ID, LANE_CARD_ID, BRANCH, LANE_BRANCH] = ["HU-5923", "HU-59230", "feat/HU-5923-card-cycle", "feat/HU-59230-lane"];
const [SRC, LANE_SRC] = ["src/feature.js", "src/lane.js"];
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (root, rel, body) => { fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
const gitIn = (root, ...args) => execFileSync("git", ["-C", root, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

const runKj = async (...args) => {
  process.chdir(dir); process.exitCode = 0;
  const errors = [];
  printed.length = 0;
  currentLogger = { ...createNoopLoggerWithContext(), error: (m) => errors.push(String(m)) };
  const program = new Command().exitOverride();
  registerPipeline(program, { pkgVersion: "0.0.0-test" });
  try {
    await program.parseAsync(["node", "kj", ...args]);
    const ok = !process.exitCode && errors.length === 0;
    return { ok, exitCode: process.exitCode || 0, error: errors.join("\n") || (ok ? "" : printed.join("\n")) };
  } catch (err) {
    return { ok: false, exitCode: 1, error: err.message };
  } finally {
    process.chdir(dir);
  }
};
const runCli = (...args) => runKj("review", ...args);

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-revflags-"), mkTmp("kj-revflags-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  printed = [];
  vi.spyOn(console, "log").mockImplementation((m) => printed.push(String(m)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((m) => printed.push(String(m)));
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  gitIn(dir, "init", "-q", "-b", "main");
  put(dir, ".gitignore", ".karajan/\n.kj/\n");
  put(dir, "package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(dir, SRC, "export const MARKER_VAL = 'BASE';\n");
  gitIn(dir, "add", "-A"); gitIn(dir, "commit", "-qm", "base");
  laneDir = path.join(dir, ".kj", "worktrees", "lane-a");
  gitIn(dir, "worktree", "add", "-q", "-b", LANE_BRANCH, laneDir);
  gitIn(dir, "checkout", "-qb", BRANCH);
  put(dir, SRC, "export const MARKER_VAL = 'COMMITTED';\n"); gitIn(dir, "add", SRC); gitIn(dir, "commit", "-qm", "committed");
  put(dir, SRC, "export const MARKER_VAL = 'MAIN_STAGED';\n"); gitIn(dir, "add", SRC);
  put(laneDir, LANE_SRC, "export const MARKER_LANE_ONLY = 'LANE_STAGED';\n"); gitIn(laneDir, "add", LANE_SRC);
  process.chdir(dir);
  await savePlan(dir, {
    planId: "p-5923", version: 2,
    hus: [
      { id: "hu_5923", short_id: CARD_ID, title: "MARKER_MAIN_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] },
      { id: "hu_59230", short_id: LANE_CARD_ID, title: "MARKER_LANE_CARD", status: "running", acceptance_criteria: ["Given MARKER_LANE_AC"] },
    ],
  });
  seedRagLedger(dir, [SRC]); seedRagLedger(laneDir, [LANE_SRC]);
  reviewMock.mockImplementation(async ({ diff, projectDir, sonar, rag, ui }) =>
    saveVerdict(projectDir, diff, { branch: projectDir === laneDir ? LANE_BRANCH : BRANCH, verdict: "approved", reviewer: "codex", model: "gpt-5.3-codex", issues: [], unanchored: [], sonar, rag, ui }),
  );
  solomonReviewMock.mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_SOLOMON_RANGE_OK" }) });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("kj review --cycle rejects --lane and --range while keeping --cycle and --lane working on their own", () => {
  it("refuses --staged --cycle --lane <x> and --cycle --range before any review and with no event written", async () => {
    const withLane = await runCli("--staged", "--cycle", "--lane", "lane-a");
    const stagedRange = await runCli("--staged", "--cycle", "--range", "main..HEAD");
    const rangeOnly = await runCli("--cycle", "--range", "main..HEAD");

    expect(withLane.ok).toBe(false);
    expect(withLane.exitCode).not.toBe(0);
    expect(withLane.error).toMatch(/cycle/i);
    expect(withLane.error).toMatch(/lane/i);
    expect(stagedRange.ok).toBe(false);
    expect(stagedRange.exitCode).not.toBe(0);
    expect(stagedRange.error).toMatch(/cycle/i);
    expect(stagedRange.error).toMatch(/lane|range|staged/i);
    expect(rangeOnly.ok).toBe(false);
    expect(rangeOnly.exitCode).not.toBe(0);
    expect(rangeOnly.error).toMatch(/cycle/i);
    expect(rangeOnly.error).toMatch(/lane|range|staged/i);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(readCardEvents(dir, CARD_ID)).toEqual([]);
    expect(readCardEvents(laneDir, LANE_CARD_ID)).toEqual([]);
    expect(readCardEvents(laneDir, CARD_ID)).toEqual([]);
  });

  it("keeps kj review --staged --cycle working without --lane or --range, and --lane working without --cycle", async () => {
    const cycleRes = await runCli("--staged", "--cycle");
    const cycleEvents = readCardEvents(dir, CARD_ID);
    const laneRes = await runCli("--staged", "--lane", "lane-a");
    const laneCall = reviewMock.mock.calls.at(-1)?.[0];

    expect(cycleRes.ok).toBe(true);
    expect(cycleRes.exitCode).toBe(0);
    expect(cycleEvents.some((e) => !e.start && e.command === "kj review --staged --cycle" && e.outcome === "approved" && e.next === `kj commit --card ${CARD_ID} --cycle`)).toBe(true);
    expect(laneRes.ok).toBe(true);
    expect(laneRes.exitCode).toBe(0);
    expect(reviewMock).toHaveBeenCalledTimes(2);
    expect(laneCall?.projectDir).toBe(laneDir);
    expect(laneCall?.diff).toContain("MARKER_LANE_ONLY");
    expect(readCardEvents(laneDir, LANE_CARD_ID)).toEqual([]);
  });
});

describe("kj solomon --cycle rejects --range while keeping --range working without --cycle", () => {
  it("refuses --cycle --range <r> with an error saying the cycle rules on the staged diff, before Solomon is called and with no event written", async () => {
    const rangeDiff = gitIn(dir, "diff", "main..HEAD");
    await saveVerdict(dir, rangeDiff, {
      branch: BRANCH, verdict: "rejected", reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_RANGE_FINDING" }],
      unanchored: [],
    });

    const cycleRange = await runKj("solomon", "--cycle", "--range", "main..HEAD");

    expect(cycleRange.ok).toBe(false);
    expect(cycleRange.exitCode).not.toBe(0);
    expect(cycleRange.error).toMatch(/cycle/i);
    expect(cycleRange.error).toMatch(/staged/i);
    expect(solomonReviewMock).not.toHaveBeenCalled();
    expect(readCardEvents(dir, CARD_ID)).toEqual([]);
    expect((await checkVerdict(dir, rangeDiff)).ok).toBe(false);
  });

  it("keeps kj solomon --range working without --cycle", async () => {
    const rangeDiff = gitIn(dir, "diff", "main..HEAD");
    await saveVerdict(dir, rangeDiff, {
      branch: BRANCH, verdict: "rejected", reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_RANGE_FINDING" }],
      unanchored: [],
    });

    const rangeOnly = await runKj("solomon", "--range", "main..HEAD", "--position", "MARKER_RANGE_POSITION");
    const prompt = solomonReviewMock.mock.calls[0]?.[0]?.prompt ?? "";

    expect(rangeOnly.ok).toBe(true);
    expect(rangeOnly.exitCode).toBe(0);
    expect(solomonReviewMock).toHaveBeenCalledTimes(1);
    expect(prompt).toContain("COMMITTED");
    expect(prompt).toContain("MARKER_RANGE_POSITION");
    expect(prompt).not.toContain("MAIN_STAGED");
    expect((await checkVerdict(dir, rangeDiff)).ok).toBe(true);
    expect(readCardEvents(dir, CARD_ID)).toEqual([]);
  });
});

describe("kj review --cycle requires --staged and refuses --check while --staged --check works without --cycle", () => {
  it("refuses --cycle without --staged (naming --staged) and --staged --check --cycle (naming --check) before any review or event", async () => {
    const noStaged = await runCli("--cycle");
    const withCheck = await runCli("--staged", "--check", "--cycle");

    expect(noStaged.ok).toBe(false);
    expect(noStaged.exitCode).not.toBe(0);
    expect(noStaged.error).toContain("--staged");
    expect(withCheck.ok).toBe(false);
    expect(withCheck.exitCode).not.toBe(0);
    expect(withCheck.error).toContain("--check");
    expect(() => assertCycleOnStaged("kj review", { cycle: true, staged: true, thirdParty: true })).toThrow("--third-party");
    expect(() => assertCycleOnStaged("kj review", { staged: true, check: true })).not.toThrow();
    expect(reviewMock).not.toHaveBeenCalled();
    expect(readCardEvents(dir, CARD_ID)).toEqual([]);
  });

  it("keeps kj review --staged --check working without --cycle", async () => {
    const missing = await runCli("--staged", "--check");
    const reviewed = await runCli("--staged");
    const checked = await runCli("--staged", "--check");

    expect(missing.ok).toBe(false);
    expect(missing.exitCode).toBe(1);
    expect(reviewed.ok).toBe(true);
    expect(checked.ok).toBe(true);
    expect(checked.exitCode).toBe(0);
    expect(printed.join("\n")).toContain("verdict ok");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(readCardEvents(dir, CARD_ID)).toEqual([]);
  });
});
