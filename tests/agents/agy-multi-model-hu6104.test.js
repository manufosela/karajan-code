// HU-6104 (issue #6104): agy serves Gemini and Claude models. A declared claude-*
// model reaches it, and cross-AI review compares the family of the effective model.
import { describe, it, expect, vi } from "vitest";
import { BaseAgent } from "../../src/agents/base-agent.js";
import { effectiveFamily, resolveRole } from "../../src/config/role-resolver.js";
import { migrateAndAnnounce } from "../../src/config/retired-agents.js";
import { recommendModelsForHu } from "../../src/hu/model-router.js";
import { pickCrossReviewer } from "../../src/review/one-shot-review.js";
import { reviewerBackups } from "../../src/review/reviewer-backups.js";
import { buildAgentEnv } from "../../src/utils/role-env.js";

const CLAUDE = "claude-sonnet-5-5-high";
const coderAgy = (model, reviewer = "claude", extra = {}) => ({
  roles: { coder: { provider: "agy", model }, reviewer: { provider: reviewer, ...extra } },
});
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));

describe("agy as a multi-model host", () => {
  it.each([CLAUDE, "gemini-helium-high"])("keeps %s for agy", (model) => {
    const config = coderAgy(model);
    expect(resolveRole(config, "coder").model).toBe(model);
    expect(new BaseAgent("agy", config, { warn: vi.fn() }).getRoleModel("coder")).toBe(model);
  });

  it("still drops a bare claude CLI alias, which is no agy model id", () => {
    const config = { roles: { start: { model: "haiku" } } };
    expect(new BaseAgent("agy", config, { warn: vi.fn() }).getRoleModel("start")).toBeNull();
  });

  it("still loses a provider prefix and gets no multi-provider credentials", () => {
    expect(resolveRole(coderAgy("google/gemini-helium-high"), "coder").model).toBe("gemini-helium-high");
    expect(buildAgentEnv({ AWS_SECRET_ACCESS_KEY: "x" }, { agent: "agy" })).toEqual({});
  });

  it("keeps a retired gemini role on agy's default, whatever the shared pin", () => {
    const config = { roles: { coder: { provider: "gemini" } }, coder_options: { model: CLAUDE } };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    migrateAndAnnounce(config);
    expect(resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
  });

  it("takes its family from the model, and gemini when none is declared", () => {
    expect(effectiveFamily("agy", CLAUDE)).toBe("claude");
    expect(effectiveFamily("agy")).toBe("gemini");
    expect(effectiveFamily("claude")).toBe("claude");
    expect(effectiveFamily("opencode")).toBeNull();
  });
});

describe("cross-AI review by model family", () => {
  it("does not count a claude reviewer as cross for an agy coder on claude", async () => {
    const logger = { warn: vi.fn() };
    const picked = await pickCrossReviewer({ config: coderAgy(CLAUDE), hostAgent: "codex", logger, detectAgents: agentsUp("claude", "codex", "agy", "opencode") });
    expect(picked).toBe("opencode");
    expect(logger.warn).toHaveBeenCalledWith("⚠ reviewer claude is also the claude family of the panel coder: kj uses opencode so no agent reviews its own work");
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
    expect(links.map((l) => l.provider)).toEqual(["claude", "agy"]);
    expect(links[0].sameAi).toBe("claude is also the claude family of the panel coder");
  });

  it("recommends a reviewer of another family than an agy coder on claude", () => {
    expect(recommendModelsForHu({ complexity: "medium", coderProvider: "agy", config: coderAgy(CLAUDE) }).reviewer_provider).toBe("codex");
    expect(recommendModelsForHu({ complexity: "medium", coderProvider: "agy" }).reviewer_provider).toBe("claude");
  });
});
