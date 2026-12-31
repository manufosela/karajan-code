// HU-5537: binding gate refusals at the 3-rejection gate record a rejecting arbitration and restart
// the loop so kj code --retry gets the gate's finding; Solomon reads local HUs matched by external ref.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const [reviewMock, diffTestsMock] = [vi.fn(), vi.fn()];
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { buildCoderPrompt }, { codeCommand }, { reviewGateCommand, solomonCommand }, { savePlan }, { solomonDue }, { checkVerdict, diffHash, loadVerdict, saveVerdict }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/coder.js"), import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"),
  import("../../src/plan/plan-store.js"), import("../../src/review/correction-rounds.js"), import("../../src/review/verdict-store.js"),
]);

const [BRANCH, SRC, TEST] = ["feat/HU-5537-demo", "a.js", "a.test.js"];
const issue = (id, description) => ({ id, severity: "high", category: "correctness", file: SRC, line: 1, description, suggested_fix: "fix a" });

let dir, plansDir, cwd0, exit0, plans0, solomonReview, coderRun;

const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (extra = {}) => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } }, development: { methodology: "tdd" }, ...extra });
const stage = (body, file = SRC) => { fs.writeFileSync(path.join(dir, file), body); git("add", file); return git("diff", "--cached"); };
const stageTag = (tag) => stage(`export const a = "${tag}";\n`);
const rejectDiff = (diff, { branch = BRANCH, id = "R-1", description = "MARKER_CODEX_HU5537" } = {}) => saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", branch, issues: [issue(id, description)], unanchored: [] });
const seedThree = async (makeThird) => {
  await rejectDiff(stageTag("MARKER_R1_HU5537"), { id: "R-1", description: "MARKER_LOOP_R1_HU5537" });
  await rejectDiff(stageTag("MARKER_R2_HU5537"), { id: "R-2", description: "MARKER_LOOP_R2_HU5537" });
  const d3 = makeThird();
  await rejectDiff(d3, { id: "R-3", description: "MARKER_LOOP_R3_HU5537" });
  return d3;
};
const runRetry = (extra = {}) => codeCommand({ task: "fix finding", config: cfg(extra), logger: createNoopLoggerWithContext(), flags: { retry: true } });
const reviewStaged = (extra = {}) => reviewGateCommand({ config: cfg(extra), flags: { staged: true } });

beforeEach(async () => {
  vi.clearAllMocks(); cwd0 = process.cwd(); exit0 = process.exitCode; plans0 = process.env.KJ_PLANS_DIR;
  dir = mkTmp("kj-hu5537-"); plansDir = mkTmp("kj-hu5537-plans-"); process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, SRC), "export const a = 0;\n"); git("add", SRC); git("commit", "-qm", "base");
  await savePlan(dir, { planId: "p-main", version: 2, hus: [{ id: "hu_m_001", short_id: "HU-5537", title: "Solomon gate refusal", status: "running" }] });
  seedRagLedger(dir, [SRC, TEST]); process.chdir(dir);
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  solomonReview = vi.fn().mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_REASON_HU5537" }) });
  coderRun = vi.fn(async () => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/coder-output.js"), `export const out = ${coderRun.mock.calls.length};\n`); return { ok: true, output: "done", exitCode: 0 }; });
  createAgent.mockImplementation((provider) => (provider === "gemini" ? { reviewTask: solomonReview } : { runTask: coderRun }));
  diffTestsMock.mockResolvedValue({ rejection: null, note: null });
  reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789", branch: BRANCH, issues: [] });
  process.exitCode = 0;
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("Solomon binding gate refusals at the 3-rejection gate (HU-5537)", () => {
  const cases = [
    {
      name: "line limit (pr-size)", extraConfig: {},
      makeThird: () => stage(`${Array.from({ length: 215 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`),
      expectedFinding: /over the 200-line limit/i,
      fixStaged: () => stageTag("MARKER_SMALL_FIX_HU5537"),
    },
    {
      name: "tests with code (tests-with-code)", extraConfig: { method_gates: { tests_with_code: "block" } },
      makeThird: () => stageTag("MARKER_NO_TESTS_HU5537"),
      expectedFinding: /source changes without any test change/i,
      fixStaged: () => { stageTag("MARKER_WITH_TESTS_HU5537"); stage("export const t = 1;\n", TEST); },
    },
    {
      name: "the diff's own tests (diff-tests)", extraConfig: {},
      makeThird: () => { stageTag("MARKER_RED_CODE_HU5537"); return stage("export const t = 1;\n", TEST); },
      armGate: () => { diffTestsMock.mockResolvedValueOnce({ rejection: { verdict: "rejected", reviewer: "diff-tests", issues: [{ severity: "high", description: "MARKER_DIFF_TESTS_HU5537" }] }, note: null }); },
      expectedFinding: /MARKER_DIFF_TESTS_HU5537/,
      fixStaged: () => stageTag("MARKER_GREEN_CODE_HU5537"),
    },
  ];

  it("includes every diff-tests finding's first line in the refusal reason", async () => {
    await seedThree(() => { stageTag("MARKER_RED_CODE"); return stage("export const t = 1;\n", TEST); });
    diffTestsMock.mockResolvedValueOnce({ rejection: { verdict: "rejected", reviewer: "diff-tests", issues: [
      { severity: "high", description: "MARKER_FIRST a/tests/a.test.js\nMARKER_DETAIL_A" },
      { severity: "high", description: "MARKER_SECOND b/tests/b.test.js\nMARKER_DETAIL_B" },
    ] }, note: null });
    const refusal = await solomonCommand({ config: cfg(), flags: { position: "MARKER_POSITION" } });
    expect(refusal.ruling).toBe("reject");
    expect(refusal.reasoning).toContain("MARKER_FIRST a/tests/a.test.js");
    expect(refusal.reasoning).toContain("MARKER_SECOND b/tests/b.test.js");
    expect(solomonReview).not.toHaveBeenCalled();
  });

  it.each(cases)("records refusal for $name on the disputed review, restarts the loop, and hands the gate's finding to kj code --retry", async ({ extraConfig, makeThird, armGate, expectedFinding, fixStaged }) => {
    const d3 = await seedThree(makeThird);
    expect(await solomonDue(dir)).toContain("3 rejections");

    armGate?.();
    const refusal = await solomonCommand({ config: cfg(extraConfig), flags: { position: "MARKER_POS_HU5537" } });
    expect(refusal).toMatchObject({ ruling: "reject", solomon: null });
    expect(process.exitCode).toBe(1);
    expect(solomonReview).not.toHaveBeenCalled();

    const saved = await loadVerdict(dir, diffHash(d3));
    expect(saved.verdict).toBe("rejected");
    expect(saved.arbitration).toMatchObject({ ruling: "reject", solomon: null });
    expect((await checkVerdict(dir, d3)).ok).toBe(false);
    expect(await solomonDue(dir)).toBeNull();

    const retry = await runRetry(extraConfig);
    expect(retry.ok).toBe(true);
    expect(coderRun).toHaveBeenCalledTimes(1);
    expect(buildCoderPrompt.mock.calls.at(-1)?.[0].task).toMatch(expectedFinding);

    fixStaged();
    const nextReview = await reviewStaged(extraConfig);
    expect(nextReview.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });
});

describe("Solomon reads the local HU matched through an external reference (HU-5537)", () => {
  it.each(["hu-board", "external"])("includes the linked local HU's acceptance criteria and tests for %s backend", async (backend) => {
    const extBranch = "feat/LIN-77-fix";
    git("checkout", "-qb", extBranch);
    await savePlan(dir, {
      planId: "p-linked", version: 2,
      hus: [{ id: "hu_l_001", short_id: "HU-0007", title: "Linked local card", status: "running", external_ref: "LIN-77", acceptance_criteria: ["MARKER_AC1_HU0007_HU5537", "MARKER_AC2_HU0007_HU5537"], acceptance_tests: ["MARKER_TEST1_HU0007_HU5537", { type: "gherkin", content: "MARKER_TEST2_HU0007_HU5537" }] }],
    });
    await rejectDiff(stageTag("MARKER_EXT_REF_HU5537"), { branch: extBranch });

    const extra = backend === "external" ? { state_backend: "external", board: { name: "Linear" } } : { state_backend: "hu-board" };
    const res = await solomonCommand({ config: cfg(extra), flags: { position: "MARKER_POS_HU5537" } });
    expect(res.ruling).toBe("approve");
    expect(solomonReview).toHaveBeenCalledTimes(1);

    const prompt = solomonReview.mock.calls[0][0].prompt;
    expect(prompt).toContain("MARKER_AC1_HU0007_HU5537");
    expect(prompt).toContain("MARKER_AC2_HU0007_HU5537");
    expect(prompt).toContain("MARKER_TEST1_HU0007_HU5537");
    expect(prompt).toContain("MARKER_TEST2_HU0007_HU5537");
  });
});
