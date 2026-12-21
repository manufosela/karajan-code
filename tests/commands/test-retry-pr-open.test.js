// HU-5956: kj test --retry is legal on an open PR (state pr_open), as kj code --retry is,
// so a review finding on the PR gets its test from the tester.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/hu/next-command.js", async (importOriginal) => ({
  ...(await importOriginal()),
  readPrState: vi.fn(),
}));

import { readPrState } from "../../src/hu/next-command.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const [CARD_ID, BRANCH, TEST_PATH, CODE_PATH] = ["HU-5956", "feat/HU-5956-open-pr-retry", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_PR_V1', () => { expect(false).toBe(true); });\n";
const TEST_V2 = "import { expect, it } from 'vitest';\nit('MARKER_PR_V2', () => { expect(false).toBe(true); });\n";
const CODE_V1 = "export const MARKER_PR_IMPL_V1 = 1;\n";

const card = {
  huId: CARD_ID,
  title: "MARKER_OPEN_PR_CARD",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_OPEN_PR_AC" }],
  external: false,
  tier: "trivial",
  coderModel: null,
};

let repo, findingsDir, findingFile, logger, exitBefore, testerPrompts;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
  cwd: repo,
  env: isolatedGitEnv(),
  encoding: "utf8",
});
const makeConfig = () => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});
const errorText = (result, log) => [result?.error, ...log.error.mock.calls.flat()].filter(Boolean).join("\n");

const makeTesterDeps = (filesToWrite = {}) => {
  const agent = {
    runTask: vi.fn(async ({ prompt }) => {
      testerPrompts.push(prompt);
      Object.entries(filesToWrite).forEach(([p, text]) => put(p, text));
      return { ok: true, output: "done", exitCode: 0, provider: "agy" };
    }),
  };
  const runTestFiles = vi.fn(({ args, cwd }) => {
    const outFile = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    writeFileSync(outFile, JSON.stringify({
      testResults: [{
        name: join(cwd, TEST_PATH),
        status: "failed",
        message: "",
        assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }],
      }],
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
  testerPrompts = [];
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});

  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu5956-repo-")));
  findingsDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu5956-finding-")));
  findingFile = join(findingsDir, "pr-finding.md");
  writeFileSync(findingFile, "PR review finding: cover MARKER_PR_REVIEW_FINDING\n");

  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://example.invalid/repo.git");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);

  put(TEST_PATH, TEST_V1);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
    ranBy: "agy",
    files: [{ path: TEST_PATH, sha256: sha(TEST_V1) }],
    red: "verified",
    at: "2026-12-21T00:00:00.000Z",
  }));
  put(CODE_PATH, CODE_V1);
  git("add", TEST_PATH, CODE_PATH);
  git("commit", "-qm", "feat: initial PR commit");

  readPrState.mockResolvedValue({ pr: { state: "open", number: 42 }, warning: null });
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(findingsDir, { recursive: true, force: true });
});

describe("kj test --retry on an open PR (HU-5956)", () => {
  it("allows test_retry in state pr_open through assertStep, just as code_retry is allowed", async () => {
    const retryTest = await assertStep({ projectDir: repo, cardId: CARD_ID, step: "test_retry", base: "main" });
    const retryCode = await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code_retry", base: "main" });
    expect(retryTest).toEqual({ legal: true, state: "pr_open", step: "test_retry", next: "merge" });
    expect(retryCode).toEqual({ legal: true, state: "pr_open", step: "code_retry", next: "merge" });
  });

  it("runs kj test --card --retry in pr_open, hands the PR finding to the tester, and records the updated red contract", async () => {
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({
      config: makeConfig(),
      logger,
      flags: { card: CARD_ID, retry: true, taskFile: findingFile },
      deps,
    });
    expect(result).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(deps.createAgent).toHaveBeenCalledTimes(1);
    expect(testerPrompts[0]).toContain("MARKER_PR_REVIEW_FINDING");
    const saved = JSON.parse(readFileSync(join(repo, `.karajan/harness/test-contract/${CARD_ID}.json`), "utf8"));
    expect(saved.files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_V2) }]);
  });

  it("still refuses kj test --card without --retry in pr_open, naming the merge command and starting no tester", async () => {
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: CARD_ID }, deps });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain("gh pr merge 42 --merge");
    expect(deps.createAgent).not.toHaveBeenCalled();
  });

  it("still refuses kj test --card --retry once the PR is merged, starting no tester", async () => {
    readPrState.mockResolvedValue({ pr: { state: "merged", number: 42 }, warning: null });
    const deps = makeTesterDeps({ [TEST_PATH]: TEST_V2 });
    const result = await testAuthorCommand({
      config: makeConfig(),
      logger,
      flags: { card: CARD_ID, retry: true, taskFile: findingFile },
      deps,
    });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorText(result, logger)).toContain("merged");
    expect(deps.createAgent).not.toHaveBeenCalled();
  });
});
