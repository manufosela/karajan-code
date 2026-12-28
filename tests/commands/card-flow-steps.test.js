// HU-5830 (ADR 0087): kj test and kj code refuse a step that is not legal from the card's state,
// naming the step that comes next and starting no agent; matching states work as today.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { resolveCardContext }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/commands/code.js"),
]);

const [CARD_ID, BRANCH, TEST_PATH, CODE_PATH] = ["HU-7", "feat/HU-7-flow", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_V1', () => { expect(false).toBe(true); });\n";
const TEST_V2 = "import { expect, it } from 'vitest';\nit('MARKER_V2', () => { expect(false).toBe(true); });\n";
const CODE_V1 = "export const MARKER_IMPL_V1 = 1;\n";
const card = {
  huId: CARD_ID,
  title: "MARKER_CARD_TITLE",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC_1" }],
  external: false,
  tier: "trivial",
  coderModel: null,
};

let repo, logger, exitBefore, coderPrompts;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const makeConfig = () => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});
const writeContract = (red, body = TEST_V1) => {
  put(TEST_PATH, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
    ranBy: "agy",
    files: [{ path: TEST_PATH, sha256: sha(body) }],
    red,
    at: "2026-12-19T00:00:00.000Z",
  }));
};
const stageCode = (body = CODE_V1) => { put(CODE_PATH, body); git("add", CODE_PATH); };
const recordVerdict = (verdict) => saveVerdict(repo, git("diff", "--cached"), { branch: BRANCH, ...verdict });
const errorText = (result, log) => [result?.error, ...log.error.mock.calls.flat()].filter(Boolean).join("\n");
const makeTesterDeps = (filesToWrite = {}) => {
  const agent = {
    runTask: vi.fn(async () => {
      Object.entries(filesToWrite).forEach(([p, text]) => put(p, text));
      return { ok: true, output: "done", exitCode: 0, provider: "agy" };
    }),
  };
  const runTestFiles = vi.fn(({ args, cwd }) => {
    const outFile = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    writeFileSync(outFile, JSON.stringify({
      testResults: [{ name: join(cwd, TEST_PATH), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }],
    }));
    return { exitCode: 1, output: "" };
  });
  return {
    resolveCardContext: vi.fn(async () => card),
    assertAgentsAvailable: vi.fn(),
    createAgent: vi.fn(() => agent),
    resolveRagContext: vi.fn(async () => null),
    pinnedCommands: vi.fn(async () => ({})),
    runTestFiles,
    takeCard: vi.fn(),
  };
};

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  vi.clearAllMocks();
  coderPrompts = [];
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-card-flow-steps-")));
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  resolveCardContext.mockResolvedValue(card);
  createAgent.mockReturnValue({
    runTask: vi.fn(async ({ prompt }) => { coderPrompts.push(prompt); put("src/coder-output.js", `export const out = ${coderPrompts.length};\n`); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }),
  });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj code --card refuses out-of-order steps (HU-5830)", () => {
  it("refuses when the card has no tester tests (new), naming kj test --card and starting no coder", async () => {
    const result = await codeCommand({ task: "MARKER_TASK_NEW", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj test --card ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("refuses when the tester contract has red unchecked (tests_written), naming kj test --card and starting no coder", async () => {
    writeContract("unverified");
    const result = await codeCommand({ task: "MARKER_TASK_UNVERIFIED", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj test --card ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("refuses without --retry when the next step is review (code_written), naming kj review --staged and starting no coder", async () => {
    writeContract("verified");
    put(CODE_PATH, CODE_V1);
    const result = await codeCommand({ task: "MARKER_TASK_REVIEW_DUE", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain("kj review --staged");
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("refuses without --retry when the staged diff was rejected (rejected_1), naming the retry step and starting no coder", async () => {
    writeContract("verified");
    stageCode();
    await recordVerdict({
      verdict: "rejected",
      reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", file: CODE_PATH, line: 1, description: "MARKER_FINDING_R1", suggested_fix: "fix" }],
    });
    const result = await codeCommand({ task: "MARKER_TASK_REJECTED", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj code --card ${CARD_ID}`);
    expect(errorText(result, logger)).toContain("--retry");
    expect(createAgent).not.toHaveBeenCalled();
  });

  it.each([
    ["approved", { verdict: "approved", reviewer: "codex", issues: [] }],
    ["settled_by_solomon", { verdict: "approved", reviewer: "solomon:agy", issues: [], arbitration: { ruling: "approve", reasoning: "MARKER_SOLOMON_OK" } }],
  ])("refuses in state %s, naming kj commit and starting no coder", async (_state, verdict) => {
    writeContract("verified");
    stageCode();
    await recordVerdict(verdict);
    const result = await codeCommand({ task: "MARKER_TASK_COMMIT_DUE", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj commit --card ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
  });
});

describe("kj test --card refuses out-of-order steps (HU-5830)", () => {
  it("refuses without --retry when the next step is review (code_written), naming kj review --staged and starting no tester", async () => {
    writeContract("verified");
    put(CODE_PATH, CODE_V1);
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID }, deps });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain("kj review --staged");
    expect(deps.createAgent).not.toHaveBeenCalled();
  });

  it("refuses without --retry when red is already checked (red_checked), naming kj code --card and starting no tester", async () => {
    writeContract("verified");
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID }, deps });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj code --card ${CARD_ID}`);
    expect(deps.createAgent).not.toHaveBeenCalled();
  });

  it("refuses without --retry when the staged diff is approved, naming kj commit and starting no tester", async () => {
    writeContract("verified");
    stageCode();
    await recordVerdict({ verdict: "approved", reviewer: "codex", issues: [] });
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID }, deps });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain(`kj commit --card ${CARD_ID}`);
    expect(deps.createAgent).not.toHaveBeenCalled();
  });

  it("refuses --retry at the 3-rejection gate (rejected_3), naming kj solomon and starting no tester", async () => {
    writeContract("verified");
    git("add", TEST_PATH);
    for (const n of [1, 2, 3]) {
      stageCode(`export const MARKER_V${n} = ${n};\n`);
      await recordVerdict({
        verdict: "rejected",
        reviewer: "codex",
        issues: [{ id: `R-${n}`, severity: "high", file: TEST_PATH, line: 1, description: `MARKER_FINDING_${n}`, suggested_fix: "tighten" }],
      });
    }
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID, retry: true }, deps });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain("kj solomon");
    expect(deps.createAgent).not.toHaveBeenCalled();
  });
});

describe("matching states work as today (HU-5830)", () => {
  it("kj test --card runs in state new and records the verified red contract", async () => {
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V1 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID }, deps });
    expect(result).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(deps.createAgent).toHaveBeenCalledTimes(1);
  });

  it("kj code --card runs in state red_checked and starts the coder", async () => {
    writeContract("verified");
    const result = await codeCommand({ task: "MARKER_TASK_RED", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result).toMatchObject({ ok: true, card: CARD_ID });
    expect(createAgent).toHaveBeenCalledTimes(1);
  });

  it("kj code --card --retry runs in state rejected_1 with the review findings", async () => {
    writeContract("verified");
    git("add", TEST_PATH);
    stageCode();
    await recordVerdict({
      verdict: "rejected",
      reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", file: CODE_PATH, line: 1, description: "MARKER_RETRY_CODE_FINDING", suggested_fix: "guard" }],
    });
    const result = await codeCommand({ task: null, config: makeConfig(), logger, flags: { card: CARD_ID, retry: true } });
    expect(result).toMatchObject({ ok: true, card: CARD_ID });
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(coderPrompts[0]).toContain("MARKER_RETRY_CODE_FINDING");
  });

  it("kj test --card --retry runs in state rejected_1 with findings on the tester's file", async () => {
    writeContract("verified");
    git("add", TEST_PATH);
    stageCode();
    await recordVerdict({
      verdict: "rejected",
      reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", file: TEST_PATH, line: 1, description: "MARKER_RETRY_TEST_FINDING", suggested_fix: "tighten" }],
    });
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID, retry: true }, deps });
    expect(result).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(deps.createAgent).toHaveBeenCalledTimes(1);
  });

  it("kj code --card runs in state committed for a follow-up commit on the card", async () => {
    writeContract("verified");
    git("add", TEST_PATH);
    stageCode();
    git("commit", "-qm", "feat: first step");
    const result = await codeCommand({ task: "MARKER_TASK_COMMITTED", config: makeConfig(), logger, flags: { card: CARD_ID } });
    expect(result).toMatchObject({ ok: true, card: CARD_ID });
    expect(createAgent).toHaveBeenCalledTimes(1);
  });
});
