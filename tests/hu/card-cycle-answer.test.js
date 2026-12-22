// HU-5923 (ADR 0090): unstaged contract tests count as the tester's answer only when a kj test --retry hop ran after the last kj review hop.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { cycleReview } from "../../src/hu/card-cycle-rulings.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { testAuthorCommand }, { solomonCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/test-author.js"), import("../../src/commands/review-gate.js"),
]);

const [CARD_ID, BRANCH, TEST_A, TEST_B, SRC] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/a.test.js", "tests/b.test.js", "src/feature.js"];
const TEST_A_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_A', () => { expect(false).toBe(true); });\n";
const TEST_B_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_B', () => { expect(false).toBe(true); });\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = () => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } },
});
const writeContract = () => {
  put(TEST_A, TEST_A_V1); put(TEST_B, TEST_B_V1);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST_A, sha256: sha(TEST_A_V1) }, { path: TEST_B, sha256: sha(TEST_B_V1) }], red: "verified", at: "2026-12-20T00:00:00.000Z",
  }));
};
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const firstCmd = (launch) => { const spec = launch.mock.calls[0]?.[0]; return typeof spec === "string" ? spec : spec?.command ?? ""; };
const issue = (id, file, description) => ({ id, severity: "high", category: "correctness", file, line: 1, description });
const rejectReview = (issues) => cycleReview({
  config: cfg(), cardId: CARD_ID, deps: { launch: mkLaunch() },
  run: () => saveVerdict(dir, git("diff", "--cached"), { branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [], issues }),
});
const mockSolomon = (ruling, reasoning) => createAgent.mockImplementation(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling, reasoning }) })) }));
const redRunner = () => vi.fn(({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  const testResults = [TEST_A, TEST_B].map((p) => ({ name: path.join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }));
  fs.writeFileSync(out, JSON.stringify({ testResults }));
  return { exitCode: 1, output: "" };
});
const testerDeps = (createAgentFn, launch = mkLaunch()) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  takeCard: vi.fn(), createAgent: createAgentFn, runTestFiles: redRunner(), launch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-answer-"), mkTmp("kj-answer-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  for (const fn of ["log", "warn", "error"]) vi.spyOn(console, fn).mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_ANSWER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("tester unstaged answer requires a kj test --retry hop after the last kj review hop", () => {
  it("launches kj test --retry, stages nothing and skips nobody when B has an unstaged edit from before the last review and a ruling leaves a finding on A", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'STALE_B_1';\n");
    git("add", SRC, TEST_A, TEST_B);
    appendCardEvent(dir, CARD_ID, { command: `kj test --card ${CARD_ID} --retry --cycle`, outcome: "tests written, red verified", next: "kj review --staged --cycle" });
    put(TEST_B, `${TEST_B_V1}// MARKER_STALE_EDIT_B\n`);
    await rejectReview([issue("T-1", TEST_A, "MARKER_FINDING_A_ONLY"), issue("R-1", SRC, "MARKER_DISMISSED_CODE")]);
    mockSolomon("approve", "MARKER_ONLY_A_LEFT");
    const [lOnlyA, lMixed] = [mkLaunch(), mkLaunch()];
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true, finding: "R-1" }, deps: { launch: lOnlyA } });
    const [stagedB1, unstagedB1] = [git("diff", "--cached", "--", TEST_B), git("diff", "--", TEST_B)];

    put(SRC, "export const MARKER_VAL = 'STALE_B_2';\n");
    git("add", SRC);
    await rejectReview([issue("D-1", SRC, "MARKER_DISPUTED_D1"), issue("T-1", TEST_A, "MARKER_FINDING_A_MIXED"), issue("R-2", SRC, "MARKER_REMAINING_CODE")]);
    mockSolomon("approve", "MARKER_A_AND_CODE_LEFT");
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true, finding: "D-1" }, deps: { launch: lMixed } });
    const [stagedB2, unstagedB2] = [git("diff", "--cached", "--", TEST_B), git("diff", "--", TEST_B)];

    expect(firstCmd(lOnlyA)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(stagedB1).not.toContain("MARKER_STALE_EDIT_B");
    expect(unstagedB1).toContain("MARKER_STALE_EDIT_B");
    expect(firstCmd(lMixed)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(stagedB2).not.toContain("MARKER_STALE_EDIT_B");
    expect(unstagedB2).toContain("MARKER_STALE_EDIT_B");
  });

  it("keeps waiting for the coder or stages the tester's files for review when kj test --retry ran after the last review", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'AFTER_REV';\n");
    git("add", SRC, TEST_A, TEST_B);
    await rejectReview([issue("T-1", TEST_A, "MARKER_FINDING_A"), issue("R-1", SRC, "MARKER_FINDING_SRC")]);
    const testerAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST_A, `${TEST_A_V1}// MARKER_TESTER_ANSWER_A\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    const [lTest, lWait, lStage] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerAgent, lTest) });
    mockSolomon("reject", "MARKER_KEEP_CODE_FINDING");
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lWait } });
    const [stagedWait, unstagedWait] = [git("diff", "--cached", "--", TEST_A), git("diff", "--", TEST_A)];
    mockSolomon("approve", "MARKER_CLEAR_ALL");
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lStage } });
    const [stagedDone, unstagedDone] = [git("diff", "--cached", "--", TEST_A), git("diff", "--", TEST_A).trim()];

    expect(firstCmd(lTest)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(firstCmd(lWait)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(stagedWait).not.toContain("MARKER_TESTER_ANSWER_A");
    expect(unstagedWait).toContain("MARKER_TESTER_ANSWER_A");
    expect(firstCmd(lStage)).toBe("kj review --staged --cycle");
    expect(stagedDone).toContain("MARKER_TESTER_ANSWER_A");
    expect(unstagedDone).toBe("");
  });
});
