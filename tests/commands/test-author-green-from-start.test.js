// HU-6235: kj test keeps an all-green round of a card whose code already meets its criteria, and never calls it verified red.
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
import { nextCommand } from "../../src/commands/next.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { branchPaths, cardState, commitsAheadOf } from "../../src/hu/card-flow.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "MARKER_CODER_PROMPT") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");

const CARD = "HU-6235";
const CONTRACT_REL = `.karajan/harness/test-contract/${CARD}.json`;
const [TEST_A, TEST_B] = ["tests/a.test.js", "tests/b.test.js"];
const [PHP_A, PHP_B] = ["tests/ATest.php", "tests/BTest.php"];
const PASS_A = "import { expect, it } from 'vitest'; it('MARKER_PASS_A', () => expect(1).toBe(1));\n";
const PASS_B = "import { expect, it } from 'vitest'; it('MARKER_PASS_B', () => expect(2).toBe(2));\n";
const FAIL_B = "import { expect, it } from 'vitest'; it('MARKER_FAIL_B', () => expect(1).toBe(2));\n";
const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("kj test green from start (HU-6235)", () => {
  let dir, plansDir, previousPlans, previousExit, logger;
  const put = (file, body) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
  const exists = (file) => fs.existsSync(path.join(dir, file));
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const cfg = () => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } });

  const vitestRunner = (outcomes = {}) => ({ args, cwd }) => {
    const idx = args.findIndex((a) => a.startsWith("--outputFile="));
    const report = args[idx].slice("--outputFile=".length);
    const results = args.slice(idx + 1).map((file) => {
      const assertions = outcomes[file] ?? [{ status: "passed" }];
      const failed = assertions.some((a) => a.status === "failed");
      return { name: path.join(cwd, file), status: failed ? "failed" : "passed", assertionResults: assertions };
    });
    fs.writeFileSync(report, JSON.stringify({ testResults: results }));
    return { exitCode: results.some((r) => r.status === "failed") ? 1 : 0, output: "" };
  };

  const runTester = async ({ taskType = "sw", writes = { [TEST_A]: PASS_A, [TEST_B]: PASS_B }, outcomes = {}, runner, flags = {}, launch } = {}) => {
    await savePlan(dir, { planId: "p-6235", version: 2, hus: [{ id: "hu_6235", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: taskType, acceptance_criteria: ["Given MARKER_AC"] }] });
    const deps = {
      resolveCardContext: vi.fn(async () => ({ huId: CARD, task_type: taskType, title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] })),
      assertAgentsAvailable: vi.fn(), takeCard: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
      createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { Object.entries(writes).forEach(([f, body]) => put(f, body)); return { ok: true, provider: "agy" }; }) })),
      runTestFiles: vi.fn(runner ?? vitestRunner(outcomes)), ...(launch ? { launch } : {}),
    };
    const result = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD, ...flags }, deps });
    return { result, contract: exists(CONTRACT_REL) ? JSON.parse(read(CONTRACT_REL)) : null, infos: logger.info.mock.calls.flat().map(String) };
  };

  beforeEach(() => {
    previousPlans = process.env.KJ_PLANS_DIR; previousExit = process.exitCode; process.exitCode = undefined;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-green-start-")));
    plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-green-plans-")); process.env.KJ_PLANS_DIR = plansDir;
    logger = createNoopLoggerWithContext();
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\nnode_modules/\n");
    put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
    put("src/app.js", "export const MARKER_APP = 1;\n");
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", `feat/${CARD}`);
  });

  afterEach(() => {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
  });

  it("keeps an all-green round on an sw card when the branch has no commit of its own, recording greenFromStart", async () => {
    const { result, contract, infos } = await runTester();
    expect(result).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(process.exitCode).toBeUndefined();
    expect(contract).toMatchObject({ card: CARD, red: "green", greenFromStart: true });
    expect(contract.files.map((f) => f.path).toSorted()).toEqual([TEST_A, TEST_B]);
    expect([read(TEST_A), read(TEST_B)]).toEqual([PASS_A, PASS_B]);
    expect(infos.some((line) => /already (meets?|met)/i.test(line) && line.includes(CARD))).toBe(true);
  });

  it("refuses as today when one file passes and one fails, leaving no contract and putting the tree back", async () => {
    const { result, contract } = await runTester({
      writes: { [TEST_A]: PASS_A, [TEST_B]: FAIL_B },
      outcomes: { [TEST_B]: [{ status: "failed", failureMessages: ["AssertionError: expected 1 to be 2"] }] },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("already pass");
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBe(1);
    expect([contract, exists(TEST_A), exists(TEST_B)]).toEqual([null, false, false]);
  });

  it("refuses as today when the branch has a commit of its own and every test passes", async () => {
    put("src/app.js", "export const MARKER_APP = 2;\n"); git("add", "src/app.js"); git("commit", "-qm", "feat: impl");
    const { result, contract } = await runTester();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already pass|not legal from committed/i);
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBe(1);
    expect([contract, exists(TEST_A), exists(TEST_B)]).toEqual([null, false, false]);
  });

  it.each([
    ["a skipped test", [{ status: "passed" }, { status: "skipped" }]],
    ["a todo test", [{ status: "passed" }, { status: "todo" }]],
    ["no test at all", []],
  ])("refuses as today when a passing file also reports %s", async (_label, assertions) => {
    const { result, contract } = await runTester({ outcomes: { [TEST_B]: assertions } });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already pass|do not run/i);
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBe(1);
    expect([contract, exists(TEST_A), exists(TEST_B)]).toEqual([null, false, false]);
  });

  it("refuses as today when the runner report cannot be read test by test", async () => {
    git("checkout", "-q", "main");
    put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" } }));
    git("add", "composer.json"); git("commit", "-qm", "phpunit"); git("checkout", "-qB", `feat/${CARD}`, "main");
    const phpunit = ({ args, cwd }) => {
      fs.writeFileSync(args[2], `<testsuite><testcase name="t" file="${path.join(cwd, PHP_A)}"/><testcase name="t" file="${path.join(cwd, PHP_B)}"/></testsuite>`);
      return { exitCode: 0, output: "" };
    };
    const { result, contract } = await runTester({ writes: { [PHP_A]: "<?php\n", [PHP_B]: "<?php\n" }, runner: phpunit });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("already pass");
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBe(1);
    expect([contract, exists(PHP_A), exists(PHP_B)]).toEqual([null, false, false]);
  });

  it("keeps add-tests passing behaviour as today with red green and no greenFromStart", async () => {
    const { result, contract, infos } = await runTester({ taskType: "add-tests" });
    expect(result).toMatchObject({ ok: true, red: "green" });
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBeUndefined();
    expect(contract.red).toBe("green");
    expect(contract).not.toHaveProperty("greenFromStart");
    expect(infos.join("\n")).not.toMatch(/already (meets?|met)/i);
  });

  it("refuses as today on --retry when tests pass over the coder's code", async () => {
    put(TEST_A, FAIL_B); git("add", TEST_A); git("commit", "-qm", "test: initial red");
    put(CONTRACT_REL, JSON.stringify({ card: CARD, red: "verified", files: [{ path: TEST_A, sha256: sha(FAIL_B) }] }));
    put("src/app.js", "export const MARKER_APP = 2;\n");
    put(".karajan/findings.md", "MARKER_FINDING\n");
    const { result, contract } = await runTester({ writes: { [TEST_B]: PASS_B }, flags: { retry: true, taskFile: path.join(dir, ".karajan/findings.md") } });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("already pass");
    expect(result).not.toHaveProperty("greenFromStart");
    expect(process.exitCode).toBe(1);
    expect(exists(TEST_B)).toBe(false);
    expect(read("src/app.js")).toBe("export const MARKER_APP = 2;\n");
    expect(contract.files).toEqual([{ path: TEST_A, sha256: sha(FAIL_B) }]);
  });

  const prepareGreenRetry = async () => {
    await runTester();
    git("add", TEST_A, TEST_B);
    put(".karajan/findings.md", "MARKER_REVIEW_FINDING: strengthen assertions\n");
    return { retry: true, base: "main", taskFile: path.join(dir, ".karajan/findings.md") };
  };
  const stronger = "import { expect, it } from 'vitest'; it('MARKER_STRONGER', () => expect(3).toBe(3));\n";

  it("keeps a green retry that only adds support alongside both recorded tests", async () => {
    const flags = await prepareGreenRetry();
    const support = "tests/fixtures/data.json", body = '{"value":"MARKER_DATA"}\n';
    const runner = vi.fn(vitestRunner());
    const { result, contract } = await runTester({ writes: { [support]: body }, runner, flags });
    const args = runner.mock.calls.flatMap(([call]) => call.args);
    expect(args.filter((arg) => [TEST_A, TEST_B, support].includes(arg)).toSorted()).toEqual([TEST_A, TEST_B]);
    expect(result).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(contract).toMatchObject({ red: "green", greenFromStart: true });
    expect(contract.files).toEqual(expect.arrayContaining([{ path: TEST_A, sha256: sha(PASS_A) }, { path: TEST_B, sha256: sha(PASS_B) }, { path: support, sha256: sha(body) }]));
  });

  it("records a failing served test as red when a retry only adds support", async () => {
    const flags = await prepareGreenRetry();
    const support = "tests/fixtures/data.json", body = '{"value":"MARKER_DATA"}\n';
    const runner = vi.fn(vitestRunner({ [TEST_B]: [{ status: "failed", failureMessages: ["AssertionError: MARKER_FAILURE"] }] }));
    const { result, contract } = await runTester({ writes: { [support]: body }, runner, flags });
    const args = runner.mock.calls.flatMap(([call]) => call.args);
    expect(args.filter((arg) => [TEST_A, TEST_B, support].includes(arg)).toSorted()).toEqual([TEST_A, TEST_B]);
    expect(result).toMatchObject({ ok: true, red: "verified" });
    expect(result).not.toHaveProperty("greenFromStart");
    expect(contract.red).toBe("verified");
    expect(contract).not.toHaveProperty("greenFromStart");
    expect(contract.files).toEqual(expect.arrayContaining([{ path: TEST_A, sha256: sha(PASS_A) }, { path: TEST_B, sha256: sha(PASS_B) }, { path: support, sha256: sha(body) }]));
  });

  it("runs only the stronger test when a green retry also adds support", async () => {
    const flags = await prepareGreenRetry();
    const support = "tests/fixtures/data.json", body = '{"value":"MARKER_DATA"}\n';
    const runner = vi.fn(vitestRunner());
    const { result, contract } = await runTester({ writes: { [TEST_B]: stronger, [support]: body }, runner, flags });
    const args = runner.mock.calls.flatMap(([call]) => call.args);
    expect(args.filter((arg) => [TEST_A, TEST_B, support].includes(arg))).toEqual([TEST_B]);
    expect(result).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(contract).toMatchObject({ red: "green", greenFromStart: true });
    expect(contract.files).toEqual(expect.arrayContaining([{ path: TEST_A, sha256: sha(PASS_A) }, { path: TEST_B, sha256: sha(stronger) }, { path: support, sha256: sha(body) }]));
  });

  it("records a strictly green retry on a tests-only branch and leaves the card ready for review", async () => {
    const flags = await prepareGreenRetry();
    const { result, contract } = await runTester({ writes: { [TEST_B]: stronger }, flags });
    expect(result).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(contract).toMatchObject({ red: "green", greenFromStart: true });
    expect(contract.files.find((f) => f.path === TEST_B).sha256).toBe(sha(stronger));
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("code_written");
  });

  it("records a failing retry as verified red and sends the card to code", async () => {
    const flags = await prepareGreenRetry();
    const { result, contract } = await runTester({ writes: { [TEST_B]: FAIL_B }, outcomes: { [TEST_B]: [{ status: "failed", failureMessages: ["AssertionError: MARKER_FAILURE"] }] }, flags });
    expect(result).toMatchObject({ ok: true, red: "verified" });
    expect(result).not.toHaveProperty("greenFromStart");
    expect(contract).toMatchObject({ red: "verified" });
    expect(contract).not.toHaveProperty("greenFromStart");
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("red_checked");
  });

  it.each(["skipped", "todo"])("refuses a green retry containing a %s test", async (status) => {
    const flags = await prepareGreenRetry();
    const { result, contract } = await runTester({ writes: { [TEST_B]: stronger }, outcomes: { [TEST_B]: [{ status: "passed" }, { status }] }, flags });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already pass|do not run/i);
    expect(contract.files.find((f) => f.path === TEST_B).sha256).toBe(sha(PASS_B));
  });

  it("refuses a green retry when its runner cannot report each test", async () => {
    git("checkout", "-q", "main");
    put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" } }));
    git("add", "composer.json"); git("commit", "-qm", "phpunit"); git("checkout", "-qB", `feat/${CARD}`, "main");
    const phpunit = ({ args, cwd }) => { fs.writeFileSync(args[2], `<testsuite><testcase name="t" file="${path.join(cwd, PHP_A)}"/></testsuite>`); return { exitCode: 0, output: "" }; };
    put(PHP_A, "<?php // MARKER_INITIAL\n"); git("add", PHP_A);
    put(CONTRACT_REL, JSON.stringify({ card: CARD, red: "green", greenFromStart: true, files: [{ path: PHP_A, sha256: sha(read(PHP_A)) }] }));
    put(".karajan/findings.md", "MARKER_FINDING\n");
    const { result } = await runTester({ writes: { [PHP_A]: "<?php // MARKER_STRONGER\n" }, runner: phpunit, flags: { retry: true, taskFile: path.join(dir, ".karajan/findings.md") } });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already pass|do not run/i);
  });

  it("refuses a green retry of a green-from-start contract when the branch contains code", async () => {
    const flags = await prepareGreenRetry();
    put("src/app.js", "export const MARKER_APP = 2;\n");
    const { result, contract } = await runTester({ writes: { [TEST_B]: stronger }, flags });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already pass|do not run/i);
    expect(contract.files.find((f) => f.path === TEST_B).sha256).toBe(sha(PASS_B));
  });

  it("launches staged review after a rejected review and a green retry in the cycle", async () => {
    const flags = await prepareGreenRetry();
    git("add", TEST_A, TEST_B);
    await saveVerdict(dir, git("diff", "--cached"), { verdict: "rejected", reviewer: "codex", branch: `feat/${CARD}`, issues: [{ id: "T-1", severity: "high", category: "correctness", file: TEST_B, line: 1, description: "MARKER_WEAK_TEST" }] });
    const launch = vi.fn(async () => ({ ok: true }));
    const { result } = await runTester({ writes: { [TEST_B]: stronger }, flags: { ...flags, cycle: true }, launch });
    expect(result).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(launch.mock.calls.map(([call]) => typeof call === "string" ? call : call.command)).toEqual(["kj review --staged --cycle"]);
  });

  it("branchPaths includes committed and uncommitted card paths relative to the base", () => {
    put(TEST_A, PASS_A); git("add", TEST_A); git("commit", "-qm", "test: initial");
    put("src/app.js", "export const MARKER_APP = 2;\n");
    expect(branchPaths(dir, "main").toSorted()).toEqual(["src/app.js", TEST_A].toSorted());
  });

  it("never presents a green-from-start contract as verified red in kj next or kj code", async () => {
    const { result: testRes, infos: testInfos } = await runTester();
    expect(testRes).toMatchObject({ ok: true, red: "green", greenFromStart: true });
    expect(testInfos.join("\n")).not.toMatch(/red verified|checked that they fail/i);
    const nextOut = [];
    const nextRes = await nextCommand({ config: { projectDir: dir }, flags: { card: CARD, base: "main" }, log: (line) => nextOut.push(line) });
    expect(nextRes.state).not.toBe("red_checked");
    expect(nextRes.step).not.toBe("code");
    expect(nextOut.join("\n")).not.toMatch(/red verified|checked that they fail/i);
    git("add", TEST_A, TEST_B);
    await saveVerdict(dir, git("diff", "--cached"), { verdict: "rejected", reviewer: "codex", branch: `feat/${CARD}`, issues: [] });
    resolveCardContext.mockResolvedValueOnce({ huId: CARD, task_type: "sw", title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] });
    createAgent.mockReturnValueOnce({ runTask: vi.fn(async () => { put("src/app.js", "export const MARKER_APP = 2;\n"); return { ok: true, provider: "claude", output: "", exitCode: 0 }; }) });
    const codeLogger = createNoopLoggerWithContext();
    const codeRes = await codeCommand({ task: "MARKER_TASK", config: cfg(), logger: codeLogger, flags: { card: CARD, retry: true, base: "main" } });
    const codeInfos = codeLogger.info.mock.calls.flat().map(String).join("\n");
    expect(codeRes.ok).toBe(true);
    expect(codeInfos).toMatch(new RegExp(`Tester's contract for ${CARD}`));
    expect(codeInfos).not.toMatch(/red verified|checked that they fail/i);
  });

  it("commitsAheadOf counts the commits of the branch over its base and throws when the base does not exist", () => {
    expect(commitsAheadOf(dir, "main")).toBe(0);
    put("src/app.js", "export const MARKER_APP = 2;\n");
    git("add", "src/app.js");
    git("commit", "-qm", "feat: one");
    expect(commitsAheadOf(dir, "main")).toBe(1);
    expect(() => commitsAheadOf(dir, "missing-base")).toThrow(/not found/i);
  });
});
