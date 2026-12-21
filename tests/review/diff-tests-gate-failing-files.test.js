// HU-5950: when a vitest run of the diff's test files fails, the rejection names only
// the failing file(s) and their error, not every passing file of the same run.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffTestsGate } from "../../src/review/diff-tests-gate.js";

let root;
const created = [];
const FIVE = ["tests/one.test.js", "tests/two.test.js", "tests/three.test.js", "tests/four.test.js", "tests/five.test.js"];
const vitest = async () => ({ hasTests: true, framework: "vitest", language: "javascript" });
const isListing = (args) => (args[0] === "vitest" && args[1] === "list") || (args[0] === "jest" && args[1] === "--listTests");
const outputFileFrom = (args, cwd) => {
  for (let i = 0; i < args.length; i += 1) {
    if (/^--outputFile(?:\.[^=]+)?=/.test(args[i])) return resolve(cwd, args[i].slice(args[i].indexOf("=") + 1));
    if (/^--outputFile(?:\..+)?$/.test(args[i]) && args[i + 1]) return resolve(cwd, args[i + 1]);
  }
  return null;
};
const seed = (rel, text = "{}") => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const entry = (cwd, file, assertions, { status = "passed", message = "", failure = "AssertionError: MARKER_FAIL_HU5950" } = {}) => ({
  name: resolve(cwd, file),
  status,
  message,
  assertionResults: assertions.map((s) => ({ status: s, failureMessages: s === "failed" ? [failure] : [] })),
});
const writeJson = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data));
};
const vitestRun = ({ report, result } = {}) => vi.fn(async (_cmd, args, opts = {}) => {
  const cwd = opts.cwd ?? root;
  if (isListing(args)) {
    const files = args.slice(2).filter((a) => !a.startsWith("-"));
    return { exitCode: 0, stdout: files.join("\n"), stderr: "" };
  }
  const reportPath = outputFileFrom(args, cwd);
  if (reportPath) {
    created.push(reportPath);
    if (typeof report === "function") report(reportPath, cwd, args);
    else if (report !== undefined) writeJson(reportPath, report);
  }
  return result;
});
const defaultStdout = (files, failing) => [
  ...files.map((f) => (failing.includes(f) ? ` ❯ ${f} (1 test | 1 failed) 4ms` : ` ✓ ${f} (1 test) 2ms`)),
  ` Test Files  ${failing.length} failed | ${files.length - failing.length} passed (${files.length})`,
].join("\n");
const fiveReport = (files, overrides = {}) => (p, cwd) => writeJson(p, {
  testResults: files.map((file) => {
    const custom = overrides[file];
    return custom ? entry(cwd, file, custom.assertions, custom) : entry(cwd, file, ["passed"]);
  }),
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-diff-tests-fail-")));
  seed("package.json", JSON.stringify({ devDependencies: { vitest: "1" } }));
});
afterEach(() => {
  for (const p of created.splice(0)) rmSync(p, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe("diffTestsGate names only failing vitest files (HU-5950)", () => {
  it("names only the one failing file and its error when one of five vitest files fails", async () => {
    const err = "AssertionError: expected MARKER_ACTUAL_HU5950 to be MARKER_EXPECTED_HU5950";
    const run = vitestRun({
      report: fiveReport(FIVE, { "tests/three.test.js": { assertions: ["failed"], status: "failed", failure: err } }),
      result: { exitCode: 1, stdout: defaultStdout(FIVE, ["tests/three.test.js"]), stderr: `FAIL tests/three.test.js > checks\n${err}` },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: FIVE, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/1 test file\(s\)/);
    expect(headline).not.toMatch(/5 test file\(s\)/);
    expect(headline).toContain("tests/three.test.js");
    expect(description).toContain("tests/three.test.js");
    expect(description).toContain("MARKER_ACTUAL_HU5950");
    expect(description).toContain("MARKER_EXPECTED_HU5950");
    expect(description).not.toContain("tests/one.test.js");
    expect(description).not.toContain("tests/two.test.js");
    expect(description).not.toContain("tests/four.test.js");
    expect(description).not.toContain("tests/five.test.js");
  });

  it("names every failing file and its error when two of five vitest files fail", async () => {
    const errTwo = "AssertionError: MARKER_ERR_TWO_HU5950";
    const errFive = "AssertionError: MARKER_ERR_FIVE_HU5950";
    const run = vitestRun({
      report: fiveReport(FIVE, {
        "tests/two.test.js": { assertions: ["failed"], status: "failed", failure: errTwo },
        "tests/five.test.js": { assertions: ["failed"], status: "failed", failure: errFive },
      }),
      result: {
        exitCode: 1,
        stdout: defaultStdout(FIVE, ["tests/two.test.js", "tests/five.test.js"]),
        stderr: `FAIL tests/two.test.js > a\n${errTwo}\nFAIL tests/five.test.js > b\n${errFive}`,
      },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: FIVE, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/2 test file\(s\)/);
    expect(headline).not.toMatch(/5 test file\(s\)/);
    expect(headline).toContain("tests/two.test.js");
    expect(headline).toContain("tests/five.test.js");
    expect(description).toContain("MARKER_ERR_TWO_HU5950");
    expect(description).toContain("MARKER_ERR_FIVE_HU5950");
    expect(description).not.toContain("tests/one.test.js");
    expect(description).not.toContain("tests/three.test.js");
    expect(description).not.toContain("tests/four.test.js");
  });

  it("names only the failing file when one of five suites fails to load without assertion results", async () => {
    const files = ["tests/one.test.js", "tests/two.test.js", "tests/broken.test.js", "tests/four.test.js", "tests/five.test.js"];
    const err = "Error: Cannot find module './MARKER_MISSING_HU5950.js'";
    const run = vitestRun({
      report: fiveReport(files, { "tests/broken.test.js": { assertions: [], status: "failed", message: err } }),
      result: { exitCode: 1, stdout: defaultStdout(files, ["tests/broken.test.js"]), stderr: `FAIL tests/broken.test.js\n${err}` },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: files, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/1 test file\(s\)/);
    expect(headline).toContain("tests/broken.test.js");
    expect(description).toContain("MARKER_MISSING_HU5950");
    expect(description).not.toContain("tests/one.test.js");
    expect(description).not.toContain("tests/two.test.js");
    expect(description).not.toContain("tests/four.test.js");
    expect(description).not.toContain("tests/five.test.js");
  });

  it("names both the failing file and an unproven skipped file, never the three passing files", async () => {
    const err = "AssertionError: MARKER_MIXED_FAIL_HU5950";
    const run = vitestRun({
      report: fiveReport(FIVE, {
        "tests/three.test.js": { assertions: ["failed"], status: "failed", failure: err },
        "tests/four.test.js": { assertions: ["skipped"] },
      }),
      result: { exitCode: 1, stdout: defaultStdout(FIVE, ["tests/three.test.js"]), stderr: `FAIL tests/three.test.js > bad\n${err}` },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: FIVE, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).not.toMatch(/5 test file\(s\)/);
    expect(description).toContain("tests/three.test.js");
    expect(description).toContain("MARKER_MIXED_FAIL_HU5950");
    expect(description).toContain("tests/four.test.js");
    expect(description).not.toContain("tests/one.test.js");
    expect(description).not.toContain("tests/two.test.js");
    expect(description).not.toContain("tests/five.test.js");
  });

  it("names the failing file with its repo-relative path inside a monorepo package, not its passing siblings", async () => {
    seed("packages/sub/package.json", JSON.stringify({ devDependencies: { vitest: "1" } }));
    const pkgFiles = FIVE.map((f) => `packages/sub/${f}`);
    const err = "AssertionError: MARKER_PKG_FAIL_HU5950";
    const run = vitestRun({
      report: fiveReport(FIVE, { "tests/three.test.js": { assertions: ["failed"], status: "failed", failure: err } }),
      result: { exitCode: 1, stdout: defaultStdout(FIVE, ["tests/three.test.js"]), stderr: `FAIL tests/three.test.js > pkg\n${err}` },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: pkgFiles, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/1 test file\(s\)/);
    expect(headline).toContain("packages/sub/tests/three.test.js");
    expect(description).toContain("MARKER_PKG_FAIL_HU5950");
    expect(description).not.toContain("packages/sub/tests/one.test.js");
    expect(description).not.toContain("packages/sub/tests/two.test.js");
    expect(description).not.toContain("packages/sub/tests/four.test.js");
    expect(description).not.toContain("packages/sub/tests/five.test.js");
  });

  it("falls back to naming every file of the run when vitest exits non-zero without writing a report", async () => {
    const run = vitestRun({ result: { exitCode: 1, stdout: "", stderr: "Error: MARKER_CRASH_HU5950" } });
    const out = await diffTestsGate({ projectDir: root, liveFiles: FIVE, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/5 test file\(s\)/);
    expect(description).toContain("tests/one.test.js");
    expect(description).toContain("tests/five.test.js");
    expect(description).toContain("MARKER_CRASH_HU5950");
  });

  it("falls back to naming the run's files when vitest exits non-zero even though every file in the report passed", async () => {
    const run = vitestRun({
      report: fiveReport(FIVE),
      result: { exitCode: 1, stdout: "", stderr: "Error: MARKER_TEARDOWN_HU5950" },
    });
    const out = await diffTestsGate({ projectDir: root, liveFiles: FIVE, detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    const { description } = out.rejection.issues[0];
    expect(description).not.toMatch(/\b0 test file\(s\)/);
    expect(description).toContain("tests/one.test.js");
    expect(description).toContain("MARKER_TEARDOWN_HU5950");
  });
});
