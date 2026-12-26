// HU-6127: classify({ everyTest: true }) refuses a green run when any runner readsEachTest names reports a test that did not run.
import { describe, expect, it } from "vitest";
import { classify, readsEachTest } from "../../src/test/red-check.js";

const root = "/p";
const jestEntry = (assertionResults) => ({ testResults: [{ name: `${root}/tests/a.test.js`, status: "passed", message: "", assertionResults }] });
const mochaEntry = (title) => ({ title, fullTitle: title, file: `${root}/a.spec.js`, err: {} });
const nodeLine = (skip) => JSON.stringify({ result: "pass", file: `${root}/a.test.js`, name: skip ? "s" : "t", nesting: 0, suite: false, skip, assertion: false });
const pytestXml = (...cases) => `<?xml version="1.0"?><testsuites><testsuite name="pytest">${cases.join("")}</testsuite></testsuites>`;
const pytestCase = (inner = "") => `<testcase classname="tests.test_a" name="t" file="tests/test_a.py">${inner}</testcase>`;

const REPORTS = [
  ["jest", "tests/a.test.js", jestEntry([{ status: "passed" }, { status: "passed" }]), jestEntry([{ status: "passed" }, { status: "pending" }])],
  ["mocha", "a.spec.js", { tests: [mochaEntry("a"), mochaEntry("b")], passes: [mochaEntry("a"), mochaEntry("b")], failures: [], pending: [] },
    { tests: [mochaEntry("a"), mochaEntry("b")], passes: [mochaEntry("a")], failures: [], pending: [mochaEntry("b")] }],
  ["node-test", "a.test.js", [nodeLine(false), nodeLine(false)].join("\n"), [nodeLine(false), nodeLine(true)].join("\n")],
  ["pytest", "tests/test_a.py", pytestXml(pytestCase(), pytestCase()), pytestXml(pytestCase(), pytestCase("<skipped/>"))],
];

describe("readsEachTest", () => {
  it.each(["vitest", "jest", "mocha", "node-test", "pytest"])("is true for %s", (runner) => {
    expect(readsEachTest(runner)).toBe(true);
  });

  it.each(["phpunit", "go", "toString"])("is false for %s", (runner) => {
    expect(readsEachTest(runner)).toBe(false);
  });
});

describe("classify everyTest", () => {
  it.each(REPORTS)("is green for %s when every test passed", (runner, file, allPassed) => {
    expect(classify({ everyTest: true, proveGreen: true, runner, exitCode: 0, report: allPassed, files: [file], root })).toEqual({ verdict: "green", reason: "the run passed" });
  });

  it.each(REPORTS)("errors for %s when one passed and one skipped", (runner, file, _, oneSkipped) => {
    const result = classify({ everyTest: true, proveGreen: true, runner, exitCode: 0, report: oneSkipped, files: [file], root });
    expect(result.verdict).toBe("error");
    expect(result.reason).toContain(file);
    expect(result.reason).toMatch(/did not run/);
  });

  it.each(REPORTS)("stays green for %s without everyTest even when one test is skipped", (runner, file, _, oneSkipped) => {
    expect(classify({ proveGreen: true, runner, exitCode: 0, report: oneSkipped, files: [file], root })).toEqual({ verdict: "green", reason: "the run passed" });
  });
});
