// HU-5673: the doctor's rescue check warns on an unreadable rescue store without quoting it, and names no key when none is set.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRescueChecks } from "../../src/checks/rescue.js";

const MARKER = "MARKER_RESCUE_CHECK_HU5673";
let home;

const detect = () => getRescueChecks()[0].detect();

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-rescue-check-"));
  vi.stubEnv("KARAJAN_HOME", home);
  vi.stubEnv("KJ_HOME", "");
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

describe("rescue-keys doctor check (HU-5673)", () => {
  it("says no rescue key is set when the store is absent", async () => {
    expect(await detect()).toEqual({ ok: true, severity: "info", detail: "no rescue key set" });
  });

  it("warns on an unreadable rescue.json without quoting what it holds", async () => {
    fs.writeFileSync(path.join(home, "rescue.json"), `{"claude": {"key": "${MARKER}"`);
    const result = await detect();
    expect(result.ok).toBe(false);
    expect(result.severity).toBe("warn");
    expect(result.detail).toContain("rescue.json");
    expect(`${result.detail}\n${result.fix}`).not.toContain(MARKER);
  });
});
