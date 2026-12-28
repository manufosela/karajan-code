// HU-5949 (ADR 0090): with a tester contract, the coder never writes tests — any test file the coder
// creates stops the cycle as an anomaly (production modules under src/test/ are not test files).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");

const CARD_ID = "HU-9";
const SUM_SRC = "export function sum(a, b) {\n  return a + b;\n}\n";
const SUM_TEST = "import { expect, it } from \"vitest\";\nimport { sum } from \"../src/sum.js\";\nit(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n});\n";
const CARD = {
  huId: CARD_ID, title: "Add export formatting", section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given kj code with a tester contract, Then the tester owns tests" }],
};

let repo, exitBefore, logger;

const sha = (body) => createHash("sha256").update(body).digest("hex");
const put = (rel, body) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), body); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8", env: isolatedGitEnv() });
const commitOnBase = (rel, body) => {
  git("checkout", "-q", "main"); put(rel, body); git("add", rel); git("commit", "-q", "-m", `add ${rel}`);
  git("checkout", "-q", "-B", `fix/${CARD_ID}-coder-no-tests`);
};
const config = () => ({
  projectDir: repo, coder: "claude", development: { methodology: "tdd" },
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
});
const recordContract = (files = [{ path: "tests/sum.test.js", sha256: sha(SUM_TEST) }]) =>
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, ranBy: "agy", red: "verified", files }));
const coderRuns = (fn) => createAgent.mockReturnValue({
  runTask: vi.fn(async () => { fn(); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }),
});
const runUnderContract = (act, flags = { card: CARD_ID }, task = "add formatter") => {
  recordContract(); resolveCardContext.mockResolvedValueOnce(CARD); coderRuns(act);
  return codeCommand({ task, config: config(), logger, flags });
};
const stageRejection = (description) => {
  put("src/sum.js", "export function sum(a, b) {\n  return Number(a) + Number(b);\n}\n");
  git("add", "src/sum.js");
  return saveVerdict(repo, git("diff", "--cached"), {
    verdict: "rejected", reviewer: "codex", branch: `fix/${CARD_ID}-coder-no-tests`, unanchored: [],
    issues: [{ id: "R-1", severity: "high", file: "src/sum.js", line: 1, description, suggested_fix: "fix" }],
  });
};
const logText = (spy) => spy.mock.calls.flat().join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  logger = { ...createNoopLoggerWithContext(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  repo = mkdtempSync(join(tmpdir(), "kj-code-no-tests-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/sum.js", SUM_SRC);
  put("tests/sum.test.js", SUM_TEST);
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", `fix/${CARD_ID}-coder-no-tests`);
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj code with a tester contract: coder never writes tests (HU-5949)", () => {
  describe("a test file the coder creates is an anomaly that stops the cycle", () => {
    it.each([
      ["tests/hu/card-events.test.js"],
      ["tests/commands/pr-size-per-commit-api.test.js"],
    ])("fails kj code with its reason when the coder creates %s", async (createdTest) => {
      const result = await runUnderContract(() => {
        put("src/extra.js", "export function formatGap() { return \"MARKER_EXTRA_HU5949\"; }\n");
        put(createdTest, "import { expect, it } from \"vitest\";\nit(\"gap\", () => { expect(1).toBe(1); });\n");
      });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(logText(logger.error)).toContain(createdTest);
      expect(logText(logger.error)).toMatch(/coder|tester|test file|anomaly/i);
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("also stops on --retry when the coder creates a new test file", async () => {
      await stageRejection("MARKER_FINDING_HU5949");
      const result = await runUnderContract(() => {
        put("src/sum.js", "export function sum(a, b) {\n  return Number(a) + Number(b);\n}\n");
        put("tests/retry-created.test.js", "import { expect, it } from \"vitest\";\nit(\"r\", () => { expect(1).toBe(1); });\n");
      }, { card: CARD_ID, retry: true }, null);
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(logText(logger.error)).toContain("tests/retry-created.test.js");
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("does not blame a pre-existing test file when the coder only edits source on --retry", async () => {
      await stageRejection("MARKER_PREEXIST_HU5949");
      put("tests/preexisting.test.js", "import { expect, it } from \"vitest\";\nit(\"pre\", () => { expect(1).toBe(1); });\n");
      const result = await runUnderContract(() => {
        put("src/sum.js", "export function sum(a, b) {\n  return Number(a) + Number(b) + 0;\n}\n");
      }, { card: CARD_ID, retry: true }, null);
      expect(result.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
    });

    it("does not treat a new production module under src/test/ as a test file", async () => {
      const result = await runUnderContract(() => put("src/test/new-helper.js", "export function helper() { return \"MARKER_SRC_TEST_HELPER_HU5949\"; }\n"));
      expect(result.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
      expect(logger.error).not.toHaveBeenCalled();
      expect(logText(logger.info)).toContain("The work is in the tree");
    });

    it.each([
      ["src/tests/a.test.js", "src/tests/fixtures/input.json", "{\"marker\":\"MARKER_FIXTURE_HU5949\"}\n"],
      ["src/spec/a.spec.js", "src/spec/helpers.js", "export const helper = () => \"MARKER_SPEC_HELPER_HU5949\";\n"],
    ])("rejects %s's sibling asset %s created by the coder", async (existingTest, createdAsset, body) => {
      commitOnBase(existingTest, SUM_TEST);
      const result = await runUnderContract(() => put(createdAsset, body));
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(logText(logger.error)).toContain(createdAsset);
      expect(logText(logger.error)).not.toContain(existingTest);
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("reports only src/test/new-helper.test.js when created beside a pre-existing src/test/contract.js", async () => {
      commitOnBase("src/test/contract.js", "export const contract = () => \"MARKER_CONTRACT_HU5949\";\n");
      const result = await runUnderContract(() => put("src/test/new-helper.test.js", SUM_TEST));
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(logText(logger.error)).toContain("src/test/new-helper.test.js");
      expect(logText(logger.error)).not.toContain("src/test/contract.js");
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("fails naming a tracked test file deleted from the working tree before kj code ran and recreated by the coder", async () => {
      commitOnBase("tests/deleted.test.js", SUM_TEST);
      rmSync(join(repo, "tests/deleted.test.js"));
      const result = await runUnderContract(() => put("tests/deleted.test.js", SUM_TEST), { card: CARD_ID, retry: true, agentNote: "MARKER_RECREATE_HU5949" }, "fix sum");
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(logText(logger.error)).toContain("tests/deleted.test.js");
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("kj test keeps accepting test assets under src/ test directories as on main", async () => {
      const assets = ["src/tests/fixtures/input.json", "src/spec/helpers.js", "src/test/fixtures/sample.json"];
      const testFile = "src/tests/sample.test.js";
      const all = [testFile, ...assets];
      const agent = { runTask: vi.fn(async () => { put(testFile, SUM_TEST); assets.forEach((p) => put(p, "// MARKER_TEST_ASSET_HU5949\n")); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) };
      const d = { resolveCardContext: vi.fn(async () => CARD), assertAgentsAvailable: vi.fn(), createAgent: vi.fn(() => agent), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({ test: "pinned" })), runTestFiles: vi.fn(), takeCard: vi.fn() };
      const result = await testAuthorCommand({ config: config(), logger, flags: { card: CARD_ID }, deps: d });
      expect(result.ok).toBe(true);
      expect(result.files.map((f) => f.path).toSorted()).toEqual(all.toSorted());
    });

    it("without a tester contract, still lets the coder create a test file", async () => {
      coderRuns(() => {
        put("src/extra.js", "export function formatGap() { return \"MARKER_NO_CONTRACT\"; }\n");
        put("tests/extra.test.js", "import { expect, it } from \"vitest\";\nit(\"extra\", () => { expect(1).toBe(1); });\n");
      });
      const result = await codeCommand({ task: "add formatter", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
    });
  });
});
