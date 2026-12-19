// HU-5834 (ADR 0087): real kj command transitions move the card on its board, PR merge detection
// closes it with its commits and PR without the agent moving it, and a down external board never blocks.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { BoardOfflineError } from "../../src/hu/board-errors.js";
import { loadPlan, savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const [reviewMock, diffTestsMock, loadManagerMock] = [vi.fn(), vi.fn(), vi.fn()];
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({
    available: true, projectKey: "MARKER_SONAR_HU5834", blocking: [], advisory: [], covered: stagedFiles, uncovered: [],
  })),
}));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/hu/managers/index.js", async (orig) => ({ ...(await orig()), loadManager: (...a) => loadManagerMock(...a) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }, { reviewGateCommand, solomonCommand }, { nextCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/review-gate.js"),
  import("../../src/commands/next.js"),
]);

const [CARD_ID, BRANCH, TEST_PATH, SRC_PATH] = ["HU-5834", "feat/HU-5834-board-flow", "tests/feature.test.js", "src/feature.js"];
const PR_URL = "https://github.com/acme/app/pull/77";
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(false).toBe(true); });\n";
const CODE_BODY = "export const MARKER_CODE_HU5834 = 1;\n";
const LINEAR_YML = "backend: linear\nlinear:\n  team: ENG\n  label: kj:hu\n  states:\n    pending: Todo\n    running: In Progress\n    done: Done\n    failed: Canceled\n    skipped: Backlog\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (extra = {}) => ({
  projectDir: dir,
  coder: "claude",
  roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "gemini" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
  ...extra,
});
const makeTesterDeps = () => ({
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST_PATH, TEST_BODY); return { ok: true, output: "done", exitCode: 0, provider: "gemini" }; }) })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const outFile = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    fs.writeFileSync(outFile, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST_PATH), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
    return { exitCode: 1, output: "" };
  }),
  takeCard: vi.fn(),
});
const seedCard = (status = "pending") => savePlan(dir, {
  planId: "p-5834",
  version: 2,
  hus: [{ id: "hu_5834", short_id: CARD_ID, title: "MARKER_FLOW_CARD", status, acceptance_criteria: ["Given MARKER_AC"] }],
});
const readCard = async () => (await loadPlan(dir, "p-5834")).hus[0];

beforeEach(() => {
  vi.clearAllMocks();
  reviewMock.mockReset();
  loadManagerMock.mockReset();
  cwd0 = process.cwd();
  exit0 = process.exitCode;
  plans0 = process.env.KJ_PLANS_DIR;
  process.exitCode = 0;
  dir = mkTmp("kj-hu5834-cmd-");
  plansDir = mkTmp("kj-hu5834-cmd-plans-");
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
  process.chdir(dir);

  diffTestsMock.mockResolvedValue({ rejection: null, note: null });
  createAgent.mockImplementation((provider) => (provider === "gemini"
    ? { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_SOLOMON_OK" }) })) }
    : { runTask: vi.fn(async () => { put(SRC_PATH, CODE_BODY); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }) }));
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("command transitions move the card on the HU Board and close it on PR merge (HU-5834)", () => {
  it("moves HU-5834 through test -> code -> review (rejected) -> solomon (settled) -> merge (done with commits and PR)", async () => {
    await seedCard("pending");
    const tested = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID }, deps: makeTesterDeps() });
    const afterTest = await readCard();
    const coded = await codeCommand({ task: "MARKER_IMPL", config: cfg(), logger, flags: { card: CARD_ID } });
    const afterCode = await readCard();

    git("add", TEST_PATH, SRC_PATH);
    seedRagLedger(dir, [SRC_PATH, TEST_PATH]);
    reviewMock.mockImplementationOnce(async ({ diff }) => saveVerdict(dir, diff, {
      verdict: "rejected", reviewer: "codex", branch: BRANCH,
      issues: [{ id: "R-1", severity: "high", file: SRC_PATH, line: 1, description: "MARKER_FINDING" }],
    }));
    const rev = await reviewGateCommand({ config: cfg(), logger, flags: { staged: true } });
    const afterReject = await readCard();

    const sol = await solomonCommand({ config: cfg(), logger, flags: { position: "MARKER_SOLOMON_POS" } });
    const afterSolomon = await readCard();

    git("commit", "-qm", "feat: MARKER_MERGED_COMMIT");
    const commitHash = git("rev-parse", "HEAD").trim();
    const runGh = vi.fn(async () => JSON.stringify({ state: "MERGED", number: 77, url: PR_URL, mergedAt: "2026-12-19T20:00:00Z" }));
    const next = await nextCommand({ config: cfg(), flags: { card: CARD_ID, base: "main" }, log: () => {}, runGh });
    const afterMerge = await readCard();

    expect(tested.ok).toBe(true);
    expect(coded.ok).toBe(true);
    expect(rev).toMatchObject({ verdict: "rejected", reviewer: "codex" });
    expect(sol).toMatchObject({ ruling: "approve" });
    expect(next.state).toBe("merged");
    expect(afterTest).toMatchObject({ status: "running", card_state: "red_checked" });
    expect(afterCode).toMatchObject({ status: "running", card_state: "code_written" });
    expect(afterReject).toMatchObject({ status: "running", card_state: "rejected_1" });
    expect(afterSolomon).toMatchObject({ status: "running", card_state: "settled_by_solomon" });
    expect(afterMerge.status).toBe("done");
    expect(afterMerge.card_state).toBe("merged");
    expect(afterMerge.pr).toMatchObject({ number: 77, url: PR_URL });
    expect(afterMerge.commits).toEqual(expect.arrayContaining([expect.objectContaining({ hash: commitHash, message: expect.stringContaining("MARKER_MERGED_COMMIT") })]));
  });

  it("moves HU-5834 to approved on an approving kj review --staged", async () => {
    await seedCard("running");
    put(TEST_PATH, TEST_BODY);
    put(SRC_PATH, CODE_BODY);
    git("add", TEST_PATH, SRC_PATH);
    seedRagLedger(dir, [SRC_PATH, TEST_PATH]);
    reviewMock.mockImplementationOnce(async ({ diff }) => saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", branch: BRANCH, issues: [] }));
    const record = await reviewGateCommand({ config: cfg(), logger, flags: { staged: true } });
    const afterApprove = await readCard();
    expect(record).toMatchObject({ verdict: "approved" });
    expect(afterApprove).toMatchObject({ status: "running", card_state: "approved" });
  });
});

describe("external board down warns by name without blocking kj commands (HU-5834 AC3)", () => {
  it("kj code and kj next with Linear down succeed, warn naming Linear and need no HU Board", async () => {
    put(".karajan/board.yml", LINEAR_YML);
    loadManagerMock.mockRejectedValue(new BoardOfflineError("MARKER_LINEAR_DOWN"));

    const coded = await codeCommand({ task: "MARKER_LINEAR_TASK", config: cfg(), logger, flags: { card: "ENG-88" } });
    const codeWarnings = [...logger.warn.mock.calls.flat(), ...console.warn.mock.calls.flat()].join("\n");

    git("add", SRC_PATH);
    git("commit", "-qm", "feat: MARKER_LINEAR_COMMIT");
    const lines = [];
    const runGh = vi.fn(async () => JSON.stringify({ state: "MERGED", number: 88, url: "https://github.com/acme/app/pull/88", mergedAt: "2026-12-19T21:00:00Z" }));
    const next = await nextCommand({ config: cfg(), flags: { card: "ENG-88", base: "main" }, log: (l) => lines.push(l), runGh });
    const nextWarnings = [next.warning, ...lines, ...console.warn.mock.calls.flat()].filter(Boolean).join("\n");

    expect(coded.ok).toBe(true);
    expect(codeWarnings).toMatch(/linear/i);
    expect(next.state).toBe("merged");
    expect(nextWarnings).toMatch(/linear/i);
    expect(fs.readdirSync(plansDir)).toEqual([]);
  });
});
