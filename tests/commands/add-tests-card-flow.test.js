// HU-6014: a test-only card can proceed with passing tests, while other cards retain TDD.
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
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { nextCommand } from "../../src/commands/next.js";

const CARD = "HU-6014";
const TEST = "tests/feature.test.js";
const BODY = "import { expect, it } from 'vitest';\nit('MARKER_PASS', () => { expect(1).toBe(1); });\n";
const NO_PR = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

describe("HU-6014 add-tests card flow", () => {
  let dir, plansDir, previousPlans, previousExit, logger;
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const put = (file, body) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const seed = (task_type) => savePlan(dir, { planId: "p-6014", version: 2, hus: [{ id: "hu_6014", short_id: CARD, title: "MARKER_CARD", status: "running", task_type, acceptance_criteria: ["Given MARKER_AC"] }] });
  const next = (runGh = NO_PR) => nextCommand({ config: { projectDir: dir }, flags: { card: CARD, base: "main" }, log: () => {}, runGh });
  const contract = (red) => put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red, files: [{ path: TEST, sha256: createHash("sha256").update(BODY).digest("hex") }] }));
  const tester = (task_type) => ({
    resolveCardContext: vi.fn(async () => ({ huId: CARD, task_type, title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] })),
    assertAgentsAvailable: vi.fn(), takeCard: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
    createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, BODY); return { ok: true, provider: "agy" }; }) })),
    runTestFiles: vi.fn(({ args, cwd }) => {
      const output = args.find((arg) => arg.startsWith("--outputFile=")).slice("--outputFile=".length);
      fs.writeFileSync(output, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "passed", assertionResults: [{ status: "passed" }] }] }));
      return { exitCode: 0, output: "" };
    }),
  });
  const runTester = (task_type) => testAuthorCommand({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } }, logger, flags: { card: CARD }, deps: tester(task_type) });

  beforeEach(async () => {
    previousPlans = process.env.KJ_PLANS_DIR;
    previousExit = process.exitCode;
    process.exitCode = undefined;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6014-")));
    plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6014-plans-"));
    process.env.KJ_PLANS_DIR = plansDir;
    logger = createNoopLoggerWithContext();
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/HU-6014");
  });
  afterEach(() => {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(plansDir, { recursive: true, force: true });
  });

  it("accepts passing tester tests on an add-tests card and directs the card to review", async () => {
    await seed("add-tests");
    const result = await runTester("add-tests");
    const step = await next();
    expect(result.ok).toBe(true);
    expect(step.step).toBe("review");
    expect(step.command).toContain("kj review --staged");
  });

  it("proposes commit after approval of the staged test-only diff, then PR and merge", async () => {
    await seed("add-tests");
    const result = await runTester("add-tests");
    git("add", TEST);
    await saveVerdict(dir, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", branch: "feat/HU-6014", issues: [] });
    const approved = await next();
    git("commit", "-qm", "test: add coverage");
    const committed = await next();
    const open = await next(async () => JSON.stringify({ state: "OPEN", number: 77, url: "https://github.com/example/example/pull/77" }));
    expect(result.ok).toBe(true);
    expect(approved.step).toBe("commit");
    expect(approved.command).toBe(`kj commit --card ${CARD}`);
    expect(committed.step).toBe("pr");
    expect(open.step).toBe("merge");
  });

  it.each(["sw", "refactor", "doc", "infra", "nocode"])("keeps the normal verified-red step for a %s card with only tests", async (taskType) => {
    await seed(taskType);
    put(TEST, BODY);
    contract("verified");
    const step = await next();
    expect(step.step).toBe("code");
    expect(step.command).toContain(`kj code --card ${CARD}`);
  });

  it("keeps the normal red requirement when an add-tests diff also changes source", async () => {
    await seed("add-tests");
    put(TEST, BODY);
    contract("unverified");
    put("src/feature.js", "export const MARKER_FEATURE = 1;\n");
    const step = await next();
    expect(step.step).not.toBe("review");
    expect(step.command).toContain(`kj test --card ${CARD}`);
  });
});
