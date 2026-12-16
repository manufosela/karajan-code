// HU-5803: kj review --staged accepts a diff's vitest files only on report evidence
// that their tests ran and passed, never on exit 0 alone.
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffTestsGate } from "../../src/review/diff-tests-gate.js";

let root;
const created = [];
const vitest = async () => ({ hasTests: true, framework: "vitest", language: "javascript" });
const isListing = (args) => (args[0] === "vitest" && args[1] === "list") || (args[0] === "jest" && args[1] === "--listTests");
const outputFileFrom = (args, cwd) => {
  for (let i = 0; i < args.length; i += 1) {
    if (/^--outputFile(?:\.[^=]+)?=/.test(args[i])) return resolve(cwd, args[i].slice(args[i].indexOf("=") + 1));
    if (/^--outputFile(?:\..+)?$/.test(args[i]) && args[i + 1]) return resolve(cwd, args[i + 1]);
  }
  return null;
};
const seed = (rel, text = "{}") => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), text); };
const entry = (cwd, file, assertions, status = "passed") => ({
  name: resolve(cwd, file),
  status,
  message: "",
  assertionResults: assertions.map((s) => (typeof s === "string" ? { status: s, failureMessages: s === "failed" ? ["AssertionError: MARKER_FAIL_HU5803"] : [] } : s)),
});
const writeJson = (p, data) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(data)); };
const vitestRun = ({ report, result = { exitCode: 0, stdout: "", stderr: "" }, list } = {}) => vi.fn(async (_cmd, args, opts = {}) => {
  const cwd = opts.cwd ?? root;
  if (isListing(args)) {
    const files = args.slice(2).filter((a) => !a.startsWith("-"));
    return { exitCode: 0, stdout: (list ? list(files, cwd) : files).join("\n"), stderr: "" };
  }
  const reportPath = outputFileFrom(args, cwd);
  if (reportPath) {
    created.push(reportPath);
    if (typeof report === "function") report(reportPath, cwd, args);
    else if (report !== undefined) writeJson(reportPath, report);
  }
  return typeof result === "function" ? result(args, cwd, reportPath) : result;
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-diff-tests-ev-")));
  seed("package.json", JSON.stringify({ devDependencies: { vitest: "1" } }));
});
afterEach(() => {
  for (const p of created.splice(0)) rmSync(p, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe("diffTestsGate vitest report evidence (HU-5803)", () => {
  it("accepts vitest files when every file has at least one passing test and none failing, noting evidence per file", async () => {
    const run = vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, "tests/a.test.js", ["passed"]), entry(cwd, "tests/b.test.js", ["passed", "skipped"])] }) });
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js", "tests/b.test.js"], detect: vitest, run });
    expect(out.rejection).toBeNull();
    expect(out.note).toContain("tests/a.test.js");
    expect(out.note).toContain("tests/b.test.js");
    expect(out.note).toMatch(/passed/i);
    expect(out.note).toMatch(/evidence/i);
  });

  it("rejects a vitest file with a failing assertion, even when vitest exited 0", async () => {
    const run = vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, "tests/good.test.js", ["passed"]), entry(cwd, "tests/bad.test.js", ["passed", "failed"], "failed")] }) });
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/good.test.js", "tests/bad.test.js"], detect: vitest, run });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    expect(out.rejection.issues[0].severity).toBe("high");
    expect(out.rejection.issues[0].description).toContain("tests/bad.test.js");
    expect(out.rejection.issues[0].description).toMatch(/fail/i);
  });

  it.each([
    ["all tests skipped", (cwd) => ({ testResults: [entry(cwd, "tests/empty.test.js", ["skipped"])] })],
    ["all tests todo", (cwd) => ({ testResults: [entry(cwd, "tests/empty.test.js", ["todo"])] })],
    ["only skipped and todo tests", (cwd) => ({ testResults: [entry(cwd, "tests/empty.test.js", ["skipped", "todo"])] })],
    ["no tests", (cwd) => ({ testResults: [entry(cwd, "tests/empty.test.js", [])] })],
    ["file absent from report", (cwd) => ({ testResults: [entry(cwd, "tests/other.test.js", ["passed"])] })],
  ])("rejects exit 0 when a diff file has %s, naming the file and state, never as passed", async (_label, makeReport) => {
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/empty.test.js"], detect: vitest, run: vitestRun({ report: (p, cwd) => writeJson(p, makeReport(cwd)) }) });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    expect(out.rejection.issues[0].description).toContain("tests/empty.test.js");
    expect(out.rejection.issues[0].description).toMatch(/insufficient evidence|not run/i);
    expect(out.rejection.issues[0].description).not.toMatch(/\bpassed\b/i);
  });

  it("writes each run's report to a fresh temporary file and ignores reports predating the run", async () => {
    const stale = JSON.stringify({ testResults: [entry(root, "tests/a.test.js", ["passed"])] });
    seed("report.json", stale);
    seed("vitest-report.json", stale);
    const paths = [];
    let existedBeforeFirst = null;
    const run1 = vitestRun({ report: (p, cwd) => { existedBeforeFirst = existsSync(p); paths.push(p); writeJson(p, { testResults: [entry(cwd, "tests/a.test.js", ["passed"])] }); } });
    const out1 = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js"], detect: vitest, run: run1 });
    const out2 = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js"], detect: vitest, run: vitestRun({ report: (p) => { paths.push(p); } }) });
    expect(out1.rejection).toBeNull();
    expect(paths).toHaveLength(2);
    expect(paths[0]).not.toBe(paths[1]);
    expect(existedBeforeFirst).toBe(false);
    expect(relative(root, paths[0]).startsWith("..")).toBe(true);
    expect(out2.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out2.rejection.issues[0].description).toContain("tests/a.test.js");
    expect(out2.rejection.issues[0].description).toMatch(/\bnot run\b/i);
  });

  it.each([
    ["jest", "javascript", "tests/a.test.js"],
    ["pytest", "python", "tests/test_a.py"],
  ])("keeps %s on exit code without requiring a report and notes exit code only visibly", async (framework, language, file) => {
    const out = await diffTestsGate({ projectDir: root, liveFiles: [file], detect: async () => ({ framework, language }), run: vitestRun({}) });
    expect(out.rejection).toBeNull();
    expect(out.note).toMatch(new RegExp(framework, "i"));
    expect(out.note).toMatch(/exit code/i);
  });

  it("distinguishes vitest evidence, exit-code-only runners, Playwright and unknown runners in one note", async () => {
    seed("packages/v/package.json", JSON.stringify({ devDependencies: { vitest: "1", "@playwright/test": "1" } }));
    seed("packages/v/playwright.config.ts", 'import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "./e2e" });\n');
    seed("packages/j/package.json");
    seed("packages/p/pyproject.toml", "[project]\nname = 'p'\n");
    seed("packages/g/package.json");
    const detect = async (dir) => (dir.endsWith("/v") ? { framework: "vitest", language: "javascript" }
      : dir.endsWith("/j") ? { framework: "jest", language: "javascript" }
        : dir.endsWith("/p") ? { framework: "pytest", language: "python" }
          : { framework: "go", language: "go" });
    const run = vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, "unit.test.js", ["passed"])] }) });
    const out = await diffTestsGate({
      projectDir: root,
      liveFiles: ["packages/v/unit.test.js", "packages/v/e2e/app.spec.ts", "packages/j/a.test.js", "packages/p/test_b.py", "packages/g/c_test.go"],
      detect,
      run,
    });
    expect(out.rejection).toBeNull();
    expect(out.note).toContain("packages/v/unit.test.js");
    expect(out.note).toMatch(/evidence/i);
    expect(out.note).toMatch(/jest/i);
    expect(out.note).toMatch(/pytest/i);
    expect(out.note).toMatch(/exit code/i);
    expect(out.note).toMatch(/Playwright.*not run/i);
    expect(out.note).toMatch(/no runner kj knows for go/i);
  });

  it("lets vitest config-unincluded files pass as not run, rejecting only included files absent from the report", async () => {
    const [kept, absent, leftOut] = ["tests/a.test.js", "tests/b.test.js", "tests/scenarios/slow.scenario.test.js"];
    const ok = await diffTestsGate({ projectDir: root, liveFiles: [kept, leftOut], detect: vitest, run: vitestRun({ list: () => [kept], report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, kept, ["passed"])] }) }) });
    expect(ok.rejection).toBeNull();
    expect(ok.note).toContain(kept);
    expect(ok.note).toMatch(/evidence/i);
    expect(ok.note).toContain(leftOut);
    expect(ok.note).toMatch(/\bnot run\b/i);
    const bad = await diffTestsGate({ projectDir: root, liveFiles: [kept, absent, leftOut], detect: vitest, run: vitestRun({ list: () => [kept, absent], report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, kept, ["passed"])] }) }) });
    expect(bad.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(bad.rejection.issues[0].description).toContain(absent);
    expect(bad.rejection.issues[0].description).toMatch(/insufficient evidence|not run/i);
    expect(bad.rejection.issues[0].description).not.toContain(leftOut);
  });

  it("aggregates multiple vitest project entries for the same file: pass if any passes and none fail or are unreadable", async () => {
    const file = "tests/multi.test.js";
    const out1 = await diffTestsGate({ projectDir: root, liveFiles: [file], detect: vitest, run: vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, file, ["passed"]), entry(cwd, file, ["skipped"])] }) }) });
    const out2 = await diffTestsGate({ projectDir: root, liveFiles: [file], detect: vitest, run: vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, file, ["skipped"]), entry(cwd, file, ["passed"])] }) }) });
    expect(out1.rejection).toBeNull();
    expect(out1.note).toContain(file);
    expect(out1.note).toMatch(/evidence/i);
    expect(out2.rejection).toBeNull();
    expect(out2.note).toContain(file);
    expect(out2.note).toMatch(/evidence/i);
  });

  it.each([
    ["failed assertion in first entry, passing in second", (cwd, f) => [entry(cwd, f, ["failed"], "failed"), entry(cwd, f, ["passed"])], /fail/i],
    ["failed entry status with no assertions alongside passing entry", (cwd, f) => [entry(cwd, f, [], "failed"), entry(cwd, f, ["passed"])], /fail/i],
    ["failed entry alongside unreadable entry (failed wins)", (cwd, f) => [{ name: resolve(cwd, f), status: "passed", assertionResults: null }, entry(cwd, f, [], "failed")], /fail/i],
    ["unreadable entry alongside passing entry", (cwd, f) => [entry(cwd, f, ["passed"]), { name: resolve(cwd, f), status: "passed", assertionResults: null }], /insufficient evidence/i],
    ["corrupt assertion item alongside passing entry", (cwd, f) => [{ name: resolve(cwd, f), status: "passed", assertionResults: [null] }, entry(cwd, f, ["passed"])], /insufficient evidence/i],
    ["all project entries skipped or todo", (cwd, f) => [entry(cwd, f, ["skipped"]), entry(cwd, f, ["todo"])], /insufficient evidence|not run/i],
  ])("handles multi-project entries with %s", async (_label, makeEntries, expectedState) => {
    const file = "tests/multi.test.js";
    const out = await diffTestsGate({ projectDir: root, liveFiles: [file], detect: vitest, run: vitestRun({ report: (p, cwd) => writeJson(p, { testResults: makeEntries(cwd, file) }) }) });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.rejection.issues[0].description).toContain(file);
    expect(out.rejection.issues[0].description).toMatch(expectedState);
  });

  it.each([
    ["non-zero exit", { exitCode: 1, stdout: "", stderr: "MARKER_NONZERO_HU5803" }],
    ["timeout", { exitCode: 143, timedOut: true, signal: "SIGKILL", stdout: "", stderr: "Command timed out" }],
    ["killed by signal", { exitCode: null, killed: true, signal: "SIGKILL", stdout: "", stderr: "Process killed by signal SIGKILL" }],
  ])("rejects on vitest %s even when the report shows passing files", async (_label, result) => {
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js"], detect: vitest, run: vitestRun({ report: (p, cwd) => writeJson(p, { testResults: [entry(cwd, "tests/a.test.js", ["passed"])] }), result }) });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    expect(out.rejection.issues[0].description).toContain("tests/a.test.js");
  });

  it.each([
    ["symlink to a valid passing report", (p, cwd) => { const t = join(root, "valid-target.json"); writeJson(t, { testResults: [entry(cwd, "tests/a.test.js", ["passed"]), entry(cwd, "tests/b.test.js", ["passed"])] }); mkdirSync(dirname(p), { recursive: true }); symlinkSync(t, p); }],
    ["directory instead of a regular file", (p) => mkdirSync(p, { recursive: true })],
    ["valid JSON larger than the size cap", (p, cwd) => { mkdirSync(dirname(p), { recursive: true }); const fd = openSync(p, "w"); writeSync(fd, JSON.stringify({ testResults: [entry(cwd, "tests/a.test.js", ["passed"]), entry(cwd, "tests/b.test.js", ["passed"])] })); const pad = Buffer.alloc(1024 * 1024, " "); for (let i = 0; i < 65; i += 1) writeSync(fd, pad); closeSync(fd); }],
    ["invalid truncated JSON", (p) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '{"testResults":['); }],
    ["empty report file", (p) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, ""); }],
    ["valid JSON missing testResults", (p) => writeJson(p, {})],
    ["valid JSON array instead of vitest object", (p) => writeJson(p, [])],
    ["valid JSON with non-array testResults", (p) => writeJson(p, { testResults: "not-an-array" })],
  ])("marks every vitest file in the group insufficient evidence (unreadable report) for %s", async (_label, writeBad) => {
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js", "tests/b.test.js"], detect: vitest, run: vitestRun({ report: writeBad }) });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    const { description } = out.rejection.issues[0];
    expect(description).toContain("tests/a.test.js");
    expect(description).toContain("tests/b.test.js");
    expect(description).toMatch(/insufficient evidence/i);
    expect(description).toMatch(/unreadable/i);
    expect(description).not.toMatch(/\bnot run\b/i);
  });

  it("distinguishes no report written (not run) from unreadable report (insufficient evidence) for every file of the group", async () => {
    const out = await diffTestsGate({ projectDir: root, liveFiles: ["tests/a.test.js", "tests/b.test.js"], detect: vitest, run: vitestRun({}) });
    expect(out.rejection).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(out.note).toBeNull();
    const { description } = out.rejection.issues[0];
    expect(description).toContain("tests/a.test.js");
    expect(description).toContain("tests/b.test.js");
    expect(description).toMatch(/\bnot run\b/i);
    expect(description).not.toMatch(/unreadable/i);
    expect(description).not.toMatch(/insufficient evidence/i);
  });
});
