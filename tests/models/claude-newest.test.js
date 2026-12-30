import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { agentDefaultModel, resolveModelForRole } from "../../src/utils/model-selector.js";
import { applyRunOverrides } from "../../src/config/overrides.js";
import { routeCoder } from "../../src/hu/coder-routing.js";
import { StartDecidorRole } from "../../src/start/start-decider-role.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/agents/resolve-bin.js", () => ({ resolveBin: vi.fn((name) => name) }));

const sourceFiles = async (dir) => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(async (entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? sourceFiles(path) : [path];
}))).flat();
const modelArg = (args) => args[args.indexOf("--model") + 1];

describe("HU-6328 Claude models", () => {
  it("exports the frozen newest model for each family without imports", async () => {
    
    const source = await readFile("src/models/claude-newest.js", "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    expect(CLAUDE_NEWEST).toEqual({ opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5" });
    expect(Object.isFrozen(CLAUDE_NEWEST)).toBe(true);
    expect(source).not.toMatch(/^\s*import\s/m);
  });

  it("names full Claude model ids in no other source file", async () => {
    const files = await sourceFiles("src");
    const matches = [];
    for (const file of files) {
      if (relative("src", file) === "models/claude-newest.js") continue;
      const source = (await readFile(file, "utf8")).replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1");
      if (/claude-(?:opus|sonnet|haiku)-\d+(?:-\d+)+/i.test(source)) matches.push(file);
    }
    expect(matches).toEqual([]);
  });

  it.each([["trivial", "haiku"], ["simple", "haiku"], ["medium", "sonnet"], ["complex", "opus"]])("resolves %s to the newest %s", async (level, family) => {
    
    expect(resolveModelForRole({ role: "coder", provider: "claude", level })).toBe(CLAUDE_NEWEST[family]);
  });

  it.each([["claude", CLAUDE_NEWEST.opus], ["codex", null], ["aider", null]])("returns the agent default for %s", (provider, expected) => {
    expect(agentDefaultModel(provider)).toBe(expected);
  });

  it.each([
    ["claude", undefined, CLAUDE_NEWEST.haiku],
    ["agy", undefined, null],
    ["claude", "haiku", "haiku"],
  ])("runs start on %s with its configured or default model", async (provider, model, expected) => {
    const createAgentFn = vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, output: '{"intent":"ASK_USER"}', usage: {} })) }));
    const role = new StartDecidorRole({
      config: { roles: { start: { provider, ...(model ? { model } : {}) } } },
      logger: createNoopLogger(),
      createAgentFn,
    });
    await role.execute({ assessment: "MARKER_ASSESSMENT_HU6328" });
    expect(createAgentFn).toHaveBeenCalled();
    expect(createAgentFn.mock.calls[0][1].roles.start.model ?? null).toBe(expected);
  });

  it("keeps the cheap Claude start decision on haiku when coder_options.model is declared", async () => {
    const createAgentFn = vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, output: '{"intent":"ASK_USER"}', usage: {} })) }));
    const role = new StartDecidorRole({
      config: { coder_options: { model: "opus" }, roles: { start: { provider: "claude" } } },
      logger: createNoopLogger(),
      createAgentFn,
    });
    await role.execute({ assessment: "MARKER_ASSESSMENT_HU6328" });
    expect(createAgentFn.mock.calls[0][1].roles.start.model).toBe(CLAUDE_NEWEST.haiku);
  });

  it("preserves a user-specified routing alias", () => {
    const config = { coder: "claude", model_routing: { by_provider: { claude: { trivial: "opus" } } } };
    expect(routeCoder({ tier: "trivial", attempt: 1, config }).model).toBe("opus");
  });

  it.each([["coder", "runTask"], ["reviewer", "reviewTask"], ["tester", "runTask"]])("uses the newest opus for an unconfigured %s", async (role, method) => {
    
    const { runCommand } = await import("../../src/utils/process.js");
    const { ClaudeAgent } = await import("../../src/agents/claude-agent.js");
    runCommand.mockReset().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    await new ClaudeAgent("claude", { roles: {} }, createNoopLogger())[method]({ prompt: "MARKER_PROMPT_HU6328", role });
    expect(modelArg(runCommand.mock.calls[0][1])).toBe(CLAUDE_NEWEST.opus);
  });

  it("passes the --coder-model alias unchanged to Claude", async () => {
    const { runCommand } = await import("../../src/utils/process.js");
    const { ClaudeAgent } = await import("../../src/agents/claude-agent.js");
    runCommand.mockReset().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const config = applyRunOverrides({ coder: "claude", roles: { coder: { provider: "claude" } } }, { coderModel: "opus" });
    await new ClaudeAgent("claude", config, createNoopLogger()).runTask({ prompt: "MARKER_PROMPT_HU6328", role: "coder" });
    expect(modelArg(runCommand.mock.calls[0][1])).toBe("opus");
  });

  it.each([
    ["coder", "runTask", { roles: { coder: { model: "opus" } } }],
    ["reviewer", "reviewTask", { roles: { reviewer: { model: "opus" } } }],
    ["coder", "runTask", { coder_options: { model: "opus" } }],
    ["reviewer", "reviewTask", { reviewer_options: { model: "opus" } }]
  ])("passes an explicitly configured %s alias unchanged", async (role, method, config) => {
    const { runCommand } = await import("../../src/utils/process.js");
    const { ClaudeAgent } = await import("../../src/agents/claude-agent.js");
    runCommand.mockReset().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    await new ClaudeAgent("claude", config, createNoopLogger())[method]({ prompt: "MARKER_PROMPT_HU6328", role });
    expect(modelArg(runCommand.mock.calls[0][1])).toBe("opus");
  });
});
