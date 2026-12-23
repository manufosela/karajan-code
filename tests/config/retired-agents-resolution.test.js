import { describe, expect, it, vi } from "vitest";
import { CODER_INHERITED_ROLES, resolveRole } from "../../src/config/role-resolver.js";
import { migrateAndAnnounce } from "../../src/config/retired-agents.js";

const coders = [
  { roles: { coder: { provider: "gemini" } } },
  { coder: "gemini" },
  { coder: "claude", roles: { coder: { model: "gemini/pro" } } },
  { coder: "gemini", roles: { coder: { model: "claude/sonnet" } } },
  { roles: { coder: { provider: "claude", fallback: { provider: "gemini" } } } },
  { roles: { coder: { provider: "codex" } } },
  { roles: { coder: { provider: "opencode" } } },
  { coder: "codex" },
];
const planners = [undefined, {}, { provider: "claude" }, { provider: "opencode" }, { provider: "agy" },
  { provider: "gemini" }, { model: "gemini/pro" }, { model: "gemini-2.5-pro" }];
const pins = ["gemini-2.5-pro", "opus", "custom"];
const reviewers = [
  { roles: { reviewer: { provider: "codex" } } },
  { roles: { reviewer: { provider: "gemini" } } },
  { reviewer: "gemini" },
  { roles: { reviewer: { provider: "codex", fallback: { provider: "gemini" } } } },
  { roles: { reviewer: { model: "gemini/pro" } } },
];
const cases = coders.flatMap((coder, c) => planners.flatMap((planner, p) => pins.flatMap((pin) =>
  reviewers.flatMap((reviewer, r) => ["gemini-2.5-pro", "gpt-6.1-terra"].map((reviewerPin) => ({
  name: `coder ${c}, planner ${p}, pin ${pin}, reviewer ${r}, pin ${reviewerPin}`,
  config: {
    ...structuredClone(coder),
    ...structuredClone(reviewer),
    coder_options: { model: pin },
    reviewer_options: { model: reviewerPin },
    roles: { ...structuredClone(coder.roles ?? {}), ...structuredClone(reviewer.roles ?? {}),
      ...(planner === undefined ? {} : { planner: structuredClone(planner) }) },
  },
}))))));

describe("retired agent migration preserves inherited role resolution", () => {
  it.each(cases)("preserves the contract for $name", ({ config }) => {
    const roles = ["coder", "reviewer", ...CODER_INHERITED_ROLES];
    const before = Object.fromEntries(roles.map((role) => [role, resolveRole(config, role)]));
    const migrated = structuredClone(config);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { migrateAndAnnounce(migrated); } finally { warning.mockRestore(); }
    for (const role of roles) {
      const previous = before[role];
      if (previous.provider === "gemini") {
        expect(resolveRole(migrated, role), role).toEqual({ provider: "agy", model: null });
      } else if (previous.provider !== null) {
        expect(resolveRole(migrated, role), role).toEqual(previous);
      }
    }
  });

  it("keeps the legacy coder's custom pin for an absent planner", () => {
    const config = { coder: "claude", coder_options: { model: "custom" }, roles: { coder: { model: "gemini/pro" } } };
    migrateAndAnnounce(config);
    expect(resolveRole(config, "planner")).toEqual({ provider: "claude", model: "custom" });
  });

  it("leaves a config with no retired agent deeply unchanged", () => {
    const config = { coder: "claude", coder_options: { model: "custom" }, roles: { planner: { provider: "agy", model: "gemini-4-neon-high" } } };
    const original = structuredClone(config);
    migrateAndAnnounce(config);
    expect(config).toEqual(original);
  });
});
