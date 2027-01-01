import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { makeProbe } from "../_helpers/claude-probe-hu6333.js";

let fixture;
afterEach(() => fixture?.cleanup());
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ageFiles = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { ageFiles(path); continue; }
    let content = readFileSync(path, "utf8");
    const old = Date.now() - 3 * 86400000;
    content = content.replace(/\b1\d{12}\b/g, String(old)).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, new Date(old).toISOString());
    writeFileSync(path, content);
    utimesSync(path, new Date(old), new Date(old));
  }
};

describe("HU-6333 automatic Claude probe", () => {
  it("starts in the background without delaying or changing the command", async () => {
    fixture = makeProbe();
    const started = Date.now();
    const result = fixture.run(["--version"], { MARKER_SLEEP: "1" });
    const elapsed = Date.now() - started;
    const calls = await fixture.wait();
    await pause(5500);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect(result.stdout).not.toMatch(/probe|claude/i);
    expect(elapsed).toBeLessThan(4500);
    expect(calls.length).toBeGreaterThan(0);
  }, 30000);

  it.each(["missing", "network"])("does not start again within a day after %s", async (mode) => {
    fixture = makeProbe(mode);
    fixture.run(["--version"]);
    await fixture.wait(9);
    const before = fixture.calls().length;
    fixture.run(["--version"]);
    await pause(1500);
    expect(before).toBeGreaterThan(0);
    expect(fixture.calls()).toHaveLength(before);
  }, 30000);

  it("starts again after the stamp is older than a day", async () => {
    fixture = makeProbe();
    fixture.run(["--version"]);
    await fixture.wait(9);
    const before = fixture.calls().length;
    ageFiles(fixture.home);
    fixture.run(["--version"]);
    const after = await fixture.wait(before + 1);
    expect(before).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(before);
  }, 45000);

  it.each([{ KJ_NO_UPDATE_CHECK: "1" }, { CI: "1" }])("does not start when disabled by %j", async (env) => {
    fixture = makeProbe();
    const result = fixture.run(["--version"], env);
    await pause(1500);
    expect(result.status).toBe(0);
    expect(fixture.calls()).toEqual([]);
  }, 10000);
});
