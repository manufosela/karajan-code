// HU-5442: radarWithPins judges pins only against agents whose list was read, and an unreadable config is a note.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { radarWithPins } from "../../src/commands/models.js";
import { pinsOf, retiredPins } from "../../src/models/config-pins.js";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";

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
  expect(pinsOf({ roles: { coder: { model: "codex/gpt-6.2-sol" }, reviewer: { model: "gpt-6.1-terra" } } })).toEqual([{ role: "coder", model: "gpt-6.2-sol" }, { role: "reviewer", model: "gpt-6.1-terra" }]);
});

it("judges a pin by the provider its own file declares for that role, else by the merged config, never by one a partial file inherits (HU-5442)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-pins-")); fs.mkdirSync(path.join(dir, ".karajan")); vi.stubEnv("KARAJAN_HOME", dir); onTestFinished(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });
  const write = (file, config) => fs.writeFileSync(path.join(dir, file), JSON.stringify(config)), retired = (personal, project) => { write("kj.config.yml", personal); write(".karajan/kj.config.yml", project); return retiredPins({ codex: ["gpt-6.2-sol"], agy: ["gemini-4-neon-high"] }, dir); }; // JSON is valid YAML
  expect(await retired({ roles: { coder: { provider: "codex", model: "gpt-6.2-sol" } } }, { roles: { coder: { provider: "agy", model: "gemini-4-neon-high" } } })).toEqual([]);
  expect(await retired({ coder: "codex", roles: { coder: { model: "gpt-6.2-sol" } } }, { coder: "agy", roles: { coder: { model: "gemini-4-neon-high" } } })).toEqual([]); // each file's own legacy coder key, not the merged one
  expect(await retired({ roles: { planner: { provider: "codex" } } }, { coder: "agy", roles: { coder: { provider: "agy" }, planner: { model: "gpt-6.2-sol" } } })).toEqual([]); // the personal codex, not the agy the project's coder would lend it
});
