// HU-5923 (ADR 0090): card-cycle routing for kj review and kj solomon — test-dispute and partial-dispute rulings,
// mixed test-and-implementation rejections (tester -> coder -> review without staging tests in between), and failure anomalies.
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
import { cycleReview, cycleSolomon } from "../../src/hu/card-cycle-rulings.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }, { solomonCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/review-gate.js"),
]);

const [CARD_ID, BRANCH, TEST, SRC] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (rolesOverride = {}) => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: {
    coder: { provider: "claude", model: "claude-sonnet-4-6" },
    reviewer: { provider: "codex", model: "gpt-5.3-codex" },
    solomon: { provider: "gemini", model: "gemini-3-pro" },
    ...rolesOverride,
  },
});
const writeContract = (body = TEST_V1, red = "verified") => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }], red, at: "2026-12-20T00:00:00.000Z",
  }));
};
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const firstCmd = (launch) => { const spec = launch.mock.calls[0]?.[0]; return typeof spec === "string" ? spec : spec?.command ?? ""; };
const redRunner = () => vi.fn(({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
  return { exitCode: 1, output: "" };
});
const testerDeps = (createAgentFn, launch = mkLaunch()) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  takeCard: vi.fn(), createAgent: createAgentFn, runTestFiles: redRunner(), launch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-rulings-"), mkTmp("kj-rulings-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_RULING_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("Solomon routing on test disputes and multi-finding reviews", () => {
  it("launches kj code --retry when Solomon rules for the tester after the first round", async () => {
    put(SRC, "export const MARKER_VAL = 'ROUND_1';\n");
    put(TEST, TEST_V1);
    git("add", SRC, TEST); git("commit", "-qm", "round 1");
    writeContract(`${TEST_V1}// MARKER_ROUND_2\n`, "verified");
    appendCardEvent(dir, CARD_ID, { command: "kj code --card HU-5923 --brief --retry --cycle", outcome: "dispute against the tester", dispute: { against: "tester", target: TEST, position: "MARKER_POS", by: "claude" } });
    createAgent.mockImplementation(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_TEST_STANDS" }) })) }));
    const launch = mkLaunch();
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch } });
    expect(firstCmd(launch)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
  });

  it("routes by the remaining finding when Solomon approves one of two findings, and by the disputed finding when he rejects", async () => {
    writeContract();
    const run = async (tag, finding, ruling) => {
      put(SRC, `export const MARKER_VAL = "${tag}";\n`);
      git("add", SRC, TEST);
      await saveVerdict(dir, git("diff", "--cached"), {
        branch: BRANCH, verdict: "rejected", reviewer: "codex", unanchored: [],
        issues: [
          { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: `MARKER_TEST_FINDING_${tag}` },
          { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: `MARKER_IMPL_FINDING_${tag}` },
        ],
      });
      appendCardEvent(dir, CARD_ID, {
        command: `kj code --card ${CARD_ID} --brief --retry --cycle`,
        outcome: "dispute against the reviewer",
        dispute: { against: "reviewer", finding, position: `MARKER_POS_${tag}`, by: "claude" },
      });
      createAgent.mockImplementation(() => ({
        reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling, reasoning: `MARKER_RULING_${tag}` }) })),
      }));
      const launch = mkLaunch();
      await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch } });
      return firstCmd(launch);
    };
    const approveTest = await run("APP_TEST", "T-1", "approve");
    const approveImpl = await run("APP_IMPL", "R-1", "approve");
    const rejectTest = await run("REJ_TEST", "T-1", "reject");
    const rejectImpl = await run("REJ_IMPL", "R-1", "reject");
    expect(rejectTest).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(rejectImpl).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(approveTest).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(approveImpl).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
  });

  it("kj solomon --cycle --finding <id> without a pending dispute rules only that finding: another finding retries, the ruled one stops for human", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'SOL_FINDING';\n");
    git("add", SRC, TEST);
    const ruled = { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_RULED_ONLY" };
    const other = { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: "MARKER_OTHER_FINDING" };
    await saveVerdict(dir, git("diff", "--cached"), { branch: BRANCH, verdict: "rejected", reviewer: "codex", unanchored: [], issues: [ruled, other] });
    createAgent.mockImplementation(() => ({
      reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_RULE_FOR_REV" }) })),
    }));
    const [lSol, lOther, lAgain] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true, finding: "R-1" }, deps: { launch: lSol } });
    const revOther = await cycleReview({ config: cfg(), cardId: CARD_ID, deps: { launch: lOther }, run: async () => ({ verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", issues: [other] }) });
    const revAgain = await cycleReview({ config: cfg(), cardId: CARD_ID, deps: { launch: lAgain }, run: async () => ({ verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", issues: [ruled] }) });
    expect(firstCmd(lSol)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(firstCmd(lOther)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(revOther.cycle.stop).toBeUndefined();
    expect(lAgain).not.toHaveBeenCalled();
    expect(revAgain.cycle).toMatchObject({ next: null, stop: "human" });
  });
});

describe("mixed test and implementation findings route tester -> coder -> review without staging tests in between", () => {
  it("launches kj test --retry then kj code --retry (without staging tests between them) and stages everything before review on a mixed rejection", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'MIXED_V1';\n");
    git("add", SRC, TEST);
    const stagedAtRejection = git("diff", "--cached");
    const [lRev, lTest, lCode] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await cycleReview({
      config: cfg(), cardId: CARD_ID, deps: { launch: lRev },
      run: () => saveVerdict(dir, git("diff", "--cached"), {
        branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [],
        issues: [
          { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: "MARKER_MIXED_TEST_FINDING" },
          { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_MIXED_IMPL_FINDING" },
        ],
      }),
    });
    const testerAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_MIXED_TEST_FIXED\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerAgent, lTest) });
    const stagedAfterTest = git("diff", "--cached");
    const coderPrompts = [];
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async ({ prompt }) => {
        coderPrompts.push(prompt);
        put(SRC, "export const MARKER_VAL = 'MIXED_IMPL_FIXED';\n");
        return { ok: true, exitCode: 0, output: "done", provider: "claude" };
      }),
    }));
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, brief: true, retry: true, cycle: true }, deps: { launch: lCode } });
    const [stagedSrc, stagedTest, unstaged] = [git("diff", "--cached", "--", SRC), git("diff", "--cached", "--", TEST), git("diff", "--", SRC, TEST).trim()];
    expect(firstCmd(lRev)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(firstCmd(lTest)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(stagedAfterTest).toBe(stagedAtRejection);
    expect(stagedAfterTest).not.toContain("MARKER_MIXED_TEST_FIXED");
    expect(coderPrompts).toHaveLength(1);
    expect(coderPrompts[0]).toContain("MARKER_MIXED_IMPL_FINDING");
    expect(stagedSrc).toContain("MIXED_IMPL_FIXED");
    expect(stagedTest).toContain("MARKER_MIXED_TEST_FIXED");
    expect(unstaged).toBe("");
    expect(firstCmd(lCode)).toBe("kj review --staged --cycle");
  });

  it("stages the tester's files and launches kj review --staged directly when the rejection has findings only on contract tests", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'TEST_ONLY_V1';\n");
    git("add", SRC, TEST);
    const [lRev, lTest] = [mkLaunch(), mkLaunch()];
    await cycleReview({
      config: cfg(), cardId: CARD_ID, deps: { launch: lRev },
      run: () => saveVerdict(dir, git("diff", "--cached"), {
        branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [],
        issues: [{ id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: "MARKER_ONLY_TEST_FINDING" }],
      }),
    });
    const testerAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_ONLY_TEST_FIXED\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerAgent, lTest) });
    expect(firstCmd(lRev)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(firstCmd(lTest)).toBe("kj review --staged --cycle");
    expect(git("diff", "--cached", "--", TEST)).toContain("MARKER_ONLY_TEST_FIXED");
  });

  it("routes tester -> coder -> review the same way after a partial Solomon approval that leaves findings of both kinds", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'PARTIAL_MIXED_V1';\n");
    git("add", SRC, TEST);
    const stagedAtRejection = git("diff", "--cached");
    await saveVerdict(dir, stagedAtRejection, {
      branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [],
      issues: [
        { id: "D-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_PARTIAL_DISPUTED" },
        { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: "MARKER_PARTIAL_TEST_FINDING" },
        { id: "R-2", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_PARTIAL_IMPL_FINDING" },
      ],
    });
    appendCardEvent(dir, CARD_ID, {
      command: `kj code --card ${CARD_ID} --brief --retry --cycle`,
      outcome: "dispute against the reviewer",
      dispute: { against: "reviewer", finding: "D-1", position: "MARKER_PARTIAL_POS", by: "claude" },
    });
    const coderPrompts = [];
    createAgent.mockImplementation((provider) => (provider === "gemini"
      ? { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_DISPUTED_DISMISSED" }) })) }
      : {
        runTask: vi.fn(async ({ prompt }) => {
          coderPrompts.push(prompt);
          put(SRC, "export const MARKER_VAL = 'PARTIAL_IMPL_FIXED';\n");
          return { ok: true, exitCode: 0, output: "done", provider: "claude" };
        }),
      }));
    const [lSol, lTest, lCode] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lSol } });
    const testerAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_PARTIAL_TEST_FIXED\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerAgent, lTest) });
    const stagedAfterTest = git("diff", "--cached");
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, brief: true, retry: true, cycle: true }, deps: { launch: lCode } });
    const [stagedSrc, stagedTest, unstaged] = [git("diff", "--cached", "--", SRC), git("diff", "--cached", "--", TEST), git("diff", "--", SRC, TEST).trim()];
    expect(firstCmd(lSol)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(firstCmd(lTest)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(stagedAfterTest).toBe(stagedAtRejection);
    expect(stagedAfterTest).not.toContain("MARKER_PARTIAL_TEST_FIXED");
    expect(coderPrompts).toHaveLength(1);
    expect(coderPrompts[0]).toContain("MARKER_PARTIAL_IMPL_FINDING");
    expect(coderPrompts[0]).not.toContain("MARKER_PARTIAL_DISPUTED");
    expect(stagedSrc).toContain("PARTIAL_IMPL_FIXED");
    expect(stagedTest).toContain("MARKER_PARTIAL_TEST_FIXED");
    expect(unstaged).toBe("");
    expect(firstCmd(lCode)).toBe("kj review --staged --cycle");
  });

  it("routes to the tester then review (never kj code --retry) when Solomon dismisses the code finding of a mixed review, and stages directly when the tester already answered", async () => {
    const seedMixed = async (tag) => {
      writeContract();
      put(SRC, `export const MARKER_VAL = '${tag}';\n`);
      git("add", SRC, TEST);
      await cycleReview({
        config: cfg(), cardId: CARD_ID, deps: { launch: mkLaunch() },
        run: () => saveVerdict(dir, git("diff", "--cached"), {
          branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [],
          issues: [
            { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: `MARKER_DISMISS_TEST_${tag}` },
            { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: `MARKER_DISMISS_CODE_${tag}` },
          ],
        }),
      });
    };
    const testerWriting = (tag) => vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    await seedMixed("BEFORE_TESTER");
    createAgent.mockImplementation(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_CODE_DISMISSED" }) })) }));
    const [lSolA, lTestA] = [mkLaunch(), mkLaunch()];
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true, finding: "R-1" }, deps: { launch: lSolA } });
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerWriting("MARKER_TEST_AFTER_SOL"), lTestA) });
    const [stagedTestA, unstagedA] = [git("diff", "--cached", "--", TEST), git("diff", "--", TEST).trim()];

    await seedMixed("WAITING_TESTER");
    const [lTestB, lCodeB, lSolB] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerWriting("MARKER_TEST_WAITING"), lTestB) });
    const stagedBeforeSolB = git("diff", "--cached", "--", TEST);
    createAgent.mockImplementation((provider) => (provider === "gemini"
      ? { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_CODE_DISMISSED_B" }) })) }
      : { runTask: vi.fn(async () => ({ ok: true, exitCode: 0, output: JSON.stringify({ dispute: { against: "reviewer", finding: "R-1", position: "MARKER_DISPUTE_R1" } }), provider: "claude" })) }));
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, brief: true, retry: true, cycle: true }, deps: { launch: lCodeB } });
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lSolB } });
    const [stagedTestB, unstagedB] = [git("diff", "--cached", "--", TEST), git("diff", "--", TEST).trim()];

    expect(firstCmd(lSolA)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(firstCmd(lTestA)).toBe("kj review --staged --cycle");
    expect(stagedTestA).toContain("MARKER_TEST_AFTER_SOL");
    expect(unstagedA).toBe("");
    expect(firstCmd(lTestB)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(stagedBeforeSolB).not.toContain("MARKER_TEST_WAITING");
    expect(firstCmd(lCodeB)).toBe("kj solomon --cycle");
    expect(firstCmd(lSolB)).toBe("kj review --staged --cycle");
    expect(stagedTestB).toContain("MARKER_TEST_WAITING");
    expect(unstagedB).toBe("");
  });

  it("handles a waiting unstaged tester answer at Solomon: rejects go to kj code --retry without re-asking the tester, and full approval stages it for review", async () => {
    writeContract();
    put(SRC, "export const MARKER_VAL = 'WAITING_ANS_V1';\n");
    git("add", SRC, TEST);
    await cycleReview({
      config: cfg(), cardId: CARD_ID, deps: { launch: mkLaunch() },
      run: () => saveVerdict(dir, git("diff", "--cached"), {
        branch: BRANCH, verdict: "rejected", reviewer: "codex", model: "gpt-5.3-codex", unanchored: [],
        issues: [
          { id: "T-1", severity: "high", category: "correctness", file: TEST, line: 1, description: "MARKER_WAIT_TEST_FINDING" },
          { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_WAIT_CODE_FINDING" },
        ],
      }),
    });
    const testerAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_WAITING_ANSWER\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    const [lTest, lCode, lRejDispute, lRejWhole, lAppAll] = Array.from({ length: 5 }, mkLaunch);
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(testerAgent, lTest) });
    createAgent.mockImplementation((provider) => (provider === "gemini"
      ? { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_FOR_REVIEWER" }) })) }
      : { runTask: vi.fn(async () => ({ ok: true, exitCode: 0, output: JSON.stringify({ dispute: { against: "reviewer", finding: "R-1", position: "MARKER_DISPUTE_WAIT" } }), provider: "claude" })) }));
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, brief: true, retry: true, cycle: true }, deps: { launch: lCode } });
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lRejDispute } });
    const unstagedAfterDispute = git("diff", "--", TEST);
    await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lRejWhole } });
    const [stagedBeforeApp, unstagedAfterWhole] = [git("diff", "--cached", "--", TEST), git("diff", "--", TEST)];
    createAgent.mockImplementation(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_ALL_DISMISSED" }) })) }));
    const resAppAll = await solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch: lAppAll } });
    const [stagedAfterApp, unstagedAfterApp] = [git("diff", "--cached", "--", TEST), git("diff", "--", TEST).trim()];

    expect(firstCmd(lTest)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(firstCmd(lCode)).toBe("kj solomon --cycle");
    expect(firstCmd(lRejDispute)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(unstagedAfterDispute).toContain("MARKER_WAITING_ANSWER");
    expect(firstCmd(lRejWhole)).toBe(`kj code --card ${CARD_ID} --brief --retry --cycle`);
    expect(stagedBeforeApp).not.toContain("MARKER_WAITING_ANSWER");
    expect(unstagedAfterWhole).toContain("MARKER_WAITING_ANSWER");
    expect(resAppAll.cycle.stop).toBeUndefined();
    expect(firstCmd(lAppAll)).toBe("kj review --staged --cycle");
    expect(stagedAfterApp).toContain("MARKER_WAITING_ANSWER");
    expect(unstagedAfterApp).toBe("");
  });
});

describe("cycle ruling wrappers stop as anomaly on direct failures", () => {
  it("stops as anomaly for gate refusal in cycleReview and missing record in cycleSolomon", async () => {
    const launch = mkLaunch();
    const rRev = await cycleReview({ config: cfg(), cardId: "HU-R", deps: { launch }, run: async () => ({ verdict: "rejected", reviewer: "policy", issues: [{ description: "MARKER_GATE_DENY" }] }) });
    const rSol = await cycleSolomon({ config: cfg(), flags: {}, cardId: "HU-S", deps: { launch }, run: async () => ({ ruling: "reject", reasoning: "MARKER_NO_DISPUTE", solomon: null }), testDispute: vi.fn() });
    expect(launch).not.toHaveBeenCalled();
    expect(rRev.cycle).toMatchObject({ stop: "anomaly", reason: expect.stringContaining("MARKER_GATE_DENY") });
    expect(rSol.cycle).toMatchObject({ stop: "anomaly", reason: "MARKER_NO_DISPUTE" });
  });
});
