// HU-5771 (issue #5771): an --id the Sentinel cannot read in the branch
// named after it must be refused when the card is created.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { huCommand } from "../../src/commands/hu.js";
import { cardOf } from "../../src/harden/sentinel/sentinel-lib.mjs";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-idshape-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const hu = (action, args = [], flags = {}) => huCommand({ config: { projectDir: dir }, action, args, flags: { json: true, ac: ["it works"], ...flags } });

describe("kj hu add --id shape", () => {
  it("refuses a letter glued to the number, names the split form and writes nothing", async () => {
    await expect(hu("add", ["Glued letter"], { id: "HU-XXX-1136B" })).rejects.toThrow(
      '--id "HU-XXX-1136B" is not a card id a branch can reference: use letter groups ending in a number (HU-1136, HU-XXX-1136), with an optional split letter after a dash (HU-XXX-1136-B)',
    );
    expect(await hu("list")).toEqual([]);
  });

  it.each(["release-4.22.0", "T-1", "HU-1 x", "x HU-1", "HU-1-b", "HU-1-AB"])("refuses %s", async (id) => {
    await expect(hu("add", ["Bad id"], { id })).rejects.toThrow(/is not a card id a branch can reference/);
    expect(await hu("list")).toEqual([]);
  });

  it.each(["HU-XXX-1136-B", "HU-1136", "KJC-TSK-0210"])("accepts %s, and the branch reads it back whole", async (id) => {
    const added = await hu("add", ["Good id"], { id });
    expect(added.short_id).toBe(id);
    expect(cardOf(`feat/${id}-slug`)).toBe(id);
  });
});
