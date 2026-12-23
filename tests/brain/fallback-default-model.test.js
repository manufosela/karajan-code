import { describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { buildRoleFallbackChain, withRoleModel } from "../../src/brain/role-fallback-chain.js";
import { migrateAndAnnounce } from "../../src/config/retired-agents.js";

const makeConfig = (role, fallback = { provider: "agy" }) => ({
  [`${role}_options`]: { model: "google/gemini-2.5-pro" },
  roles: { [role]: { provider: "opencode", fallback } },
});

const build = (config, role) => {
  const agents = [];
  const chain = buildRoleFallbackChain({ config, role, createAgentFn: (provider, options, logger) => {
    const agent = createAgent(provider, options, logger);
    agents.push({ provider, agent });
    return agent;
  } });
  return { chain, agents };
};

describe("fallback links use their own model", () => {
  it("uses the agy default for a coder fallback without a model", () => {
    const { chain, agents } = build(makeConfig("coder"), "coder");
    expect(chain.provider).toBe("agy");
    expect(agents[0].agent.getRoleModel("coder")).toBeNull();
  });

  it("uses the agy default for a reviewer fallback without a model", () => {
    const { chain, agents } = build(makeConfig("reviewer"), "reviewer");
    expect(chain.provider).toBe("agy");
    expect(agents[0].agent.getRoleModel("reviewer")).toBeNull();
  });

  it("keeps an explicitly named fallback model", () => {
    const { chain, agents } = build(makeConfig("coder", { provider: "agy", model: "gemini-4-neon-high" }), "coder");
    expect(chain.model).toBe("gemini-4-neon-high");
    expect(agents[0].agent.getRoleModel("coder")).toBe("gemini-4-neon-high");
  });

  it("uses the primary provider default for the last link despite a shared pin", () => {
    const { chain, agents } = build(makeConfig("coder"), "coder");
    expect(chain.fallback.provider).toBe("opencode");
    expect(chain.fallback.fallback).toBeNull();
    expect(agents.at(-1).agent.getRoleModel("coder")).toBeNull();
  });

  it("uses the agy default after migrating a gemini fallback", () => {
    const config = makeConfig("coder", { provider: "gemini" });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { migrateAndAnnounce(config); } finally { warning.mockRestore(); }
    const { chain, agents } = build(config, "coder");
    expect(chain.provider).toBe("agy");
    expect(agents[0].agent.getRoleModel("coder")).toBeNull();
  });

  it("does not mutate the supplied config", () => {
    const config = makeConfig("coder");
    const original = structuredClone(config);
    withRoleModel(config, "coder", "agy", null);
    expect(config).toEqual(original);
  });
});
