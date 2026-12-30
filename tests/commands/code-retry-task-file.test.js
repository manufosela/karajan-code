import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
// HU-5521: kj code --retry --task-file <file> accepts a reviewer's design review as its task
// when the staged diff has no rejected verdict of its own; without --task-file the refusal stays.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let repo, extraDir, logger, runTask;
const CARD_ID = "HU-9";
const DESIGN_REVIEW_FILE = "design-review.md";
const DESIGN_FINDING = "MARKER_DESIGN_FINDING_HU5521";
const NO_REJECTION_RE = /needs the review that rejected the staged work/;
const card = { huId: CARD_ID, title: "Guard exports", section: "## Card HU-9", acceptanceTests: null, external: false, tier: "trivial", coderModel: null };
const makeConfig = () => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});

vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _name, _flags, fn) => fn({ config: makeConfig(), logger }),
}));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ registerPipeline }, { createAgent }, { buildCoderPrompt }, { resolveCardContext }, { saveVerdict }] = await Promise.all([
  import("../../src/cli/register-pipeline.js"),
  import("../../src/agents/index.js"),
  import("../../src/prompts/coder.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/review/verdict-store.js"),
]);

const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const runCode = async (...args) => {
  const program = new Command().exitOverride();
  registerPipeline(program, { pkgVersion: "0.0.0-test" });
  await program.parseAsync(["node", "kj", "code", ...args]);
};

beforeEach(() => {
  vi.clearAllMocks();
  repo = mkdtempSync(join(tmpdir(), "kj-code-retry-tf-"));
  extraDir = mkdtempSync(join(tmpdir(), "kj-code-retry-ext-"));
  logger = createNoopLoggerWithContext();
  runTask = vi.fn(async () => ({ ok: true, output: "done", exitCode: 0 }));
  createAgent.mockReturnValue({ runTask });
  resolveCardContext.mockImplementation(async ({ ref }) => (ref ? card : null));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "init"); git("checkout", "-qb", "work");
  writeFileSync(join(repo, "a.js"), "export const a = 1;\n");
  git("add", "a.js");
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
});

describe("kj code --retry --task-file (HU-5521)", () => {
  it("runs without a staged verdict when --task-file holds a reviewer's design review, passes its findings, and climbs to the most capable model", async () => {
    const reviewFile = join(extraDir, DESIGN_REVIEW_FILE);
    writeFileSync(reviewFile, `## Pair design review — codex\n- [high] a.js:1: ${DESIGN_FINDING} validate input before export. Fix: guard a\n`);

    await runCode("--card", CARD_ID, "--retry", "--task-file", reviewFile);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain(DESIGN_FINDING);
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.opus, effort: "max" });

    await runCode("--retry", "--task-file", reviewFile);
    expect(runTask).toHaveBeenCalledTimes(2);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain(DESIGN_FINDING);
  });

  it("runs with a relative --task-file when the staged diff only has an approved verdict", async () => {
    await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", issues: [] });
    writeFileSync(join(repo, DESIGN_REVIEW_FILE), "## Pair design review — codex\n- [medium] a.js:1: MARKER_APPROVED_DIFF_REVIEW_HU5521 split helper\n");

    await runCode("--retry", "--task-file", DESIGN_REVIEW_FILE);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_APPROVED_DIFF_REVIEW_HU5521");
  });

  it("without --task-file keeps refusing when the staged diff has no rejected verdict, even with a card or positional task", async () => {
    await expect(runCode("--card", CARD_ID, "--retry")).rejects.toThrow(NO_REJECTION_RE);
    await expect(runCode("--retry", "MARKER_POSITIONAL_TASK_HU5521")).rejects.toThrow(NO_REJECTION_RE);
    await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", issues: [] });
    await expect(runCode("--card", CARD_ID, "--retry")).rejects.toThrow(NO_REJECTION_RE);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("refuses an empty --task-file on --retry instead of running the coder without findings", async () => {
    const emptyFile = join(extraDir, "empty.md");
    writeFileSync(emptyFile, "   \n");
    await expect(runCode("--retry", "--task-file", emptyFile)).rejects.toThrow(/empty/i);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("without --task-file still retries using the rejected verdict when the staged diff was rejected", async () => {
    await saveVerdict(repo, git("diff", "--cached"), {
      verdict: "rejected",
      reviewer: "codex",
      issues: [{ id: "R-1", severity: "high", file: "a.js", line: 1, description: "MARKER_REJECTED_VERDICT_HU5521", suggested_fix: "validate a" }],
    });

    await runCode("--card", CARD_ID, "--retry");
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_REJECTED_VERDICT_HU5521");
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.opus, effort: "max" });
  });
});
