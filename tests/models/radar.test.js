import { describe, expect, it } from "vitest";
import { modelRadar } from "../../src/models/radar.js";
const tables = [{ codex: { medium: "gpt-6.2-terra" } }];
describe("modelRadar (HU-5415)", () => {
  it("compares versions numerically (6.10 > 6.2) and a failing CLI gives an empty list and a note", () => {
    const r = modelRadar({ tables, readers: { codex: () => ["gpt-6.2-terra", "gpt-6.10-terra", "gpt-6.9-terra"], agy: () => { throw new Error("agy: not found"); } } });
    expect([r.proposals, r.agents.agy, r.notes]).toEqual([[{ agent: "codex", current: "gpt-6.2-terra", proposed: "gpt-6.10-terra" }], [], [expect.stringContaining("agy")]]);
  });
});
