// KJC-TSK-1825 (the maintainer, 2026-11-29: "lo que el Sentinel ya ve"): every Bash call of the host
// or of an agent that runs the project's tests leaves one line in the lane's traces, red when the suite
// fails and green when it passes, so kj stage's TDD light follows the red-green cycle. Only the outcome:
// never findings, test names or the command.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRun, traceTestRun } from "../../src/harden/sentinel/sentinel-activity.mjs";

const ok = (command, stdout = "", stderr = "") => ({ hook_event_name: "PostToolUse", session_id: "s1", tool_name: "Bash", tool_input: { command }, tool_response: { stdout, stderr } });
const failed = (command, error = "Exit code 1\n FAIL  tests/a.test.js") => ({ hook_event_name: "PostToolUseFailure", session_id: "s1", tool_name: "Bash", tool_input: { command }, error });

const INHERITED = ["KJ_POLICY_ROLE", "KJ_SENTINEL_OFF"];
let saved;
let root;
beforeEach(() => {
  saved = Object.fromEntries(INHERITED.map((k) => [k, process.env[k]]));
  for (const k of INHERITED) delete process.env[k];
  root = mkdtempSync(join(tmpdir(), "testrun-"));
});
afterEach(() => {
  for (const k of INHERITED) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(root, { recursive: true, force: true });
});
const traceFile = () => join(root, ".karajan", "traces", "tests.jsonl");
const rowsOf = () => readFileSync(traceFile(), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("testRun: whether a Bash call ran the tests, and how they went", () => {
  it("knows the usual test runners, alone or after other commands", () => {
    for (const cmd of ["npm test", "npm run test:unit", "pnpm test", "yarn test", "npx vitest run tests/a.test.js", "vitest run", "npx jest",
      "pytest -q", "python3 -m pytest", "go test ./...", "cargo test", "make test", "mvn test", "node --test", "cd pkg && npx vitest run 2>&1"]) {
      expect(testRun(failed(cmd)), cmd).toBe("red");
    }
  });

  // #5103 (codex): a multiline call runs one command per line.
  it("a newline separates commands too", () => {
    expect(testRun(failed("cd /path/to/project\nnpm test"))).toBe("red");
    expect(testRun(ok("cd pkg\nnpx vitest run", "Tests  2 passed (2)"))).toBe("green");
  });

  it("a call that runs no tests is not a test run", () => {
    for (const cmd of ["git status", "cat vitest.config.js", "npm install", "ls tests", "kj review --staged", "grep -r pytest docs"]) {
      expect(testRun(failed(cmd)), cmd).toBeNull();
      expect(testRun(ok(cmd, "Tests  3 passed (3)")), cmd).toBeNull();
    }
  });

  it("a failed run is red; an interrupted one says nothing", () => {
    expect(testRun(failed("npx vitest run"))).toBe("red");
    expect(testRun({ ...failed("npx vitest run"), is_interrupt: true })).toBeNull();
  });

  it("a run that exits 0 is green when its summary says the tests passed", () => {
    expect(testRun(ok("npx vitest run", " Test Files  2 passed (2)\n      Tests  14 passed (14)"))).toBe("green");
    expect(testRun(ok("pytest -q", "12 passed in 0.31s"))).toBe("green");
    expect(testRun(ok("go test ./...", "ok  \texample.com/pkg\t0.01s"))).toBe("green");
    // #5103 (codex): unittest ends a passing run with an uppercase OK line.
    expect(testRun(ok("python3 -m unittest", "Ran 1 test in 0.001s\n\nOK"))).toBe("green");
    expect(testRun(ok("python3 -m unittest", "Ran 3 tests in 0.002s\n\nOK (skipped=1)"))).toBe("green");
    expect(testRun(ok("python3 -m unittest | tail -2", "Ran 2 tests in 0.002s\n\nFAILED (failures=1)"))).toBe("red");
  });

  it("a run whose exit code a pipe hid is red when its summary names failures", () => {
    expect(testRun(ok("npx vitest run 2>&1 | tail -3", "      Tests  1 failed | 13 passed (14)"))).toBe("red");
    expect(testRun(ok("pytest | tail -1", "1 failed, 11 passed in 0.4s"))).toBe("red");
  });

  it("a run with no readable summary says nothing: the light is never guessed", () => {
    expect(testRun(ok("npx vitest run | grep -c x", "0"))).toBeNull();
    expect(testRun(ok("npm test", ""))).toBeNull();
  });

  it("only Bash calls count", () => {
    expect(testRun({ ...failed("npm test"), tool_name: "Write" })).toBeNull();
  });
});

describe("traceTestRun: one line in the lane's traces", () => {
  it("appends the time, the outcome and the session, and nothing of the command or its output", () => {
    const at = Date.parse("2026-11-29T06:00:00Z");
    traceTestRun(root, { ...failed("npx vitest run tests/secret-name.test.js"), cwd: root }, at);
    traceTestRun(root, { ...ok("npx vitest run", "Tests  3 passed (3)"), cwd: root }, at + 1000);
    expect(rowsOf()).toEqual([
      { at: "2026-11-29T06:00:00.000Z", outcome: "red", id: "s1" },
      { at: "2026-11-29T06:00:01.000Z", outcome: "green", id: "s1" },
    ]);
  });

  it("writes nothing for a call that is not a test run, nor with the Sentinel switched off", () => {
    traceTestRun(root, { ...ok("git status"), cwd: root });
    process.env.KJ_SENTINEL_OFF = "1";
    traceTestRun(root, { ...failed("npm test"), cwd: root });
    expect(existsSync(traceFile())).toBe(false);
  });

  it("also notes the runs of a session kj launched: its coder writes the test that fails", () => {
    process.env.KJ_POLICY_ROLE = "coder";
    traceTestRun(root, { ...failed("npm test"), cwd: root });
    expect(rowsOf().map((r) => r.outcome)).toEqual(["red"]);
  });
});
