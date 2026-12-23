import { describe, expect, it, vi } from "vitest";
import { resolveRole } from "../../src/config/role-resolver.js";
import { migrateAndAnnounce } from "../../src/config/retired-agents.js";

describe("qualified role models", () => {
  it.each([
    ["opencode", "google/gemini-2.5-pro"],
    ["opencode", "helmcode/deepseek-v4.1-flash-1214"],
    ["aider", "anthropic/claude-sonnet"],
  ])("preserves %s model %s when the role declares its provider", (provider, model) => {
    const config = { roles: { audit: { provider, model } } };
    expect(resolveRole(config, "audit")).toEqual({ provider, model });
  });

  it("strips a prefix matching the declared provider", () => {
    const config = { roles: { audit: { provider: "codex", model: "codex/gpt-6.2-sol" } } };
    expect(resolveRole(config, "audit")).toEqual({ provider: "codex", model: "gpt-6.2-sol" });
  });

  it("strips the vendor prefix for a single-vendor agent", () => {
    const config = { roles: { audit: { provider: "claude", model: "anthropic/claude-sonnet-5-5" } } };
    expect(resolveRole(config, "audit")).toEqual({ provider: "claude", model: "claude-sonnet-5-5" });
  });

  it("infers the provider from a qualified model when none is declared", () => {
    const config = { roles: { audit: { model: "codex/gpt-6.2-sol" } } };
    expect(resolveRole(config, "audit")).toEqual({ provider: "codex", model: "gpt-6.2-sol" });
  });

  it("preserves an inherited vendor-qualified model across Gemini migration", () => {
    const config = {
      roles: { coder: { provider: "gemini" }, audit: { provider: "opencode" } },
      coder_options: { model: "google/gemini-2.5-pro" },
    };
    const expected = { provider: "opencode", model: "google/gemini-2.5-pro" };
    const before = resolveRole(config, "audit");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      migrateAndAnnounce(config);
    } finally {
      warning.mockRestore();
    }
    expect(before).toEqual(expected);
    expect(resolveRole(config, "audit")).toEqual(expected);
  });
});
