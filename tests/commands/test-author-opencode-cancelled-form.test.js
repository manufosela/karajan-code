// HU-6138: an opencode tester whose run exits 1 only because a form (Web Search) was cancelled is judged like any other run.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { buildMockEnvironment } from "../support/infrastructure-mocks.js";
import { createAgent } from "../../src/agents/index.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { readContract } from "../../src/test/contract.js";

const CARD_ID = "HU-6138";
const TEST_PATH = "tests/feature.test.js";
const CONTRACT_REL = `.karajan/harness/test-contract/${CARD_ID}.json`;
const TEST_FAILING = 'import { expect, it } from "vitest"; it("fails", () => { expect(1).toBe(2); }); // MARKER_HU6138_FAIL\n';
const TEST_PASSING = 'import { expect, it } from "vitest"; it("passes", () => { expect(1).toBe(1); }); it.skip("skipped", () => {}); // MARKER_HU6138_PASS\n';
const CANCELLED_STDERR = "\x1b[91m\x1b[1mError: \x1b[0mCancelled a request for input this run cannot answer: Web Search\n";
const card = {
  huId: CARD_ID,
  title: "opencode cancelled input request",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Then a tester run with cancelled input judges written tests and refuses empty runs" }],
};

let repo, logger, exitBefore;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (p, text) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

const reportRunner = (status) => ({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
  const passed = status === "pass";
  const testResults = [{
    name: join(cwd, TEST_PATH),
    status: passed ? "passed" : "failed",
    assertionResults: passed ? [{ status: "passed" }, { status: "skipped" }] : [{ status: "failed", failureMessages: ["AssertionError: red"] }],
  }];
  writeFileSync(out, JSON.stringify({ testResults }));
  return { exitCode: passed ? 0 : 1, output: "" };
};

const makeDeps = (filesToWrite, testStatus = "fail") => {
  const { env, runner } = buildMockEnvironment();
  runner.setResponder(() => {
    for (const [p, text] of Object.entries(filesToWrite)) put(p, text);
    return { exitCode: 1, stdout: "MARKER_OPENCODE_DONE\n", stderr: CANCELLED_STDERR };
  });
  return {
    resolveCardContext: vi.fn(async () => card),
    assertAgentsAvailable: vi.fn(),
    resolveRagContext: vi.fn(async () => null),
    pinnedCommands: vi.fn(async () => ({})),
    takeCard: vi.fn(),
    runTestFiles: vi.fn(reportRunner(testStatus)),
    createAgent: vi.fn((provider, agentConfig, log) => createAgent(provider, agentConfig, log, env)),
  };
};

const runKjTest = (deps) => testAuthorCommand({
  config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, tester: { provider: "opencode" } } },
  logger,
  flags: { card: CARD_ID },
  deps,
});

beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, logger] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-opencode-cancel-"))), createNoopLoggerWithContext()];
  git("init", "-q");
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
  put(".gitignore", "node_modules/\n.karajan/\n");
  put("src/app.js", "export const app = () => 1;\n");
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});

afterEach(() => {
  process.exitCode = exitBefore;
  rmSync(repo, { recursive: true, force: true });
});

describe("kj test with opencode tester cancelled input request (HU-6138)", () => {
  it("judges written failing tests and records the contract when opencode exits 1 after cancelling Web Search", async () => {
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_FAILING }, "fail"));
    expect(res).toMatchObject({ ok: true, card: CARD_ID, ranBy: "opencode", red: "verified" });
    expect(existsSync(join(repo, CONTRACT_REL))).toBe(true);
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_FAILING) }]);
    expect(logger.warn.mock.calls.flat().join("\n")).toContain("Web Search");
  });

  it("refuses a passing test written on that exit-1 run just like any other passing run", async () => {
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_PASSING }, "pass"));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/already pass/);
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(repo, CONTRACT_REL))).toBe(false);
  });

  it("refuses an opencode run that wrote nothing even when its exit 1 only cancelled Web Search", async () => {
    const res = await runKjTest(makeDeps({}));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/wrote no test/);
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(repo, CONTRACT_REL))).toBe(false);
  });
});
