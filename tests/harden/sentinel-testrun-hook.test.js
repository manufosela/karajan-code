// KJC-TSK-1825: the stage hook that runs traceTestRun after each Bash call, whether it exits 0
// (PostToolUse) or not (PostToolUseFailure). It governs nothing: silent, never failing.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GOVERNING_WIRING, SENTINEL_WIRING, installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { SENTINEL_GUARDS } from "../../src/harden/sentinel-guards.js";

const HOOK = fileURLToPath(new URL("../../src/harden/sentinel/testrun.mjs", import.meta.url));
const bash = (event, command, extra) => ({ hook_event_name: event, session_id: "s1", tool_name: "Bash", tool_input: { command }, ...extra });

let root;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "testrun-hook-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const rowsOf = () => readFileSync(join(root, ".karajan", "traces", "tests.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("the test-run hook", () => {
  const run = (call) => spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ ...call, cwd: root }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, KJ_SENTINEL_OFF: "" },
    encoding: "utf8",
  });

  it("notes a failed run and a passing one, silent and never failing", () => {
    const calls = [bash("PostToolUseFailure", "npm test", { error: "Exit code 1" }), bash("PostToolUse", "npm test", { tool_response: { stdout: "Tests  2 passed (2)", stderr: "" } })];
    for (const call of calls) {
      const res = run(call);
      expect(res.status).toBe(0);
      expect(res.stdout).toBe("");
    }
    expect(rowsOf().map((r) => r.outcome)).toEqual(["red", "green"]);
    expect(run({}).status).toBe(0);
  });

  it("is stage wiring on Bash, after it succeeds and after it fails; the checks never demand it", () => {
    const wired = SENTINEL_WIRING.filter((e) => e.script === "testrun.mjs");
    // KJC-TSK-1853: and before it runs (PreToolUse), for the start of the run.
    expect(wired.map((e) => [e.event, e.matcher, e.stage])).toEqual([["PostToolUse", "Bash", true], ["PostToolUseFailure", "Bash", true], ["PreToolUse", "Bash", true]]);
    expect(GOVERNING_WIRING.some((e) => e.script === "testrun.mjs")).toBe(false);
    expect(Object.hasOwn(SENTINEL_GUARDS, "testrun")).toBe(true);
    installSentinelHooks({ projectDir: root, logger: { info() {}, warn() {} } });
    const { hooks } = JSON.parse(readFileSync(join(root, ".claude", "settings.local.json"), "utf8"));
    expect(JSON.stringify(hooks.PostToolUseFailure)).toContain("testrun");
  });
});
