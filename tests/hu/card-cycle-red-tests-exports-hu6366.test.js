import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { cannotRun, redTestsNote, redTestsRoute, splitRedTests, toTester, redRoundRoute } from "../../src/hu/card-cycle-red-tests.js";

import { unprovenLine, unprovenIn } from "../../src/review/vitest-evidence.js";
import { diffTestsGate, groupByPackage } from "../../src/review/diff-tests-gate.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const BROKEN = "tests/broken.test.js: Cannot find module 'MARKER_MISSING'";
const FAILING = "tests/behaviour.test.js > MARKER_CASE\nAssertionError: MARKER_EXPECTED";
let dir;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-red-exports-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("HU-6366 red-test routing exports", () => {
  it("round trips the gate evidence line and rejects unrelated or quoted lines", () => {
    const files = [{ file: "tests/empty.test.js", state: "not run: absent" }, { file: "tests/red.test.js", state: "failed" }];
    const line = unprovenLine(files);
    expect(line).toBe("2 test file(s) of the diff without evidence of passing: tests/empty.test.js: not run: absent; tests/red.test.js: failed");
    expect(unprovenIn(line)).toEqual(files);
    expect(unprovenIn(`quoted: ${line}`)).toBeNull();
    expect(unprovenIn("MARKER_OTHER_LINE")).toBeNull();
  });

  it("splits the complete gate evidence line alone and after another package's red output", () => {
    const line = unprovenLine([{ file: "tests/empty.test.js", state: "not run: absent" }]);
    expect(splitRedTests(line)).toEqual({ unrun: "tests/empty.test.js: not run: absent", failing: null });
    expect(splitRedTests(`${FAILING}\n${line}`)).toEqual({ unrun: "tests/empty.test.js: not run: absent", failing: FAILING });
    expect(splitRedTests(unprovenLine([{ file: "tests/red.test.js", state: "failed" }]))).toEqual({ unrun: null, failing: "tests/red.test.js: failed" });
  });

  it("exposes files without a known runner only when requested", async () => {
    const options = { projectDir: dir, liveFiles: ["tests/unknown.test.js"], detect: async () => ({ framework: "node:test" }) };
    expect((await diffTestsGate({ ...options, withUnrun: true })).unrun).toEqual(["tests/unknown.test.js"]);
    expect(await diffTestsGate(options)).not.toHaveProperty("unrun");
  });

  it("returns excluded files only when no other test ran", async () => {
    const detect = async () => ({ framework: "jest" });
    const excluded = "tests/excluded.test.js", included = "tests/included.test.js";
    const run = vi.fn(async (_command, args) => ({ exitCode: 0, stdout: args.includes("--listTests") ? included : "" }));
    expect((await diffTestsGate({ projectDir: dir, liveFiles: [excluded], detect, run, withUnrun: true })).unrun).toEqual([excluded]);
    expect((await diffTestsGate({ projectDir: dir, liveFiles: [excluded, included], detect, run, withUnrun: true })).unrun).toEqual([]);
  });

  it("groups files by their nearest package marker in first appearance order", () => {
    for (const name of ["packages/a", "packages/a/nested", "packages/b"]) mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, "packages/a/package.json"), "{}");
    writeFileSync(join(dir, "packages/a/nested/pyproject.toml"), "");
    writeFileSync(join(dir, "packages/b/package.json"), "{}");
    expect(groupByPackage(dir, ["packages/b/tests/b.test.js", "packages/a/tests/a.test.js", "packages/a/nested/tests/n.test.js", "packages/b/tests/c.test.js", "tests/root.test.js"])).toEqual([
      { dir: join(dir, "packages/b"), repoFiles: ["packages/b/tests/b.test.js", "packages/b/tests/c.test.js"], files: ["tests/b.test.js", "tests/c.test.js"] },
      { dir: join(dir, "packages/a"), repoFiles: ["packages/a/tests/a.test.js"], files: ["tests/a.test.js"] },
      { dir: join(dir, "packages/a/nested"), repoFiles: ["packages/a/nested/tests/n.test.js"], files: ["tests/n.test.js"] },
      { dir, repoFiles: ["tests/root.test.js"], files: ["tests/root.test.js"] },
    ]);
  });

  it("reports an entirely excluded package alongside a red package only when requested", async () => {
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "package.json"), "{}");
    }
    const options = {
      projectDir: dir, liveFiles: ["a/tests/red.test.js", "b/tests/excluded.test.js"],
      detect: async () => ({ framework: "jest" }),
      run: async (_command, args, { cwd }) => args.includes("--listTests")
        ? { exitCode: 0, stdout: cwd === join(dir, "a") ? "tests/red.test.js" : "" }
        : { exitCode: 1, stdout: "MARKER_ASSERTION_FAILURE" },
    };
    const withUnrun = await diffTestsGate({ ...options, withUnrun: true });
    const normal = await diffTestsGate(options);
    expect(withUnrun.unrun).toEqual(["b/tests/excluded.test.js"]);
    expect(withUnrun.note).toContain("not included");
    expect(withUnrun.note).toContain("b/tests/excluded.test.js");
    expect(withUnrun.rejection.issues[0].description).toContain("MARKER_ASSERTION_FAILURE");
    expect(normal.note).toBeNull();
    expect(normal).not.toHaveProperty("unrun");
  });

  it.each([false, true])("runs unrun tests per package and routes only failures (second fails: %s)", async (fails) => {
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "package.json"), "{}");
    }
    const unrun = ["a/tests/shared.test.js", "b/tests/shared.test.js"];
    const runTests = vi.fn(async ({ paths }) => paths[0].startsWith("a/")
      ? { error: "MARKER_MODULE_MISSING" }
      : fails ? { status: "verified", output: "MARKER_ASSERTION_FAILED" } : { status: "green" });
    const route = await redRoundRoute({ projectDir: dir, files: unrun, diffTests: async () => ({ unrun, note: "MARKER_GATE_NOTE" }), runTests });
    expect(runTests).toHaveBeenCalledTimes(2);
    expect(runTests.mock.calls.map(([args]) => args.paths)).toEqual([[unrun[0]], [unrun[1]]]);
    expect(route.next).toBe("test_retry");
    expect(route.extra.redTests.tester).toContain("MARKER_MODULE_MISSING");
    expect(route.extra.redTests.tester).not.toContain("MARKER_ASSERTION_FAILED");
    if (fails) expect(route.extra.redTests.coder).toContain("MARKER_ASSERTION_FAILED");
    else expect(route.extra.redTests.coder).toBeUndefined();
  });

  it("keeps findings from packages with the same relative test path separate", async () => {
    const result = await redTestsRoute(dir, { issues: [
      { description: "tests/shared.test.js: Cannot find module 'MARKER_MISSING'" },
      { description: "tests/shared.test.js > MARKER_CASE\nAssertionError: MARKER_SECOND_PACKAGE" },
    ] });
    expect(result.next).toBe("test_retry");
    expect(result.extra.redTests.tester).toContain("MARKER_MISSING");
    expect(result.extra.redTests.tester).not.toContain("MARKER_SECOND_PACKAGE");
    expect(result.extra.redTests.coder).toContain("MARKER_SECOND_PACKAGE");
    expect(result.extra.redTests.coder).not.toContain("MARKER_MISSING");
  });

  it.each([{ error: "MARKER_LOAD_ERROR" }, { status: "unverified", reason: "failed to load MARKER_MODULE" }])("routes an unrun file with its reason and gate note to the tester: %j", async (result) => {
    const diffTests = vi.fn(async () => ({ rejection: null, note: "MARKER_GATE_NOTE", unrun: ["tests/unknown.test.js"] }));
    const runTests = vi.fn(async () => result);
    const route = await redRoundRoute({ projectDir: dir, files: ["tests/unknown.test.js", "tests/helper.js"], diffTests, runTests });
    expect(route.next).toBe("test_retry");
    expect(route.extra.redTests.tester).toContain(result.error ?? result.reason);
    expect(route.extra.redTests.tester).toContain("MARKER_GATE_NOTE");
    expect(runTests.mock.calls[0][0].paths).toEqual(["tests/unknown.test.js"]);
    expect(diffTests.mock.calls[0][0].liveFiles).not.toContain("tests/helper.js");
  });

  it.each([{ status: "green" }, { status: "unverified", reason: "MARKER_BUILD_FAILED" }])("does not route an inconclusive or green run: %j", async (result) => {
    const route = await redRoundRoute({ projectDir: dir, files: ["tests/unknown.test.js"], diffTests: async () => ({ unrun: ["tests/unknown.test.js"] }), runTests: async () => result });
    expect(route).toBeNull();
  });

  it("does not route an unrun file when no second runner is provided", async () => {
    expect(await redRoundRoute({ projectDir: dir, files: ["tests/unknown.test.js"], diffTests: async () => ({ unrun: ["tests/unknown.test.js"] }) })).toBeNull();
  });

  it("splits an unrun file from a separately failing test, preserving their output", () => {
    expect(splitRedTests(`${BROKEN}\n${FAILING}`)).toEqual({ unrun: BROKEN, failing: FAILING });
  });

  it("recognizes syntax errors in a test file as unable to run", () => {
    expect(cannotRun("tests/broken.test.js: SyntaxError: MARKER_UNEXPECTED")).toBe(true);
  });

  it("classifies a report-only missing module as unrun but a TypeError as a failure", () => {
    const broken = "tests/broken.test.js: failed to run: Error: Cannot find module ./absent.js";
    const failure = "tests/x.test.js: failed to run: TypeError: x is not a function";
    expect(cannotRun(broken)).toBe(true);
    expect(splitRedTests(broken)).toEqual({ unrun: broken, failing: null });
    expect(cannotRun(failure)).toBe(false);
    expect(splitRedTests(failure)).toEqual({ unrun: null, failing: failure });
  });

  it("describes a ruled-against red test as failing rather than unable to run", () => {
    appendCardEvent(dir, "HU-6366", { redTests: { tester: FAILING }, testRuling: { outcome: "MARKER_RULING" } });
    const note = redTestsNote(dir, "HU-6366");
    expect(note).toContain(FAILING);
    expect(note).toMatch(/fail/i);
    expect(note).toMatch(/Solomon.*tests.*wrong/i);
    expect(note).not.toContain("cannot run");
  });

  it("recognizes an assertion failure as a test that ran", () => {
    expect(cannotRun(FAILING)).toBe(false);
  });

  it("returns the broken test to the tester while retaining the failure for the coder", () => {
    expect(toTester({ unrun: BROKEN, failing: FAILING })).toEqual({
      next: "test_retry",
      extra: { coderPending: null, redTests: { tester: BROKEN, coder: FAILING } },
    });
  });

  it("routes mixed diff-test results to the tester before the coder", async () => {
    const result = await redTestsRoute(dir, { issues: [{ description: `${BROKEN}\n${FAILING}` }] });
    expect(result.next).toBe("test_retry");
    expect(result.extra.redTests).toEqual({ tester: BROKEN, coder: FAILING });
  });

  it("provides the latest unrun test output as the tester's task", () => {
    appendCardEvent(dir, "HU-6366", { redTests: { tester: BROKEN, coder: FAILING } });
    const note = redTestsNote(dir, "HU-6366");
    expect(note).toContain(BROKEN);
    expect(note).not.toContain(FAILING);
  });

  it("does not give the tester stale unrun output after a later hop has no broken test", () => {
    appendCardEvent(dir, "HU-6366", { redTests: { tester: BROKEN } });
    appendCardEvent(dir, "HU-6366", { redTests: { coder: FAILING } });
    expect(redTestsNote(dir, "HU-6366")).toBeNull();
  });
});

describe("HU-6366 package-scoped findings", () => {
  const a = "a/tests/shared.test.js";
  const b = "b/tests/shared.test.js";
  const setup = () => {
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "package.json"), "{}");
    }
    execFileSync("git", ["-C", dir, "add", "."]);
    execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base"]);
  };
  const gate = (framework) => diffTestsGate({
    projectDir: dir, liveFiles: [a, b], detect: async () => ({ framework }),
    run: async (_command, args, { cwd }) => {
      if (args.includes("--listTests") || args.includes("--filesOnly")) return { exitCode: 0, stdout: "tests/shared.test.js" };
      const broken = cwd === join(dir, "a");
      const report = args.find((arg) => arg.startsWith("--outputFile.json="));
      if (report) writeFileSync(report.split("=")[1], JSON.stringify({ testResults: [{
        name: join(cwd, "tests/shared.test.js"), status: "failed",
        message: broken ? "Cannot find module MARKER_MISSING" : "",
        assertionResults: broken ? [] : [{ status: "failed" }],
      }] }));
      return { exitCode: 1, stdout: broken
        ? framework === "jest" ? " FAIL  tests/shared.test.js\n  ● Test suite failed to run\n    Cannot find module 'MARKER_MISSING'" : " FAIL  tests/shared.test.js [ tests/shared.test.js ]\nError: Cannot find module MARKER_MISSING"
        : " FAIL  tests/shared.test.js > MARKER_CASE\nAssertionError: MARKER_ASSERTION" };
    },
  });
  const ruling = async (issues) => saveVerdict(dir, "MARKER_RULING_DIFF", {
    verdict: "rejected", reviewer: "diff-tests", branch: "main", issues,
    arbitration: { ruling: "reject", solomon: "MARKER_SOLOMON" },
  });

  it.each(["jest", "vitest"])("keeps same-named files in separate %s gate findings and routes them by package", async (framework) => {
    setup();
    const result = await gate(framework);
    expect(result.rejection.issues).toHaveLength(2);
    expect(result.rejection.issues[0].description).toContain(a);
    expect(result.rejection.issues[1].description).toContain(b);
    const route = await redTestsRoute(dir, result.rejection);
    expect(route.next).toBe("test_retry");
    expect(route.extra.redTests.tester).toContain(a);
    expect(route.extra.redTests.tester).not.toContain(b);
    expect(route.extra.redTests.tester).toContain("MARKER_MISSING");
    expect(route.extra.redTests.coder).toContain(b);
    expect(route.extra.redTests.coder).not.toContain(a);
    expect(route.extra.redTests.coder).toContain("MARKER_ASSERTION");
  });

  it.each(["gate", "runner"])("does not apply a ruling on package a to package b through the %s", async (source) => {
    setup();
    const result = await gate("jest");
    await ruling([result.rejection.issues[0]]);
    const route = source === "gate"
      ? await redTestsRoute(dir, { issues: [result.rejection.issues[1]] })
      : await redRoundRoute({ projectDir: dir, files: [b], diffTests: async () => ({ unrun: [b] }), runTests: async () => ({ status: "verified", output: "MARKER_ASSERTION" }) });
    expect(route.next).toBe("code_retry");
    expect(route.stop).toBeUndefined();
    expect(route.extra.redTests.coder).toContain(b);
  });

  it("names every finding when a repeated ruled test stops for a person", async () => {
    setup();
    const result = await gate("jest");
    const issues = result.rejection.issues.map((issue, i) => ({ ...issue, description: `${issue.description.split("\n")[0]}\n FAIL  tests/shared.test.js > MARKER_CASE\nAssertionError: MARKER_ASSERTION_${i}` }));
    await ruling([issues[0]]);
    const route = await redTestsRoute(dir, { issues });
    expect(route.stop.stop).toBe("human");
    expect(route.stop.reason).toContain(a);
    expect(route.stop.reason).toContain(b);
  });

  it("distinguishes paths with the same suffix in one package", async () => {
    setup();
    const description = "2 test file(s) of the diff fail with jest: a/tests/x.test.js, a/src/tests/x.test.js\n FAIL  tests/x.test.js\n  ● Test suite failed to run\n    Cannot find module 'MARKER_MISSING'\n FAIL  src/tests/x.test.js > MARKER_CASE\nAssertionError: MARKER_ASSERTION";
    const route = await redTestsRoute(dir, { issues: [{ description }] });
    expect(route.next).toBe("test_retry");
    expect(route.extra.redTests.tester).toContain("a/tests/x.test.js");
    expect(route.extra.redTests.tester).not.toContain("a/src/tests/x.test.js");
    expect(route.extra.redTests.coder).toContain("a/src/tests/x.test.js");
    expect(route.extra.redTests.coder).toContain("MARKER_ASSERTION");
  });
});

describe("HU-6366 runner output boundaries", () => {
  const file = "tests/behaviour.test.js";
  const quotes = "Cannot find module ./absent.js imported from x";
  const gateOutput = (body, state = "failed") => `1 test file(s) of the diff fail with vitest: ${file}\n${file}: ${state}\n${body}`;
  it.each([
    ` FAIL  ${file} > MARKER_CASE\nAssertionError: MARKER_ASSERT\nExpected: ${quotes}\nReceived: not run: absent`,
    ` FAIL  ${file} > MARKER_CASE\nAssertionError: MARKER_ASSERT\n- ${quotes}\n+ not run: absent\n ❯ ${file}:5:18\n  5 | ${quotes}`,
    ` FAIL  ${file} [ ${file} ]\nError: file hook broke`,
    ` FAIL  ${file} [ ${file} ]\nTypeError: MARKER_LOAD`,
    ` FAIL  ${file}\n  ● MARKER_CASE\n    Expected: ${quotes}`,
    ` FAIL  ${file}\n  ● Test suite failed to run\n    TypeError: MARKER_LOAD`,
    `ERROR tests/behaviour.py - AttributeError: MARKER_FAILURE`,
    `tests/behaviour.py: MARKER_CASE\nE   ${quotes}\nE   not run: absent`,
  ])("keeps executed failures and unrelated error text with the coder: %s", (output) => {
    const split = splitRedTests(output);
    expect(split.unrun).toBeNull();
    expect(split.failing).toContain(output);
    expect(cannotRun(output)).toBe(false);
  });

  it.each([
    ` FAIL  ${file} [ ${file} ]\nSyntaxError: MARKER_SYNTAX`,
    ` FAIL  ${file} [ ${file} ]\nError: Failed to load url ./absent.js`,
    ` FAIL  ${file} [ ${file} ]\nError: No test suite found in file ${file}`,
    ` FAIL  ${file}\n  ● Test suite failed to run\n    Cannot find module './absent.js' from '${file}'`,
    "Tests:       0 total",
    "ERROR tests/behaviour.py",
  ])("recognizes files that cannot run: %s", (output) => {
    expect(cannotRun(output)).toBe(true);
    expect(splitRedTests(output).unrun).toContain(output);
  });

  it("keeps a verified runner result with the coder even when it quotes a load error", async () => {
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    const output = ` FAIL  ${file} [ ${file} ]\nError: Cannot find module ./absent.js`;
    const route = await redRoundRoute({ projectDir: dir, files: [file], diffTests: async () => ({ unrun: [file] }), runTests: async () => ({ status: "verified", output }) });
    expect(route.next).toBe("code_retry");
    expect(route.extra.redTests.coder).toContain(output);
  });

  it("reports vitest JSON file load failures separately from failed assertions", async () => {
    const broken = "tests/broken.test.js";
    const run = async (_command, args) => {
      if (args.includes("--filesOnly")) return { exitCode: 0, stdout: `${broken}\n${file}` };
      const report = args.find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
      writeFileSync(report, JSON.stringify({ testResults: [
        { name: join(dir, broken), status: "failed", message: "Error: Cannot find module\n  ./absent.js", assertionResults: [] },
        { name: join(dir, file), status: "failed", assertionResults: [{ status: "failed" }] },
      ] }));
      return { exitCode: 1, stdout: "MARKER_RUNNER_OUTPUT" };
    };
    const result = await diffTestsGate({ projectDir: dir, liveFiles: [broken, file], detect: async () => ({ framework: "vitest" }), run });
    const description = result.rejection.issues[0].description;
    expect(description).toContain(`${broken}: failed to run: Error: Cannot find module ./absent.js`);
    expect(description).toContain(`${file}: failed\n`);
  });

  it("does not mistake gate state lines for evidence that quoted assertion text is a load failure", () => {
    const output = gateOutput(` FAIL  ${file} > MARKER_CASE\nAssertionError: MARKER_ASSERT\nExpected: ${quotes}\nReceived: not run: absent`);
    expect(splitRedTests(output).unrun).toBeNull();
    expect(splitRedTests(output).failing).toContain("MARKER_ASSERT");
  });
});
