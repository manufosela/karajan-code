import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offeredIds, readModels } from "../../src/models/claude-probe.js";
import { CLAUDE_ALIASES, readClaudeModels } from "../../src/models/radar.js";

const homes = [];
const home = () => { const dir = mkdtempSync(join(tmpdir(), "kj-claude-record-")); homes.push(dir); return dir; };
const writeRecord = (dir, data) => writeFileSync(join(dir, "claude-probe.json"), JSON.stringify(data));
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("Claude probe record readers (HU-6334)", () => {
  it("readModels returns the recorded models and their evidence", () => {
    const dir = home();
    const models = { "claude-opus-5-7": { offered: true, date: "2026-12-30" }, "claude-opus-6": { offered: false, date: "2026-12-30" } };
    writeRecord(dir, { models });
    expect(readModels(dir)).toEqual(models);
  });

  it.each(["missing", "invalid JSON", "missing models", "array models"])("readModels returns an empty record for %s", (state) => {
    const dir = home();
    if (state === "invalid JSON") writeFileSync(join(dir, "claude-probe.json"), "{");
    if (state === "missing models") writeRecord(dir, {});
    if (state === "array models") writeRecord(dir, { models: [] });
    expect(readModels(dir)).toEqual({});
  });

  it("offeredIds includes only explicit true evidence", () => {
    expect(offeredIds({
      "claude-opus-5-7": { offered: true },
      "claude-opus-6": { offered: false },
      "claude-opus-6-0": { offered: null },
      "claude-sonnet-5-7": {},
      "claude-haiku-5-7": { offered: "true" },
    })).toEqual(["claude-opus-5-7"]);
  });

  it("readClaudeModels returns aliases and only offered ids from the specified home", () => {
    const dir = home();
    writeRecord(dir, { models: { "claude-opus-5-7": { offered: true }, "claude-opus-6": { offered: false }, "claude-opus-6-0": { offered: null } } });
    expect(readClaudeModels(dir)).toEqual([...CLAUDE_ALIASES, "claude-opus-5-7"]);
  });

  it("readClaudeModels returns only aliases when the record is missing", () => {
    expect(readClaudeModels(home())).toEqual(CLAUDE_ALIASES);
  });
});
