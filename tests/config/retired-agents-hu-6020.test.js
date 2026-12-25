import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("migrateAndAnnounce", () => {
  it("keeps defaults and inherited roles isolated across project loads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-retired-load-"));
    try {
      const home = join(dir, "home");
      const first = join(dir, "first");
      const second = join(dir, "second");
      for (const project of [first, second]) mkdirSync(join(project, ".karajan"), { recursive: true });
      mkdirSync(home);
      writeFileSync(join(home, "kj.config.yml"), "{}\n");
      writeFileSync(join(first, ".karajan", "kj.config.yml"), "coder: claude\ncoder_options:\n  model: custom\nroles:\n  coder:\n    model: gemini/pro\n");
      writeFileSync(join(second, ".karajan", "kj.config.yml"), "coder: codex\n");
      vi.resetModules();
      vi.stubEnv("KJ_HOME", home);
      vi.stubEnv("CI", "true");
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { DEFAULTS } = await import("../../src/config/defaults.js");
      const original = structuredClone(DEFAULTS);
      const { loadConfig, resolveRole } = await import("../../src/config.js");

      await loadConfig(first);
      const { config } = await loadConfig(second);

      for (const role of ["planner", "solomon", "audit"]) {
        expect.soft(resolveRole(config, role).provider, role).toBe("codex");
      }
      expect.soft(DEFAULTS).toEqual(original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates providers and nested fallbacks to agy defaults and names their keys", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: {
      coder: { provider: "gemini", model: "MARKER_OLD_MODEL" },
      reviewer: { provider: "codex", fallback: { provider: "gemini", model: "MARKER_FALLBACK_MODEL" } },
    } };

    migrateAndAnnounce(config);

    expect(config.roles.coder).toMatchObject({ provider: "agy", model: null });
    expect(config.roles.reviewer.fallback).toMatchObject({ provider: "agy", model: null });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/gemini.*retired/i);
    expect(warn.mock.calls[0][0]).toContain("roles.coder.provider");
    expect(warn.mock.calls[0][0]).toContain("roles.reviewer.fallback.provider");
  });

  it("announces each retired key once across separate configurations", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = { roles: { coder: { provider: "gemini" } } };
    const second = { roles: { coder: { provider: "gemini" }, reviewer: { fallback: { provider: "gemini" } } } };

    migrateAndAnnounce(first);
    migrateAndAnnounce(second);
    migrateAndAnnounce({ roles: { reviewer: { fallback: { provider: "gemini" } } } });

    expect(second.roles.coder.provider).toBe("agy");
    expect(second.roles.reviewer.fallback.provider).toBe("agy");
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain("roles.coder.provider");
    expect(warn.mock.calls[1][0]).toContain("roles.reviewer.fallback.provider");
    expect(warn.mock.calls[1][0]).not.toContain("roles.coder.provider");
  });

  it("preserves agy's Gemini model and does not announce a retirement", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "agy", model: "gemini-4-neon-high" } } };

    migrateAndAnnounce(config);

    expect(config.roles.coder).toEqual({ provider: "agy", model: "gemini-4-neon-high" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps the shared coder model for a Claude planner when the coder migrates", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, planner: { provider: "claude" } }, coder_options: { model: "opus" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "claude", model: "opus" });
  });

  it.each([
    ["explicit coder provider", { roles: { coder: { provider: "gemini" }, planner: { provider: "agy" } }, coder_options: { model: "gemini-2.5-pro" } }],
    ["legacy coder provider", { coder: "gemini", roles: { planner: { provider: "agy" } }, coder_options: { model: "gemini-2.5-pro" } }],
  ])("keeps the shared model for an explicit agy planner with %s", async (_label, config) => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "agy", model: "gemini-2.5-pro" });
  });

  it("preserves an explicit agy planner model when the coder migrates", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, planner: { provider: "agy", model: "gemini-4-neon-high" } }, coder_options: { model: "gemini-2.5-pro" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "agy", model: "gemini-4-neon-high" });
  });

  it("does not give the shared coder model to an opencode tester", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, tester: { provider: "opencode" } }, coder_options: { model: "gemini-2.5-pro" } };

    migrateAndAnnounce(config);

    expect(await resolveRole(config, "tester")).toEqual({ provider: "opencode", model: null, source: "tester" });
  });

  it("does not pin a Gemini model to a Claude planner", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, planner: { provider: "claude" } }, coder_options: { model: "gemini-2.5-pro" } };

    migrateAndAnnounce(config);

    expect(config.roles.planner.model ?? null).toBeNull();
  });

  it("keeps the shared model for an opencode planner", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, planner: { provider: "opencode" } }, coder_options: { model: "gemini-2.5-pro" } };

    migrateAndAnnounce(config);

    expect(await resolveRole(config, "planner")).toEqual({ provider: "opencode", model: "gemini-2.5-pro" });
  });

  it("uses the agy default for a planner inheriting the retired coder provider", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { coder: { provider: "gemini" }, planner: {} }, coder_options: { model: "gemini-2.5-pro" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "agy", model: null });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "agy", model: null });
  });

  it("drops the legacy reviewer pin so a migrated reviewer runs agy's default", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { roles: { reviewer: { provider: "gemini" } }, reviewer_options: { model: "gpt-6.1-terra" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "reviewer")).toEqual({ provider: "agy", model: null });
    // HU-6104: agy takes any model, so a pin left in place would reach it.
    expect(config.reviewer_options.model).toBeNull();
  });

  it("respects a qualified coder model and preserves the shared Claude model", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { coder: "gemini", roles: { coder: { model: "claude/sonnet" }, planner: { provider: "claude" } }, coder_options: { model: "opus" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "claude", model: "sonnet" });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "claude", model: "opus" });
  });

  it("keeps a qualified coder model while the inherited Gemini planner uses agy defaults", async () => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = { coder: "gemini", roles: { coder: { model: "claude/sonnet" }, planner: {} }, coder_options: { model: "gemini-2.5-pro" } };

    await migrateAndAnnounce(config);

    expect(await resolveRole(config, "coder")).toEqual({ provider: "claude", model: "sonnet" });
    expect(await resolveRole(config, "planner")).toEqual({ provider: "agy", model: null });
  });

  it.each([
    ["coder provider", { roles: { coder: { provider: "gemini" } }, coder_options: { model: "gemini-2.5-pro" } }, "coder"],
    ["legacy coder", { coder: "gemini", roles: { coder: {} }, coder_options: { model: "gemini-2.5-pro" } }, "coder"],
    ["reviewer provider", { roles: { reviewer: { provider: "gemini" } }, reviewer_options: { model: "gemini-2.5-pro" } }, "reviewer"],
    ["legacy reviewer", { reviewer: "gemini", roles: { reviewer: {} }, reviewer_options: { model: "gemini-2.5-pro" } }, "reviewer"],
  ])("uses agy's default model for %s despite legacy options", async (_label, config, role) => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await migrateAndAnnounce(config);
    const resolved = await resolveRole(config, role);

    expect(resolved).toEqual({ provider: "agy", model: null });
  });

  it.each([
    ["coder fallback", { roles: { coder: { provider: "claude", fallback: { provider: "gemini" } } }, coder_options: { model: "opus" } }, "coder", "claude", "opus"],
    ["another role", { roles: { coder: { provider: "claude" }, reviewer: { provider: "gemini" } }, coder_options: { model: "opus" } }, "coder", "claude", "opus"],
    ["overridden legacy coder", { coder: "gemini", roles: { coder: { provider: "claude" } }, coder_options: { model: "opus" } }, "coder", "claude", "opus"],
    ["reviewer fallback", { roles: { reviewer: { provider: "codex", fallback: { provider: "gemini" } } }, reviewer_options: { model: "gpt-6.1-terra" } }, "reviewer", "codex", "gpt-6.1-terra"],
  ])("preserves the active role model when Gemini names only %s", async (_label, config, role, provider, model) => {
    const { migrateAndAnnounce } = await import("../../src/config/retired-agents.js");
    const { resolveRole } = await import("../../src/config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await migrateAndAnnounce(config);
    const resolved = await resolveRole(config, role);

    expect(resolved).toEqual({ provider, model });
  });
});
