// HU-6104 (issue #6104): agy serves Gemini and Claude models. A declared claude-*
// model reaches it, and cross-AI review compares the family of the effective model.
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgyAgent } from "../../src/agents/agy-agent.js";
import { BaseAgent } from "../../src/agents/base-agent.js";
import { ClaudeAgent, CLAUDE_DEFAULT_MODEL } from "../../src/agents/claude-agent.js";
import { CodexAgent } from "../../src/agents/codex-agent.js";
import { createAgent } from "../../src/agents/index.js";
import * as roleResolver from "../../src/config/role-resolver.js";
import { migrateAndAnnounce } from "../../src/config/retired-agents.js";
import { recommendModelsForHu } from "../../src/hu/model-router.js";
import { pickCrossReviewer, runOneShotReview } from "../../src/review/one-shot-review.js";
import { reviewerBackups, unknownFamilyOf } from "../../src/review/reviewer-backups.js";
import { loadVerdict } from "../../src/review/verdict-store.js";
import { buildAgentEnv } from "../../src/utils/role-env.js";
import { buildMockEnvironment } from "../support/infrastructure-mocks.js";

const CLAUDE = "claude-sonnet-5-5-high";
const DIFF = "diff --git a/x.js b/x.js\n+const ok = true;\n";
const QUOTA_ERROR = "ERROR: You've hit your usage limit.";
const APPROVED_JSON = JSON.stringify({
  approved: true,
  blocking_issues: [],
  non_blocking_suggestions: [],
  summary: "MARKER_HU6104_OK",
  confidence: 0.9,
});
const coderAgy = (model, reviewer = "claude", extra = {}) => ({
  roles: { coder: { provider: "agy", model }, reviewer: { provider: reviewer, ...extra } },
});
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));

describe("agy as a multi-model host", () => {
  it.each([CLAUDE, "gemini-helium-high"])("keeps %s for agy and passes --model on the CLI", async (model) => {
    const config = coderAgy(model);
    const { env, runner } = buildMockEnvironment();
    runner.enqueue({ exitCode: 0, stdout: JSON.stringify({ status: "SUCCESS", response: "MARKER_HU6104_AGY" }), stderr: "" });
    const agent = new AgyAgent("agy", config, { warn: vi.fn() }, env);

    await agent.runTask({ prompt: "build it", role: "coder" });
    const args = runner.lastCall?.args ?? [];

    expect(roleResolver.resolveRole(config, "coder").model).toBe(model);
    expect(new BaseAgent("agy", config, { warn: vi.fn() }).getRoleModel("coder")).toBe(model);
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe(model);
  });

  it("still drops a bare claude CLI alias, which is no agy model id", () => {
    const config = { roles: { start: { model: "haiku" } } };
    expect(new BaseAgent("agy", config, { warn: vi.fn() }).getRoleModel("start")).toBeNull();
  });

  it("still loses a provider prefix and gets no multi-provider credentials", () => {
    expect(roleResolver.resolveRole(coderAgy("google/gemini-helium-high"), "coder").model).toBe("gemini-helium-high");
    expect(buildAgentEnv({ AWS_SECRET_ACCESS_KEY: "x" }, { agent: "agy" })).toEqual({});
  });

  it("keeps a retired gemini role on agy's default, whatever the shared pin", () => {
    const config = { roles: { coder: { provider: "gemini" } }, coder_options: { model: CLAUDE } };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    migrateAndAnnounce(config);
    expect(roleResolver.resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
  });

  it("takes its family from the model, gemini when none is declared, and null when unknown", () => {
    expect(roleResolver.effectiveFamily?.("agy", CLAUDE)).toBe("claude");
    expect(roleResolver.effectiveFamily?.("agy")).toBe("gemini");
    expect(roleResolver.effectiveFamily?.("agy", "nebula-9")).toBeNull();
    expect(roleResolver.effectiveFamily?.("claude")).toBe("claude");
    expect(roleResolver.effectiveFamily?.("codex")).toBe("codex");
    expect(roleResolver.effectiveFamily?.("opencode")).toBeNull();
  });

  it.each([
    ["claude", false],
    ["codex", false],
    ["gemini", false],
    ["agy", false],
    ["opencode", true],
    ["aider", true],
    ["copilot", true],
    ["kimi", true],
  ])("classifies %s as multi-provider host: %s", (agent, expected) => {
    expect(roleResolver.isMultiProviderHost(agent)).toBe(expected);
  });

  it("keeps claude, codex and agy behaving as today when no model is declared", async () => {
    const claudeCfg = { roles: { coder: { provider: "claude" } } };
    const codexCfg = { roles: { coder: { provider: "codex" } } };
    const agyCfg = { roles: { coder: { provider: "agy" } } };

    const claudeEnv = buildMockEnvironment();
    const codexEnv = buildMockEnvironment();
    const agyEnv = buildMockEnvironment();
    agyEnv.runner.enqueue({ exitCode: 0, stdout: JSON.stringify({ status: "SUCCESS", response: "MARKER_HU6104_DEFAULT" }), stderr: "" });

    await new ClaudeAgent("claude", claudeCfg, { warn: vi.fn() }, claudeEnv.env).runTask({ prompt: "t", role: "coder" });
    await new CodexAgent("codex", codexCfg, { warn: vi.fn() }, codexEnv.env).runTask({ prompt: "t", role: "coder" });
    await new AgyAgent("agy", agyCfg, { warn: vi.fn() }, agyEnv.env).runTask({ prompt: "t", role: "coder" });

    const claudeArgs = claudeEnv.runner.lastCall?.args ?? [];
    expect(roleResolver.resolveRole(claudeCfg, "coder")).toEqual({ provider: "claude", model: null });
    expect(roleResolver.resolveRole(codexCfg, "coder")).toEqual({ provider: "codex", model: null });
    expect(roleResolver.resolveRole(agyCfg, "coder")).toEqual({ provider: "agy", model: null });
    expect(claudeArgs).toContain("--model");
    expect(claudeArgs[claudeArgs.indexOf("--model") + 1]).toBe(CLAUDE_DEFAULT_MODEL);
    expect(codexEnv.runner.lastCall?.args ?? []).not.toContain("--model");
    expect(agyEnv.runner.lastCall?.args ?? []).not.toContain("--model");
  });
});

describe("cross-AI review by model family", () => {
  let projectDir;

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6104-"));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  it("does not count a claude reviewer as cross for an agy coder on claude", async () => {
    const logger = { warn: vi.fn() };
    const picked = await pickCrossReviewer({ config: coderAgy(CLAUDE), hostAgent: "codex", logger, detectAgents: agentsUp("claude", "codex", "agy", "opencode") });
    expect(picked).toBe("agy");
    expect(logger.warn).toHaveBeenCalledWith("⚠ reviewer claude is also the claude family of the panel coder: kj uses agy so no agent reviews its own work");

    const fallbackLogger = { warn: vi.fn() };
    const fallbackPicked = await pickCrossReviewer({ config: coderAgy(CLAUDE), hostAgent: "codex", logger: fallbackLogger, detectAgents: agentsUp("claude", "codex", "opencode") });
    expect(fallbackPicked).toBe("opencode");
    expect(fallbackLogger.warn).toHaveBeenCalledWith("⚠ reviewer claude is also the claude family of the panel coder: kj uses opencode so no agent reviews its own work");
  });

  it.each(["gemini-helium-high", null])("keeps a claude reviewer for an agy coder on %s", async (model) => {
    expect(await pickCrossReviewer({ config: coderAgy(model), hostAgent: "codex" })).toBe("claude");
  });

  it("does not take a claude-family reviewer when the host is claude", async () => {
    const config = { roles: { coder: { provider: "codex" }, reviewer: { provider: "agy", model: CLAUDE } } };
    expect(await pickCrossReviewer({ config, hostAgent: "claude", detectAgents: agentsUp("claude", "codex", "agy") })).toBe("agy");
    expect(await pickCrossReviewer({ config, hostAgent: "claude", detectAgents: agentsUp("claude", "codex") })).toBeNull();
  });

  it("marks a backup of the coder's family and asks it last", () => {
    const config = coderAgy(CLAUDE, "codex", { fallback: { provider: "claude", fallback: { provider: "agy", model: "gemini-helium-high" } } });
    const links = [...reviewerBackups(config, { hostAgent: "codex", coder: "agy", coderModel: CLAUDE })];
    expect(links.map((l) => l.provider)).toEqual(["agy", "claude"]);
    expect(links[0].sameAi).toBeUndefined();
    expect(links[1].sameAi).toBe("claude is also the claude family of the panel coder");

    const sameAgyFamilyConfig = coderAgy(CLAUDE, "codex", { fallback: { provider: "agy", model: "claude-opus-5-5", fallback: { provider: "opencode" } } });
    const sameAgyFamilyLinks = [...reviewerBackups(sameAgyFamilyConfig, { hostAgent: "codex", coder: "agy", coderModel: CLAUDE })];
    expect(sameAgyFamilyLinks.map((l) => l.provider)).toEqual(["opencode", "agy"]);
    expect(sameAgyFamilyLinks[0].sameAi).toBeUndefined();
    expect(sameAgyFamilyLinks[1].sameAi).toMatch(/agy.*coder/i);

    const orderedConfig = coderAgy(CLAUDE, "codex", { fallback: { provider: "claude", fallback: { provider: "opencode" } } });
    const orderedLinks = [...reviewerBackups(orderedConfig, { hostAgent: "codex", coder: "agy", coderModel: CLAUDE })];
    expect(orderedLinks.map((l) => l.provider)).toEqual(["opencode", "claude"]);
    expect(orderedLinks[1].sameAi).toBe("claude is also the claude family of the panel coder");
  });

  it("judges a backup by its resolved model when its provider drops an incompatible declared model", () => {
    const config = {
      roles: {
        coder: { provider: "agy" },
        reviewer: { provider: "claude", fallback: { provider: "agy", model: "sonnet", fallback: { provider: "opencode" } } },
      },
    };
    const links = [...reviewerBackups(config, { hostAgent: "codex", coder: "agy", coderModel: null })];
    expect(links.map((l) => l.provider)).toEqual(["opencode", "agy"]);
    expect(links[0].sameAi).toBeUndefined();
    expect(links[1].sameAi).toBe("agy is also the panel coder");
  });

  it("marks the verdict as same AI in single-agent mode when a reviewer of the coder's family reviews", async () => {
    const singleAgentConfig = {
      panel: { single_agent: true },
      roles: { coder: { provider: "agy", model: CLAUDE }, reviewer: { provider: "claude" } },
    };
    const singleRecord = await runOneShotReview({
      diff: DIFF,
      task: "review",
      config: singleAgentConfig,
      logger: { info: vi.fn(), warn: vi.fn() },
      projectDir,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) }),
      detectAgents: agentsUp("claude", "codex", "agy"),
    });
    const storedSingle = await loadVerdict(projectDir, singleRecord.diffHash);

    expect(singleRecord).toMatchObject({ verdict: "approved", reviewer: "claude", same_ai: expect.stringMatching(/claude.*coder/i) });
    expect(storedSingle?.same_ai).toMatch(/claude.*coder/i);
  });

  it("marks the verdict as same AI when a backup of the coder's family reviews with no independent reviewer left", async () => {
    const backupConfig = coderAgy(CLAUDE, "codex", { fallback: { provider: "claude" } });
    const backupAgents = {
      codex: { reviewTask: vi.fn(async () => ({ ok: false, error: QUOTA_ERROR })) },
      claude: { reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) },
    };
    const backupRecord = await runOneShotReview({
      diff: `${DIFF}+const MARKER_HU6104_BACKUP = 1;\n`,
      task: "review",
      config: backupConfig,
      logger: { info: vi.fn(), warn: vi.fn() },
      projectDir,
      hostAgent: "opencode",
      createAgentFn: (who) => backupAgents[who],
      detectAgents: agentsUp("codex", "claude", "agy", "opencode"),
      candidateStatusFn: async () => [],
    });

    expect(backupRecord).toMatchObject({ verdict: "approved", reviewer: "claude", same_ai: expect.stringMatching(/claude.*coder/i) });
  });

  it("does not give an agy substitute reviewer the declared host-author reviewer's model", async () => {
    const seen = [];
    const hostAuthorConfig = {
      roles: { coder: { provider: "codex" }, reviewer: { provider: "claude", model: CLAUDE } },
      reviewer_options: { model: "claude-opus-5-5" },
    };
    const agyRecord = await runOneShotReview({
      diff: DIFF,
      task: "review",
      config: hostAuthorConfig,
      logger: { info: vi.fn(), warn: vi.fn() },
      projectDir,
      hostAgent: "claude",
      createAgentFn: (who, cfg) => {
        seen.push({
          who,
          roleModel: cfg?.roles?.reviewer?.model ?? null,
          legacyModel: cfg?.reviewer_options?.model ?? null,
          resolved: createAgent(who, cfg).getRoleModel("reviewer"),
        });
        return { reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) };
      },
      detectAgents: agentsUp("claude", "codex", "agy"),
      persist: false,
    });

    expect(agyRecord.reviewer).toBe("agy");
    expect(agyRecord).not.toHaveProperty("same_ai");
    expect(seen).toEqual([{ who: "agy", roleModel: null, legacyModel: null, resolved: null }]);
  });

  it("does not give an opencode substitute reviewer the declared coder-family reviewer's model", async () => {
    const opencodeSeen = [];
    const coderFamilyConfig = coderAgy(CLAUDE, "claude", { model: "claude-opus-5-5" });
    const opencodeRecord = await runOneShotReview({
      diff: DIFF,
      task: "review",
      config: coderFamilyConfig,
      logger: { info: vi.fn(), warn: vi.fn() },
      projectDir,
      hostAgent: "codex",
      createAgentFn: (who, cfg) => {
        opencodeSeen.push({
          who,
          roleModel: cfg?.roles?.reviewer?.model ?? null,
          resolved: createAgent(who, cfg).getRoleModel("reviewer"),
        });
        return { reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) };
      },
      detectAgents: agentsUp("claude", "codex", "opencode"),
      persist: false,
    });

    expect(opencodeRecord.reviewer).toBe("opencode");
    expect(opencodeRecord).not.toHaveProperty("same_ai");
    expect(opencodeSeen).toEqual([{ who: "opencode", roleModel: null, resolved: null }]);
  });

  it("recommends a reviewer of another family than an agy coder on claude", () => {
    expect(recommendModelsForHu({ complexity: "medium", coderProvider: "agy", config: coderAgy(CLAUDE) }).reviewer_provider).toBe("codex");
    expect(recommendModelsForHu({ complexity: "medium", coderProvider: "agy" }).reviewer_provider).toBe("claude");
  });

  it("accounts for tier and role models when recommending a cross-family reviewer for agy", () => {
    expect(
      recommendModelsForHu({
        complexity: "medium",
        coderProvider: "agy",
        config: { model_routing: { by_provider: { agy: { medium: CLAUDE } } } },
      }).reviewer_provider,
    ).toBe("codex");
    expect(
      recommendModelsForHu({
        complexity: "medium",
        coderProvider: "agy",
        config: {
          roles: { coder: { provider: "agy", model: "claude-opus-5-5" } },
          model_routing: { by_provider: { agy: { medium: "gemini-helium-high" } } },
        },
      }).reviewer_provider,
    ).toBe("codex");
    expect(
      recommendModelsForHu({
        complexity: "medium",
        coderProvider: "agy",
        config: {
          model_routing: { enabled: false, by_provider: { agy: { medium: CLAUDE } } },
        },
      }).reviewer_provider,
    ).toBe("claude");
  });

  it.each([
    ["fixed claude model", "codex", { fixed: { coder: CLAUDE } }],
    ["fixed claude model with routing disabled", "codex", { enabled: false, fixed: { coder: CLAUDE } }],
    ["fixed gemini model", "claude", { fixed: { coder: "gemini-helium-high" } }],
  ])("recommends a cross-family reviewer for agy (%s -> %s)", (_label, expected, model_routing) => {
    expect(recommendModelsForHu({ complexity: "medium", coderProvider: "agy", config: { model_routing } }).reviewer_provider).toBe(expected);
  });

  it.each([
    ["unknown reviewer without model", "opencode", { hostAgent: "claude", coder: "codex" }, "opencode"],
    ["unknown reviewer with custom model", "opencode", { hostAgent: "claude", coder: "codex", model: "local-custom" }, "opencode"],
    ["agy reviewer with unknown model", "agy", { hostAgent: "codex", coder: "claude", model: "nebula-9" }, "agy"],
    ["multi-provider reviewer with vendor-prefixed model", "opencode", { hostAgent: "claude", coder: "codex", model: "openai/o5" }, null],
    ["unknown host CLI family", "codex", { hostAgent: "opencode", coder: "claude" }, "opencode"],
    ["agy host CLI (defaults to gemini family)", "codex", { hostAgent: "agy", coder: "claude" }, null],
    ["missing host agent", "codex", { hostAgent: null, coder: "claude" }, null],
    ["unknown coder without model", "codex", { hostAgent: "claude", coder: "opencode" }, "opencode"],
    ["multi-provider coder with known model family", "codex", { hostAgent: "claude", coder: "opencode", coderModel: "gpt-5" }, null],
    ["all families known (agy reviewer on claude, agy coder on gemini)", "agy", { hostAgent: "codex", coder: "agy", model: CLAUDE, coderModel: "gemini-helium-high" }, null],
  ])("unknownFamilyOf(%s)", (_label, provider, ctx, expected) => {
    expect(unknownFamilyOf(provider, ctx)).toBe(expected);
  });

  it("marks the verdict and log when an agent's model family is unknown", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "opencode" } } };
    const record = await runOneShotReview({
      diff: DIFF,
      task: "review",
      config,
      logger,
      projectDir,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) }),
      detectAgents: agentsUp("claude", "codex", "opencode"),
      persist: false,
    });

    expect(record).toMatchObject({
      verdict: "approved",
      reviewer: "opencode",
      family_unknown: "kj cannot tell the model family of opencode",
    });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("family of opencode unknown, no proof of another AI"));
  });

  it("marks the verdict and does not count as cross-AI when an agy reviewer uses an unknown model", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "agy", model: "nebula-9" } } };
    const record = await runOneShotReview({
      diff: DIFF,
      task: "review",
      config,
      logger,
      projectDir,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON })) }),
      detectAgents: agentsUp("claude", "codex", "agy"),
      persist: false,
    });

    expect(record).toMatchObject({
      verdict: "approved",
      reviewer: "agy",
      family_unknown: "kj cannot tell the model family of agy",
    });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("family of agy unknown, no proof of another AI"));
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("cross-AI"));
  });
});
