// KJC-TSK-1853 (the maintainer, 2026-11-29, "Ámbar"): the TDD light is amber while the tests run, so
// the stage hook also notes the start of a test run, before the Bash call (PreToolUse), as "running".
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { testRun } from "../../src/harden/sentinel/sentinel-activity.mjs";
import { GOVERNING_WIRING, SENTINEL_WIRING } from "../../src/harden/sentinel-hooks.js";

const HOOK = fileURLToPath(new URL("../../src/harden/sentinel/testrun.mjs", import.meta.url));
const bash = (event, command) => ({ hook_event_name: event, session_id: "s1", tool_name: "Bash", tool_input: { command } });

let root;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "testrun-start-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the start of a test run", () => {
  it("is running before the Bash call, only for a command that runs the tests", () => {
    expect(testRun(bash("PreToolUse", "npm test"))).toBe("running");
    expect(testRun(bash("PreToolUse", "npx vitest run tests/a.test.js"))).toBe("running");
    expect(testRun(bash("PreToolUse", "git status"))).toBeNull();
    expect(testRun({ ...bash("PreToolUse", "npm test"), tool_name: "Read" })).toBeNull();
  });

  it("the hook notes it silently, and the stage wiring runs it before Bash too, governing nothing", () => {
    const res = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ ...bash("PreToolUse", "npm test"), cwd: root }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, KJ_SENTINEL_OFF: "" },
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
    const rows = readFileSync(join(root, ".karajan", "traces", "tests.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows.map((r) => r.outcome)).toEqual(["running"]);
    const pre = SENTINEL_WIRING.find((e) => e.script === "testrun.mjs" && e.event === "PreToolUse");
    expect(pre).toMatchObject({ matcher: "Bash", stage: true });
    expect(GOVERNING_WIRING.some((e) => e.script === "testrun.mjs")).toBe(false);
  });
});
