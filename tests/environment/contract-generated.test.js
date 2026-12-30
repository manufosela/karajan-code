import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installKarajanCommands } from "../../src/commands/init-atril.js";
import { renderProjectCoderRules } from "../../src/commands/init-coder-rules.js";
import { REVIEW_RULES_TEXT } from "../../src/commands/init-review-rules.js";
import { withoutKjRules } from "../../src/environment/contract-generated.js";

const lock = ".karajan/atril.lock.json";
const coder = ".karajan/coder-rules.md";
const review = ".karajan/review-rules.md";
let dir;
let generated;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-generated-"));
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  installKarajanCommands({ projectDir: dir, logger: { info() {}, warn() {} }, offerRulesync: false });
  generated = JSON.parse(readFileSync(join(dir, lock), "utf8"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ownership of loose generated contract files", () => {
  it("recognizes the lock installed by kj", async () => {
    const result = await withoutKjRules(dir, new Set([lock]));
    expect(result.dirty).toEqual(new Set());
    expect(result.leftOut).toEqual([]);
  });

  it.each([
    ["missing artifacts", () => ({ version: 1 })],
    ["null artifacts", () => ({ version: 1, artifacts: null })],
    ["empty artifacts", () => ({ version: 1, artifacts: {} })],
    ["missing entry", (value) => { delete value.artifacts[Object.keys(value.artifacts)[0]]; return value; }],
    ["changed hash", (value) => { value.artifacts[Object.keys(value.artifacts)[0]].hash = "MARKER_CHANGED"; return value; }],
    ["extra top-level field", (value) => ({ ...value, marker: "MARKER_EXTRA" })],
    ["invalid JSON", () => "MARKER_NOT_JSON"],
  ])("leaves a lock with %s to the person and names why", async (_label, change) => {
    const value = change(structuredClone(generated));
    writeFileSync(join(dir, lock), typeof value === "string" ? value : JSON.stringify(value));
    const result = await withoutKjRules(dir, new Set([lock]));
    expect(result.dirty).toEqual(new Set([lock]));
    expect(result.leftOut).toHaveLength(1);
    expect(result.leftOut[0]).toMatch(/\.karajan\/atril\.lock\.json.*left out.*not what kj generates/);
  });

  it("recognizes the generated coder and review rules", async () => {
    writeFileSync(join(dir, coder), await renderProjectCoderRules({ base: "main", projectDir: dir }));
    writeFileSync(join(dir, review), REVIEW_RULES_TEXT);
    const result = await withoutKjRules(dir, new Set([coder, review]));
    expect(result.dirty).toEqual(new Set());
    expect(result.leftOut).toEqual([]);
  });

  it.each([coder, review, lock])("leaves a staged deletion of %s to the person", async (file) => {
    writeFileSync(join(dir, coder), await renderProjectCoderRules({ base: "main", projectDir: dir }));
    writeFileSync(join(dir, review), REVIEW_RULES_TEXT);
    execFileSync("git", ["-C", dir, "add", "-f", "--", file]);
    execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);
    execFileSync("git", ["-C", dir, "rm", "--cached", "--", file]);
    const result = await withoutKjRules(dir, new Set([file]));
    expect(result.dirty).toEqual(new Set([file]));
    expect(result.leftOut).toHaveLength(1);
    expect(result.leftOut[0]).toContain(file);
    expect(result.leftOut[0]).toMatch(/left out.*:/);
  });

  it("leaves coder rules with one extra byte to the person and names why", async () => {
    writeFileSync(join(dir, coder), `${await renderProjectCoderRules({ base: "main", projectDir: dir })}x`);
    const result = await withoutKjRules(dir, new Set([coder]));
    expect(result.dirty).toEqual(new Set([coder]));
    expect(result.leftOut).toHaveLength(1);
    expect(result.leftOut[0]).toMatch(/\.karajan\/coder-rules\.md.*left out.*not what kj generates/);
  });
});
