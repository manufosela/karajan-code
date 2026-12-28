// HU-6214: worktree start/hooks/done/prune, kj test, kj code, kj doctor and kj check behaviour for unsealed lane hooks.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());

const [{ createAgent }, { assertAgentsAvailable }, { resolveCardContext }, { takeCard }, { worktreeCommand }, { testAuthorCommand }, { codeCommand }, { checkCommand }, { __test: doctorTest }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/agents/availability.js"),
  import("../../src/prompts/card-context.js"), import("../../src/hu/take-card.js"),
  import("../../src/commands/worktree.js"), import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"), import("../../src/commands/check.js"),
  import("../../src/commands/doctor.js"),
]);

let checkMod, laneHooksMod, dir, logger, exitBefore;
const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const putHook = (name, body = "#!/bin/sh\nexit 0\n") => {
  const f = path.join(dir, ".karajan", "hooks", name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body, { mode: 0o755 });
};
const CARD = { huId: "HU-6214", title: "MARKER_TASK", section: "## Card HU-6214", acceptanceTests: [{ type: "gherkin", content: "Then MARKER" }], external: false, tier: "trivial" };

beforeAll(async () => {
  [checkMod, laneHooksMod] = await Promise.all([
    import("../../src/checks/lane-hooks.js").catch(() => ({})),
    import("../../src/hu/lane-hooks.js").catch(() => ({})),
  ]);
});

beforeEach(() => {
  exitBefore = process.exitCode; process.exitCode = undefined; vi.clearAllMocks();
  logger = createNoopLoggerWithContext();
  resolveCardContext.mockResolvedValue(CARD);
  createAgent.mockReturnValue({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0, provider: "agy" })) });
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-wt-lh-")));
  gitIn(dir, "init", "-q", "-b", "main");
  gitIn(dir, "config", "user.name", "tester"); gitIn(dir, "config", "user.email", "tester@example.com");
  fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER = 1;\n");
  gitIn(dir, "add", "a.js"); gitIn(dir, "commit", "-qm", "chore: seed");
  gitIn(dir, "config", "core.hooksPath", ".karajan/hooks");
});

afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("HU-6214: worktree commands and lane-hooks checks", () => {
  it("worktree start warns when hooks are missing, names kj worktree hooks, and omits the gates-travel line", async () => {
    const logs = [], warns = [];
    vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
    vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
    await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["missing"], flags: {} });
    expect(warns.join("\n")).toMatch(/no .*hooks/i);
    expect(warns.join("\n")).toContain("kj worktree hooks");
    expect(logs.join("\n")).not.toContain("The gates travel with the repo");
  });

  it("worktree hooks gives a lane its hooks and prints the count, and throws naming kj harden when main has none", async () => {
    const lane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["late"], flags: {} })).path;
    await expect(worktreeCommand({ config: { projectDir: lane }, action: "hooks", args: [], flags: {} })).rejects.toThrow(/kj harden/);
    putHook("pre-commit"); putHook("commit-msg");
    const logs = [];
    vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
    await worktreeCommand({ config: { projectDir: lane }, action: "hooks", args: [], flags: {} });
    expect(fs.existsSync(path.join(lane, ".karajan/hooks/pre-commit"))).toBe(true);
    expect(fs.existsSync(path.join(lane, ".karajan/hooks/commit-msg"))).toBe(true);
    expect(logs.join("\n")).toMatch(/\b2\b/);
  });

  it("worktree done and prune do not treat the copied hooks folder as the lane's work", async () => {
    expect(laneHooksMod.giveLaneHooks).toBeTypeOf("function");
    putHook("pre-commit");
    const laneA = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["clean-done"], flags: {} })).path;
    expect(fs.existsSync(path.join(laneA, ".karajan/hooks/pre-commit"))).toBe(true);
    expect((await worktreeCommand({ config: { projectDir: dir }, action: "done", args: ["clean-done"], flags: {}, deps: { stopBootstrap: async () => null } })).removed).toBe(true);
    const laneB = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["clean-prune"], flags: {} })).path;
    const pruneRes = await worktreeCommand({ config: { projectDir: dir }, action: "prune", args: [], flags: {}, deps: { processes: { cwds: new Set(), unseen: 0 } } });
    expect(pruneRes.removed.map((l) => l.slug)).toEqual(["clean-prune"]);
    expect(fs.existsSync(laneB)).toBe(false);
  });

  it("kj test and kj code throw in a lane without hooks before running any agent", async () => {
    const lane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["no-hooks"], flags: {} })).path;
    fs.rmSync(path.join(lane, ".karajan/hooks"), { recursive: true, force: true });
    const testDeps = { resolveCardContext, assertAgentsAvailable, createAgent, takeCard, resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn() };
    const cfg = { projectDir: lane, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } };
    await expect(testAuthorCommand({ config: cfg, logger, flags: { card: "HU-6214" }, deps: testDeps })).rejects.toThrow(/kj worktree hooks/);
    await expect(codeCommand({ task: "MARKER_TASK", config: cfg, logger, flags: { card: "HU-6214" } })).rejects.toThrow(/kj worktree hooks/);
    expect(createAgent).not.toHaveBeenCalled();
    expect(assertAgentsAvailable).not.toHaveBeenCalled();
    expect(takeCard).not.toHaveBeenCalled();
  });

  it("doctor check lane-hooks and kj check fail naming the lane and kj worktree hooks, and pass once hooks exist", async () => {
    expect(checkMod.getLaneHooksChecks).toBeTypeOf("function");
    const lane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["doc-lane"], flags: {} })).path;
    fs.rmSync(path.join(lane, ".karajan/hooks"), { recursive: true, force: true });
    const [chk] = checkMod.getLaneHooksChecks({ projectDir: lane });
    expect(chk.name).toBe("lane-hooks");
    const failed = await chk.detect();
    expect(failed).toMatchObject({ ok: false, severity: "fail" });
    expect(`${failed.detail} ${failed.fix ?? ""}`).toContain("doc-lane");
    expect(`${failed.detail} ${failed.fix ?? ""}`).toContain("kj worktree hooks");
    expect(doctorTest.buildChecks({ projectDir: lane }).some((c) => c.name === "lane-hooks")).toBe(true);
    expect(await checkCommand({ projectDir: lane, logger })).toBe(1);
    const out = [...logger.info.mock.calls, ...logger.warn.mock.calls].flat().join("\n");
    expect(out).toContain("doc-lane");
    expect(out).toContain("kj worktree hooks");
    putHook("pre-commit");
    await worktreeCommand({ config: { projectDir: lane }, action: "hooks", args: [], flags: {} });
    expect((await chk.detect()).ok).toBe(true);
  });
});
