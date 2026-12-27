// HU-6163: unit tests for src/config/model-family.js and src/config/same-ai.js exports.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { agentFamily, effectiveFamily, isModelCompatible, isMultiProviderHost, modelFamily } from "../../src/config/model-family.js";
import { agentProvenFamily, provenFamily, repeatedAi, runningFamily, sameCli, twoFamilies } from "../../src/config/same-ai.js";

const CLAUDE_PIN = "claude-sonnet-5-5";
const GEMINI_PIN = "gemini-3-pro";

let karajanHome;
beforeEach(() => {
  karajanHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-fam-same-ai-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

describe("src/config/model-family.js exports (HU-6163)", () => {
  it.each([
    ["claude-sonnet-5-5", "claude"],
    ["Sonnet", "claude"],
    ["opus", "claude"],
    ["HAIKU", "claude"],
    ["gpt-5.4", "codex"],
    ["o3-mini", "codex"],
    ["o4-mini", "codex"],
    ["codex-mini", "codex"],
    ["gemini-3-pro", "gemini"],
    ["flash-lite", "gemini"],
    ["anthropic/custom", "claude"],
    ["openai/o5", "codex"],
    ["google/bison", "gemini"],
    ["nebula-9", null],
    ["custom/local", null],
  ])("modelFamily(%j) -> %j", (model, expected) => {
    expect(modelFamily(model)).toBe(expected);
  });

  it.each([
    ["claude", "claude"],
    ["codex", "codex"],
    ["gemini", "gemini"],
    ["agy", null],
    ["opencode", null],
    ["aider", null],
    ["copilot", null],
    [undefined, null],
  ])("agentFamily(%j) -> %j", (agent, expected) => {
    expect(agentFamily(agent)).toBe(expected);
  });

  it("classifies multi-provider hosts, effectiveFamily and compatibility", () => {
    expect(isMultiProviderHost("opencode")).toBe(true);
    expect(isMultiProviderHost("agy")).toBe(false);
    expect(isMultiProviderHost("claude")).toBe(false);
    expect(effectiveFamily("claude")).toBe("claude");
    expect(effectiveFamily("agy")).toBe("gemini");
    expect(effectiveFamily("agy", CLAUDE_PIN)).toBe("claude");
    expect(effectiveFamily("agy", "nebula-9")).toBeNull();
    expect(effectiveFamily("opencode")).toBeNull();
    expect(isModelCompatible("agy", "sonnet")).toBe(false);
    expect(isModelCompatible("agy", CLAUDE_PIN)).toBe(true);
    expect(isModelCompatible("claude", GEMINI_PIN)).toBe(false);
  });
});

describe("src/config/same-ai.js exports (HU-6163)", () => {
  it.each([
    ["gemini", "claude", true],
    ["claude", "claude", false],
    [null, "claude", false],
    ["gemini", null, false],
    [null, null, false],
  ])("twoFamilies(%j, %j) -> %s", (a, b, expected) => {
    expect(twoFamilies(a, b)).toBe(expected);
  });

  it("computes provenFamily and runningFamily across alive, dead and bare-alias pins", () => {
    expect(provenFamily("claude", null)).toBe("claude");
    expect(provenFamily("agy", null)).toBeNull();
    expect(provenFamily("agy", CLAUDE_PIN)).toBe("claude");
    expect(provenFamily("agy", "sonnet")).toBeNull();
    expect(provenFamily("agy", "nebula-9")).toBeNull();
    expect(provenFamily("opencode", "openai/o5")).toBe("codex");
    expect(runningFamily("agy", CLAUDE_PIN)).toBe("claude");
    expect(runningFamily("agy", "sonnet")).toBe("gemini");

    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    expect(provenFamily("agy", CLAUDE_PIN)).toBeNull();
    expect(runningFamily("agy", CLAUDE_PIN)).toBe("gemini");
  });

  it.each([
    ["different CLIs", "agy", CLAUDE_PIN, { provider: "claude", model: null }, false, false],
    ["same CLI without declared models", "claude", null, { provider: "claude", model: null }, false, true],
    ["same multi-model CLI without declared models", "agy", null, { provider: "agy", model: null }, false, true],
    ["same CLI on two known different families", "agy", CLAUDE_PIN, { provider: "agy", model: GEMINI_PIN }, false, false],
    ["same CLI on claude pin vs default gemini", "agy", CLAUDE_PIN, { provider: "agy", model: null }, false, false],
    ["same CLI on same gemini family", "agy", "gemini-2.5-pro", { provider: "agy", model: GEMINI_PIN }, false, true],
    ["same CLI when one family is unknown", "agy", "nebula-9", { provider: "agy", model: GEMINI_PIN }, false, true],
    ["same CLI when dead claude pin falls back to gemini", "agy", CLAUDE_PIN, { provider: "agy", model: GEMINI_PIN }, true, true],
  ])("sameCli (%s)", (_label, provider, model, agent, dead, expected) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    expect(sameCli(provider, model, agent)).toBe(expected);
  });

  it("repeatedAi identifies shared family across CLIs, same CLI fallback and order", () => {
    const coderClaude = [{ provider: "claude", model: null, as: "coder" }];
    expect(repeatedAi("agy", CLAUDE_PIN, coderClaude)).toBe("claude family of the coder");
    expect(repeatedAi("claude", null, [{ provider: "agy", model: CLAUDE_PIN, as: "coder" }])).toBe("claude family of the coder");
    expect(repeatedAi("claude", null, coderClaude)).toBe("coder");
    expect(repeatedAi("agy", "gemini-2.5-pro", [{ provider: "agy", model: GEMINI_PIN, as: "coder" }])).toBe("gemini family of the coder");
    expect(repeatedAi("agy", null, [{ provider: "agy", model: null, as: "coder" }])).toBe("coder");
    expect(repeatedAi("agy", CLAUDE_PIN, [{ provider: "agy", model: GEMINI_PIN, as: "coder" }])).toBeNull();
    expect(repeatedAi("agy", CLAUDE_PIN, [
      { provider: "codex", model: null, as: "reviewer" },
      { provider: "claude", model: null, as: "host" },
    ])).toBe("claude family of the host");

    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    expect(repeatedAi("agy", CLAUDE_PIN, coderClaude)).toBeNull();
  });

  it("agentProvenFamily judges recorded runs by the model they ran, even if retired since", () => {
    expect(agentProvenFamily({ provider: "claude", model: null })).toBe("claude");
    expect(agentProvenFamily({ provider: "agy", model: CLAUDE_PIN })).toBe("claude");
    expect(agentProvenFamily({ provider: "agy", model: null, ran: true })).toBeNull();
    expect(agentProvenFamily({ provider: "agy", model: "nebula-9", ran: true })).toBeNull();

    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    expect(agentProvenFamily({ provider: "agy", model: CLAUDE_PIN })).toBeNull();
    expect(agentProvenFamily({ provider: "agy", model: CLAUDE_PIN, ran: true })).toBe("claude");
    expect(sameCli("agy", GEMINI_PIN, { provider: "agy", model: CLAUDE_PIN, ran: true })).toBe(false);
    expect(repeatedAi("claude", null, [{ provider: "agy", model: CLAUDE_PIN, as: "coder", ran: true }])).toBe("claude family of the coder");
  });
});
