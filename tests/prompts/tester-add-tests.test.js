import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { buildTesterPrompt } from "../../src/prompts/tester.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const card = { huId: "HU-6014", section: "## Card HU-6014", acceptanceTests: [{ content: "Given MARKER_AC" }] };

it("tells add-tests testers to cover working behavior and preserve failing tests as defects", () => {
  const prompt = buildTesterPrompt({ card: { ...card, task_type: "add-tests" }, rag: null });
  expect(prompt).not.toContain("must fail now");
  expect(prompt).not.toContain("coder, builds the behaviour after you");
  expect(prompt).toMatch(/behavio[u]?r[^.\n]*(already|currently) works|(?:already|currently) works[^.\n]*behavio[u]?r/i);
  expect(prompt).toMatch(/(expected|expect)[^.\n]*pass/i);
  expect(prompt).toMatch(/fail[^.\n]*defect|defect[^.\n]*fail/i);
  expect(prompt).toMatch(/(leave|keep|stays?)[^.\n]*(unchanged|as (it is|they are))|(?:unchanged|as (it is|they are))[^.\n]*(fail|test)/i);
  expect(prompt).toContain("ONLY test files");
  expect(prompt).toContain("Never touch non-test source");
});

it("does not ask for a failing test per notebook contract item on add-tests cards", () => {
  const prompt = buildTesterPrompt({ card: { ...card, task_type: "add-tests" }, rag: null, notebook: "MARKER_NOTEBOOK" });
  expect(prompt).toContain("MARKER_NOTEBOOK");
  expect(prompt).not.toContain("one failing test per contract item");
});

it.each(["sw", "refactor", "doc", "infra", "nocode", undefined])("preserves the existing prompt for task type %s", (taskType) => {
  const prompt = buildTesterPrompt({ card: { ...card, task_type: taskType }, rag: null });
  expect(prompt).toContain("The tests must fail now, because the behaviour is not built yet.");
});

it("passes the add-tests prompt through testAuthorCommand to the tester agent", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-tester-prompt-")));
  const plans = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tester-plans-"));
  const previousPlans = process.env.KJ_PLANS_DIR, previousExit = process.exitCode;
  process.env.KJ_PLANS_DIR = plans;
  process.exitCode = undefined;
  try {
    const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv() });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "^4" } }));
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6014");
    await savePlan(dir, { planId: "p-6014", version: 2, hus: [{ id: "hu_6014", short_id: card.huId, title: "MARKER_CARD", status: "running", task_type: "add-tests", acceptance_criteria: ["Given MARKER_AC"] }] });
    const runTask = vi.fn(async () => ({ ok: false, provider: "agy" }));
    const deps = {
      resolveCardContext: vi.fn(async () => ({ ...card, task_type: "add-tests", title: "MARKER_CARD" })),
      assertAgentsAvailable: vi.fn(), takeCard: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
      createAgent: vi.fn(() => ({ runTask })),
    };
    await testAuthorCommand({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } }, logger: createNoopLoggerWithContext(), flags: { card: card.huId }, deps });
    expect(runTask).toHaveBeenCalledOnce();
    const prompt = runTask.mock.calls[0][0].prompt;
    expect(prompt).not.toContain("must fail now");
    expect(prompt).toMatch(/(expected|expect)[^.\n]*pass/i);
    expect(prompt).toContain("ONLY test files");
  } finally {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plans, { recursive: true, force: true });
  }
});
