// HU-5327: the tests of a card are written by the tester, by default Solomon's agent, never the coder.
import { describe, expect, it } from "vitest";
import { resolveRole, resolveTester, validateConfig } from "../../src/config/role-resolver.js";

const config = (roles) => ({ coder: "claude", roles: { coder: { provider: "claude" }, ...roles } });

describe("resolveTester", () => {
  it("takes roles.tester when declared, else Solomon's agent and model", () => {
    expect(resolveTester(config({ tester: { provider: "codex", model: "gpt-5" }, solomon: { provider: "agy" } }))).toEqual({ provider: "codex", model: "gpt-5", source: "tester" });
    expect(resolveTester(config({ solomon: { provider: "agy", model: "gemini-3-pro" } }))).toEqual({ provider: "agy", model: "gemini-3-pro", source: "solomon" });
  });

  it("refuses a tester equal to the coder or none at all; the tester no longer inherits the coder", () => {
    expect(resolveTester(config({ tester: { provider: "claude" } }))).toMatchObject({ provider: null, refused: expect.stringMatching(/coder/) });
    expect(resolveTester({ roles: {} })).toMatchObject({ provider: null, refused: expect.stringMatching(/no agent/) });
    expect(resolveRole(config({}), "tester").provider).toBeNull();
  });
});

describe("resolveRole(config, \"tester\") is resolveTester (one source of truth)", () => {
  it.each([
    ["an explicit tester", { tester: { provider: "codex", model: "gpt-5" } }],
    ["the Solomon fallback", { solomon: { provider: "agy", model: "gemini-3-pro" } }],
    ["a refused tester equal to the coder", { tester: { provider: "claude" } }],
  ])("%s", (_label, roles) => {
    expect(resolveRole(config(roles), "tester")).toEqual(resolveTester(config(roles)));
  });
});

describe("a refused tester does not break the run/preflight validation", () => {
  const runConfig = (roles) => ({ ...config(roles), review_mode: "standard", development: { methodology: "tdd" }, pipeline: { reviewer: { enabled: false }, tester: { enabled: true } } });

  it("validateConfig(run) passes with the tester enabled and refused (enforced by kj test, HU-5329)", () => {
    expect(resolveTester(runConfig({})).refused).toMatch(/coder's agent/);
    expect(() => validateConfig(runConfig({}))).not.toThrow();
    expect(() => validateConfig(runConfig({}), "run")).not.toThrow();
  });
});
