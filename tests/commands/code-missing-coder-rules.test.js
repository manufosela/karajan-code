// HU-6295: kj code --card warns once in one line before the coder starts when the configured coder rules file is missing.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => [{ source: "src/a.js", text: "MARKER_RAG" }]) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/hu/board-sync.js", () => ({ syncStep: vi.fn() }));

const [{ createAgent }, { resolveCardContext }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/commands/code.js"),
]);

const CARD_ID = "HU-6295";
let repo, cwd0, exit0, logger, runTask;

const put = (rel, body) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), body);
};
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: isolatedGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
const cfg = (extra = {}) => ({
  projectDir: repo, base_branch: "main", coder: "claude", coder_rules: "./.karajan/coder-rules.md",
  roles: { coder: { provider: "claude" } }, development: { methodology: "tdd" }, ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  [cwd0, exit0, process.exitCode] = [process.cwd(), process.exitCode, undefined];
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6295-")));
  logger = { ...createNoopLoggerWithContext(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  git("config", "user.name", "tester");
  git("config", "user.email", "tester@example.com");
  put(".gitignore", ".karajan/*\n");
  git("add", ".gitignore");
  git("commit", "-qm", "init");
  git("checkout", "-qb", `feat/${CARD_ID}-missing-rules`);
  process.chdir(repo);
  resolveCardContext.mockResolvedValue({ huId: CARD_ID, title: "MARKER_TITLE", section: "MARKER_SECTION", acceptanceTests: null, external: false, tier: "trivial", coderModel: null });
  runTask = vi.fn(async () => {
    put("src.js", "export const MARKER_OUT = 1;\n");
    return { ok: true, output: "MARKER_DONE", exitCode: 0, provider: "claude" };
  });
  createAgent.mockReturnValue({ runTask });
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj code --card coder rules warning (HU-6295)", () => {
  it("warns once in one line before the coder starts when configured rules and fallback are missing", async () => {
    const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    expect(res.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.invocationCallOrder[0]).toBeLessThan(runTask.mock.invocationCallOrder[0]);
    const [line] = logger.warn.mock.calls[0];
    expect(line).not.toContain("\n");
    expect(line).toContain(".karajan/coder-rules.md");
    expect(line).toMatch(/without.*rules/i);
  });

  it("warns no missing-rules line and passes configured coder rules to the prompt when the file exists", async () => {
    put(".karajan/coder-rules.md", "MARKER_CONFIGURED_RULES\n");
    const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    expect(res.ok).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(runTask.mock.calls[0][0].prompt).toContain("MARKER_CONFIGURED_RULES");
  });

  it("warns no missing-rules line and passes root coder-rules.md when the configured file is missing", async () => {
    put("coder-rules.md", "MARKER_ROOT_RULES\n");
    const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    expect(res.ok).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(runTask.mock.calls[0][0].prompt).toContain("MARKER_ROOT_RULES");
  });

  it("warns in one line saying why when the configured coder rules path cannot be read", async () => {
    mkdirSync(join(repo, ".karajan", "coder-rules.md"), { recursive: true });
    const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    expect(res.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.invocationCallOrder[0]).toBeLessThan(runTask.mock.invocationCallOrder[0]);
    const [line] = logger.warn.mock.calls[0];
    expect(line).not.toContain("\n");
    expect(line).toContain(".karajan/coder-rules.md");
    expect(line).toMatch(/could not (?:be )?read|cannot (?:be )?read|unreadable/i);
    expect(line).toMatch(/EISDIR|directory/i);
  });

  it("warns no line when coder_rules is null in config", async () => {
    const res = await codeCommand({ task: null, config: cfg({ coder_rules: null }), logger, flags: { card: CARD_ID } });
    expect(res.ok).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(runTask).toHaveBeenCalledTimes(1);
  });
});
