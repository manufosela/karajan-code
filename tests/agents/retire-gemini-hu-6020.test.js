import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAvailableAgents } from "../../src/agents/index.js";
import { QwenAgent } from "../../src/agents/qwen-agent.js";
import { KNOWN_AGENTS } from "../../src/utils/agent-detect.js";
import { loadConfig, resolveRole } from "../../src/config.js";
import { hardenCommand } from "../../src/commands/harden.js";
import { REVIEWER_CANDIDATES } from "../../src/review/reviewer-fallback.js";
import { buildMockEnvironment } from "../support/infrastructure-mocks.js";

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-retire-gemini-")); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe("HU-6020 Gemini CLI retirement", () => {
  it("lists and detects agy, without offering gemini", () => {
    for (const names of [getAvailableAgents().map(a => a.name), KNOWN_AGENTS.map(a => a.name), REVIEWER_CANDIDATES.map(a => a.name)]) {
      expect(names).toContain("agy");
      expect(names).not.toContain("gemini");
    }
  });

  it("migrates a role provider and fallback to agy defaults and identifies the retired keys once", async () => {
    vi.stubEnv("KJ_HOME", dir);
    writeFileSync(join(dir, "kj.config.yml"), "roles:\n  coder:\n    provider: gemini\n    model: gemini-old-model\n  reviewer:\n    provider: codex\n    fallback:\n      provider: gemini\n      model: gemini-old-model\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { config } = await loadConfig(dir);
    expect(resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
    expect(config.roles.reviewer.fallback).toMatchObject({ provider: "agy", model: null });
    const messages = [...warn.mock.calls, ...info.mock.calls].map(call => call.join(" ")).filter(s => /gemini/i.test(s));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/retir/i);
    expect(messages[0]).toContain("roles.coder.provider");
    expect(messages[0]).toContain("roles.reviewer.fallback.provider");
  });

  it("migrates chained fallbacks and legacy keys, reporting each key only once across loads", async () => {
    vi.resetModules();
    vi.stubEnv("KJ_HOME", dir);
    writeFileSync(join(dir, "kj.config.yml"), "coder: gemini\nreviewer: gemini\nroles:\n  solomon:\n    provider: codex\n    fallback:\n      provider: claude\n      fallback:\n        provider: gemini\n        model: gemini-old-model\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { loadConfig: loadFresh, resolveRole: resolveFresh } = await import("../../src/config.js");
    const first = await loadFresh(dir);
    const second = await loadFresh(dir);
    expect(resolveFresh(first.config, "coder").provider).toBe("agy");
    expect(resolveFresh(first.config, "reviewer").provider).toBe("agy");
    expect(first.config.roles.solomon.fallback.fallback).toMatchObject({ provider: "agy", model: null });
    expect(second.config.roles.solomon.fallback.fallback.provider).toBe("agy");
    const messages = [...warn.mock.calls, ...info.mock.calls].map(call => call.join(" ")).filter(s => /gemini/i.test(s));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("roles.solomon.fallback.fallback.provider");
    expect(messages[0]).toMatch(/\bcoder\b/);
    expect(messages[0]).toMatch(/\breviewer\b/);
  });

  it("does not announce retirement when no config key names gemini", async () => {
    vi.resetModules();
    vi.stubEnv("KJ_HOME", dir);
    writeFileSync(join(dir, "kj.config.yml"), "coder: claude\nreviewer: codex\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { loadConfig: loadFresh } = await import("../../src/config.js");
    const result = await loadFresh(dir);
    expect(result.config.coder).toBe("claude");
    expect([...warn.mock.calls, ...info.mock.calls].flat().join(" ")).not.toMatch(/gemini/i);
  });

  it("migrates legacy reviewer fallback and provider-qualified model, naming both keys", async () => {
    vi.resetModules();
    vi.stubEnv("KJ_HOME", dir);
    writeFileSync(join(dir, "kj.config.yml"), "reviewer_options:\n  fallback_reviewer: gemini\nroles:\n  reviewer:\n    model: gemini/pro\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { loadConfig: loadFresh, resolveRole: resolveFresh } = await import("../../src/config.js");
    const { config } = await loadFresh(dir);
    expect(config.reviewer_options.fallback_reviewer).toBe("agy");
    expect(resolveFresh(config, "reviewer")).toEqual({ provider: "agy", model: null });
    const messages = [...warn.mock.calls, ...info.mock.calls].map(call => call.join(" ")).filter(s => /gemini/i.test(s));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("reviewer_options.fallback_reviewer");
    expect(messages[0]).toContain("roles.reviewer.model");
  });

  it("keeps an explicit Gemini-family model on agy and its existing login path", () => {
    expect(resolveRole({ roles: { coder: { provider: "agy", model: "gemini-4-neon-high" } } }, "coder"))
      .toEqual({ provider: "agy", model: "gemini-4-neon-high" });
    expect(REVIEWER_CANDIDATES.find(a => a.name === "agy").authPaths).toContain(".gemini/antigravity-cli");
  });

  it("runs qwen through its own adapter with its existing stdin contract", async () => {
    const env = buildMockEnvironment();
    const run = vi.spyOn(env.runner, "run").mockResolvedValue({ exitCode: 0, stdout: "MARKER_QWEN_RESULT", stderr: "" });
    const agent = new QwenAgent("qwen", {}, {}, env);
    const result = await agent.reviewTask({ prompt: "MARKER_QWEN_PROMPT", role: "reviewer" });
    expect(Object.getPrototypeOf(QwenAgent.prototype).constructor.name).not.toBe("GeminiAgent");
    expect(run.mock.calls[0][0]).toMatch(/qwen/);
    expect(run.mock.calls[0][1]).toContain("--output-format");
    expect(run.mock.calls[0][2].input).toBe("MARKER_QWEN_PROMPT");
    expect(result.output).toBe("MARKER_QWEN_RESULT");
  });

  it.each([false, true])("harden leaves Gemini settings untouched (preexisting: %s)", async (preexisting) => {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const settings = join(dir, ".gemini", "settings.json");
    if (preexisting) {
      mkdirSync(join(dir, ".gemini"));
      writeFileSync(settings, '{"context":{"fileName":["MARKER_EXISTING"]}}\n');
    }
    await hardenCommand({ projectDir: dir, ci: false, config: false, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(true);
    expect(existsSync(settings)).toBe(preexisting);
    if (preexisting) expect(readFileSync(settings, "utf8")).toBe('{"context":{"fileName":["MARKER_EXISTING"]}}\n');
  });
});
