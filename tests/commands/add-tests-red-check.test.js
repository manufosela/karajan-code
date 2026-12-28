import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const CARD = "HU-6014";
const BODY = "import { it, expect } from 'vitest'; it('MARKER_TEST', () => expect(1).toBe(1));\n";

describe("add-tests red check across files and runners", () => {
  let dir, plans, previousPlans, previousExit, logger;
  const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv() });
  beforeEach(() => {
    previousPlans = process.env.KJ_PLANS_DIR; previousExit = process.exitCode; process.exitCode = undefined;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-red-files-")));
    plans = fs.mkdtempSync(path.join(os.tmpdir(), "kj-red-plans-")); process.env.KJ_PLANS_DIR = plans;
    logger = createNoopLoggerWithContext();
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" }, workspaces: ["packages/*"] }));
    for (const name of ["a", "b"]) put(`packages/${name}/package.json`, JSON.stringify({ name, devDependencies: { vitest: "^4" } }));
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6014");
  });
  afterEach(() => {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plans, { recursive: true, force: true });
  });
  const run = async (taskType, files, outcomes) => {
    await savePlan(dir, { planId: "p-6014", version: 2, hus: [{ id: "hu_6014", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: taskType, acceptance_criteria: ["Given MARKER_AC"] }] });
    const deps = {
      resolveCardContext: vi.fn(async () => ({ huId: CARD, task_type: taskType, title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] })),
      assertAgentsAvailable: vi.fn(), takeCard: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
      createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { files.forEach((file) => put(file, outcomes[file] === "skipped" ? `${BODY}it.skip('MARKER_SKIP', () => {});\n` : BODY)); return { ok: true, provider: "agy" }; }) })),
      runTestFiles: vi.fn(({ args, cwd }) => {
        const selected = files.filter((file) => path.join(dir, file).startsWith(`${cwd}/`));
        const report = args.find((arg) => arg.startsWith("--outputFile=")).slice("--outputFile=".length);
        const entries = selected.filter((file) => outcomes[file] !== "missing").map((file) => {
          const failed = outcomes[file] === "failed";
          const assertions = failed ? [{ status: "failed", failureMessages: ["AssertionError: expected 1 to be 2"] }] : outcomes[file] === "skipped" ? [{ status: "passed" }, { status: "skipped" }] : [{ status: "passed" }];
          return { name: path.join(dir, file), status: failed ? "failed" : "passed", assertionResults: assertions };
        });
        if (!selected.some((file) => outcomes[file] === "no-report")) fs.writeFileSync(report, JSON.stringify({ testResults: entries }));
        return { exitCode: selected.some((file) => ["failed", "runner-failed"].includes(outcomes[file])) ? 1 : 0, output: "" };
      }),
    };
    const result = await testAuthorCommand({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } }, logger, flags: { card: CARD }, deps });
    const contract = path.join(dir, `.karajan/harness/test-contract/${CARD}.json`);
    return { result, red: fs.existsSync(contract) ? JSON.parse(fs.readFileSync(contract, "utf8")).red : undefined, errors: JSON.stringify(logger) };
  };
  const a = "packages/a/tests/a.test.js", b = "packages/a/tests/b.test.js", c = "packages/b/tests/c.test.js";
  it.each([
    ["both files pass", [a, b], {}, "green"],
    ["one file fails", [a, b], { [b]: "failed" }, "verified"],
    ["a file is missing from the report", [a, b], { [b]: "missing" }, "not-green"],
    ["one runner fails", [a, c], { [c]: "failed" }, "verified"],
    ["both runners pass", [a, c], {}, "green"],
    ["one runner has no report", [a, c], { [c]: "no-report" }, "not-green"],
  ])("%s", async (_label, files, outcomes, expected) => {
    const { result, red } = await run("add-tests", files, outcomes);
    if (expected === "not-green") expect(result.ok === false || red === "unverified").toBe(true);
    else { expect(result.ok).toBe(true); expect(red).toBe(expected); }
  });
  it("refuses passing tests on an sw card", async () => {
    const { result } = await run("sw", [a, b], { [a]: "skipped" });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result) + JSON.stringify(logger)).toContain("already pass");
  });
  it("does not mark the delivery green when the runner fails despite passing requested files", async () => {
    const { result, red } = await run("add-tests", [a, b], { [a]: "runner-failed" });
    expect(result.ok === false || red === "unverified").toBe(true);
    expect(red).not.toBe("green");
  });
});
