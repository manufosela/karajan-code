// HU-5084: a test file the runner's default config does not include is not run. The gate asks
// the runner before running: a test can print anything, but it cannot fake a listing.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffTestsGate } from "../../src/review/diff-tests-gate.js";
import { fakeRunner, testRuns, vitestArgs } from "./_fake-runner.js";

const KEPT = "tests/a.test.js";
const LEFT_OUT = "tests/scenarios/governance.scenario.test.js";
const NOTE = `1 test file(s) in the diff not run: not included by the runner's default config: ${LEFT_OUT}`;
const listed = (...lines) => () => ({ exitCode: 0, stdout: lines.join("\n"), stderr: "" });
const gate = (run, { framework = "vitest", liveFiles = [KEPT, LEFT_OUT], projectDir = "/nowhere" } = {}) =>
  diffTestsGate({ projectDir, liveFiles, detect: async () => ({ framework, language: "javascript" }), run });

describe("diffTestsGate with files the runner's default config does not include (HU-5084)", () => {
  it.each([
    ["vitest", ["vitest", "list", "--filesOnly"], vitestArgs(KEPT), KEPT, `report evidence (vitest): ${KEPT}`],
    ["jest", ["jest", "--listTests"], ["jest", KEPT], `/nowhere/${KEPT}`, "jest, judged by exit code only"],
  ])("%s runs only what it lists and notes the rest", async (framework, listArgs, runArgs, line, judged) => {
    const run = fakeRunner(undefined, listed(line));
    const out = await gate(run, { framework });
    expect(run.mock.calls[0]).toEqual(["npx", [...listArgs, KEPT, LEFT_OUT], { cwd: "/nowhere" }]);
    expect(testRuns(run)).toEqual([["npx", runArgs, { cwd: "/nowhere" }]]);
    expect(out.rejection).toBeNull();
    expect(out.note).toBe(`1 test file(s) of the diff passed with ${judged}; ${NOTE}`);
  });

  it("runs nothing when the listing includes none of the files", async () => {
    const run = fakeRunner(undefined, listed(""));
    const out = await gate(run, { liveFiles: [LEFT_OUT] });
    expect(testRuns(run)).toHaveLength(0);
    expect(out).toEqual({ rejection: null, note: NOTE });
  });

  it("reads the project label vitest puts before each path", async () => {
    const run = fakeRunner(undefined, listed(`[unit] ${KEPT}`));
    await gate(run, { liveFiles: [KEPT] });
    expect(testRuns(run)).toHaveLength(1);
  });

  it("matches jest's real paths when the project dir is a symlink", async () => {
    const base = mkdtempSync(join(tmpdir(), "kj-diff-tests-link-"));
    mkdirSync(join(base, "real/tests"), { recursive: true });
    writeFileSync(join(base, "real", KEPT), "");
    symlinkSync(join(base, "real"), join(base, "link"));
    const run = fakeRunner(undefined, listed(join(base, "real", KEPT)));
    await gate(run, { framework: "jest", liveFiles: [KEPT], projectDir: join(base, "link") });
    rmSync(base, { recursive: true, force: true });
    expect(testRuns(run)).toHaveLength(1);
  });

  it.each(["No test files found, exiting with code 1", "No tests found, exiting with code 1"])(
    'an included red file rejects even if it prints "%s"',
    async (message) => {
      const run = fakeRunner({ exitCode: 1, stdout: "", stderr: message }, listed(KEPT));
      const out = await gate(run);
      expect(out.rejection?.verdict).toBe("rejected");
      expect(out.rejection.issues[0].description).toMatch(/1 test file\(s\) of the diff fail with vitest: tests\/a\.test\.js/);
      expect(out.rejection.issues[0].description).not.toContain(LEFT_OUT);
    },
  );

  const FAILED = "could not ask vitest which files its config includes (Unknown option `--filesOnly`): ran them all";
  const failedListing = () => ({ exitCode: 1, stdout: "", stderr: "Unknown option `--filesOnly`\nat cli.js:1" });

  it("a failed listing skips nothing: every file runs, and the note says why", async () => {
    const run = fakeRunner(undefined, failedListing);
    const out = await gate(run);
    expect(testRuns(run)).toEqual([["npx", vitestArgs(KEPT, LEFT_OUT), { cwd: "/nowhere" }]]);
    expect(out.note).toBe(`2 test file(s) of the diff passed with report evidence (vitest): ${KEPT}, ${LEFT_OUT}; ${FAILED}`);
  });

  it("a red run after a failed listing starts the rejection with the reason", async () => {
    const run = fakeRunner({ exitCode: 1, stdout: "AssertionError", stderr: "" }, failedListing);
    const out = await gate(run);
    const { description } = out.rejection.issues[0];
    expect(description.startsWith(`${FAILED}\n`)).toBe(true);
    expect(description).toMatch(/2 test file\(s\) of the diff fail with vitest/);
  });
});
