// HU-5442: radarWithPins judges pins only against agents whose list was read, and an unreadable config is a note.
import { describe, expect, it } from "vitest";
import { radarWithPins } from "../../src/commands/models.js";
import { pinsOf } from "../../src/models/config-pins.js";

const raw = () => ({ agents: { codex: ["gpt-6.2-sol"], agy: [] }, proposals: [], retired: [], notes: ["agy: could not list its models (not found)"] });

describe("radarWithPins (HU-5442)", () => {
  it("passes only the agents with no note to the pin check", async () => {
    let seen;
    await radarWithPins({ radar: raw, pins: async (offered) => { seen = offered; return []; } });
    expect(seen).toEqual({ codex: ["gpt-6.2-sol"] });
  });

  it("turns a config that cannot be read into a note instead of failing", async () => {
    const result = await radarWithPins({ radar: raw, pins: async () => { throw new Error("Invalid YAML in /x/kj.config.yml:\n  bad"); } });
    expect(result.retired).toEqual([]);
    expect(result.notes).toContain("config: could not read its pinned models (Invalid YAML in /x/kj.config.yml:)");
  });
});

it("pinsOf drops a role pin's provider prefix, as the agent receives it (HU-5442)", () => {
  expect(pinsOf({ roles: { coder: { model: "codex/gpt-6.2-sol" }, reviewer: { model: "gpt-6.1-terra" } } }))
    .toEqual([{ role: "coder", model: "gpt-6.2-sol" }, { role: "reviewer", model: "gpt-6.1-terra" }]);
});
