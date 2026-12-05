import { describe, expect, it, vi } from "vitest";
import { modelRadar } from "../../src/models/radar.js";
vi.mock("../../src/agents/resolve-bin.js", () => ({ resolveBin: (name) => `/opt/bin/${name}` })); vi.mock("node:child_process", () => ({ execFileSync: (bin) => `${bin}\tlabel\n` }));
describe("modelRadar (HU-5415)", () => {
  it("compares versions numerically (6.10 > 6.2) and a failing CLI gives an empty list and a note", () => {
    const r = modelRadar({ tables: { coder: { codex: { medium: "gpt-6.2-terra" } } }, readers: { codex: () => ["gpt-6.2-terra", "gpt-6.10-terra", "gpt-6.9-terra"], agy: () => { throw new Error("agy: not found"); } } });
    expect([r.proposals, r.agents.agy, r.notes]).toEqual([[{ agent: "codex", role: "coder", current: "gpt-6.2-terra", proposed: "gpt-6.10-terra" }], [], [expect.stringContaining("agy")]]);
  });
  it("runs agy from resolveBin, not the bare name on PATH (HU-5438)", () => expect(modelRadar({ tables: {} }).agents.agy).toEqual(["/opt/bin/agy"]));
  it("upgrades the coder even when the reviewer already uses the newer model (HU-5436)", () => expect(modelRadar({ tables: { coder: { codex: { low: "gpt-6.1-terra" } }, reviewer: { codex: { deep: "gpt-6.2-terra" } } }, readers: { codex: () => ["gpt-6.1-terra", "gpt-6.2-terra"] } }).proposals).toEqual([{ agent: "codex", role: "coder", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }]));
});
