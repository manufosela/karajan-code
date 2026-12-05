// HU-5436: modelsCommand weighs whatever radar result it gets, so an injected raw radar (no usage
// figures yet) still prints its proposals in text mode instead of throwing.
import { describe, expect, it } from "vitest";
import { formatRadar, modelsCommand } from "../../src/commands/models.js";
import { TRIAL } from "../../src/models/usage-figures.js";

const rawRadar = () => ({ agents: { codex: ["gpt-6.2-terra"] }, proposals: [{ agent: "codex", role: "coder", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }], retired: [], notes: [] });
const call = { provider: "codex", role: "coder", model: "gpt-6.1-terra", tokensIn: 600, tokensOut: 200, durationMs: 4000 };

describe("modelsCommand with an injected radar (HU-5436)", () => {
  it("weighs a raw radar result with the injected usage record before printing it as text", () => {
    let text = "";
    modelsCommand({ radar: rawRadar, readCalls: () => [call], out: { write: (chunk) => { text += chunk; } } });
    expect(text).toContain(`codex coder: gpt-6.1-terra -> gpt-6.2-terra (gpt-6.1-terra: 1 call, 800 tokens, 4.0 s; gpt-6.2-terra: no record); ${TRIAL}`);
  });

  it("ends the proposal line at the figures when the proposed model already has a record", () => {
    let text = "";
    modelsCommand({ radar: rawRadar, readCalls: () => [call, { ...call, model: "gpt-6.2-terra" }], out: { write: (chunk) => { text += chunk; } } });
    expect(text).toContain("gpt-6.2-terra: 1 call, 800 tokens, 4.0 s)\n");
  });
});

describe("formatRadar section order (HU-5442)", () => {
  const empty = { agents: { codex: ["gpt-6.2-terra"] }, proposals: [], retired: [], notes: [] };
  const sections = ["codex", "  gpt-6.2-terra", "Proposals (never applied by kj)", "  none", "Retired (no longer offered by the CLI)", "  none"];

  it("prints agents, proposals and retired in order and leaves out an empty Notes section", () => {
    expect(formatRadar(empty)).toBe(`${sections.join("\n")}\n`);
  });

  it("appends the Notes section last when there are notes", () => {
    expect(formatRadar({ ...empty, notes: ["agy: not installed"] })).toBe(`${[...sections, "Notes", "  agy: not installed"].join("\n")}\n`);
  });
});
