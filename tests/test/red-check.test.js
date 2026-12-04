// HU-5332: kj test picks the project's test runner for the tester's files and reads its report, without running anything here.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify, lastLines } from "../../src/test/red-check.js";

const files = ["tests/a.test.js", "-b.test.js"]; const reportFile = "/tmp/r.json";
describe("chooseRunner", () => {
  it("detects vitest, then jest, in the package, each writing a JSON report, then pytest in the Python manifests", () => {
    expect(chooseRunner({ pkg: { devDependencies: { vitest: "^4", jest: "^29" } }, reportFile }, files)).toEqual({ name: "vitest", command: "npx",
      args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/r.json", "tests/a.test.js", "./-b.test.js"] });
    expect(chooseRunner({ pkg: { dependencies: { jest: "^29" } }, reportFile }, files).args).toEqual(["jest", "--json", "--outputFile=/tmp/r.json", "tests/a.test.js", "./-b.test.js"]);
    expect(chooseRunner({ python: "[project]\ndependencies = ['pytest>=8']\n", reportFile }, ["test_x.py"])).toEqual({ name: "pytest", command: "pytest", args: ["--junitxml=/tmp/r.json", "test_x.py"] });
  });
  it("knows no runner without a pin, a known Node runner or pytest", () => {
    expect([chooseRunner({ pkg: { devDependencies: { mocha: "^10" } }, python: "requests\n" }, files), chooseRunner({}, files)]).toEqual([null, null]);
  });
});
describe("classify", () => {
  const [a, b] = ["/p/tests/a.test.js", "/p/tests/b.test.js"]; const report = (...testResults) => ({ testResults });
  const entry = (name, over = {}) => ({ name, status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: expected 1 to be 2"] }, { status: "passed" }], ...over });
  const only = (status) => entry(b, { status: "passed", assertionResults: status ? [{ status }] : [] });
  const tc = (classname, child) => `<testcase classname="${classname}" name="t"${child ? `>${child}</testcase>` : "/>"}`;
  const junit = (...cases) => `<?xml version="1.0"?><testsuites><testsuite name="pytest" tests="${cases.length}">${cases.join("")}</testsuite></testsuites>`;
  const [F, E, S, X, Y] = ["<failure message='x'/>", "<error message='x'/>", "<skipped message='x'/>", "tests/test_x.py", "tests/test_y.py"];
  it.each([
    ["vitest", 1, report(entry("/p/tests/../tests/a.test.js")), [a], { verdict: "red", reason: "1 test(s) failed" }],
    ["jest", 1, report(entry(a, { message: "expect(x).toBe(1)" })), [a], { verdict: "red" }], // jest's message holds assertion failures
    ["vitest", 1, report(entry(a)), ["tests/a.test.js"], { verdict: "red" }, "/p"],
    ["jest", 1, report(entry(a), entry("/p/tests/a.test.js.bak", { assertionResults: [] })), [a], { verdict: "red" }], // only the tester's files, by exact path
    ["pytest", 1, junit(tc("tests.test_x", F), tc("tests.test_x.TestA", F), tc("tests.test_x"), tc("tests.test_y", F)), [X, Y], { verdict: "red", reason: "3 test(s) failed" }],
    ...["vitest", "jest"].map((r) => [r, 0, null, [a], { verdict: "green", reason: "the run passed" }]),
    ["pytest", 0, junit(tc("tests.test_x")), [X], { verdict: "green", reason: `${X} has no failing test` }],
    // per file: a green, skipped-only or empty file does not ride on another file's failure
    ["vitest", 1, report(entry(a), only("passed")), [a, b], { verdict: "green", reason: `${b} has no failing test` }],
    ...[["vitest", "skipped"], ["jest", null]].map(([r, s]) => [r, 1, report(entry(a), only(s)), [a, b], { verdict: "error", reason: `${b}: no test ran` }]),
    ["pytest", 1, junit(tc("tests.test_x", F), tc("tests.test_y", S)), [X, Y], { verdict: "error", reason: `${Y}: no test ran` }],
    ["pytest", 1, junit(tc("tests.test_x", F), tc("tests.test_y")), [X, Y], { verdict: "green", reason: `${Y} has no failing test` }],
    ...[[tc("", F)], [tc("test_x", F)], [tc("tests.test_x", F)]].map((cases, i) => ["pytest", 1, junit(...cases), i < 2 ? [X] : [X, Y],
      { verdict: "unverified", reason: "pytest's report does not say which file each test is in" }]),
    ["vitest", 1, report(entry(a), entry(b, { message: "Failed to load url ./x\nstack", assertionResults: [] })), [a, b], { verdict: "error", reason: `${b} failed to run: Failed to load url ./x` }],
    ["vitest", 1, null, [a], { reason: "vitest wrote no report (exit 1)" }],
    ...["vitest", "jest"].map((r) => [r, 1, report(entry(a), entry(b, { assertionResults: [{ status: "failed", failureMessages: ["Error: beforeEach boom\n at x"] }] })), [a, b], { verdict: "unverified", reason: `${b}: the report could not tell an assertion from a hook error` }]), // a throwing hook fails tests, never red
    ["vitest", null, report(entry(a)), [a], { verdict: "error", reason: "the runner did not finish (killed, timed out or not started)" }],
    ...[[{ message: "Hook beforeAll failed" }, "Hook beforeAll failed"], [{ failureMessage: "afterAll: boom" }, "afterAll: boom"]].map(([over, m]) => ["vitest", 1, report(entry(a, over)), [a], { reason: `${a} failed to run: ${m}` }]),
    ...["vitest", "jest"].map((r) => [r, 1, report(entry(a)), [a, b], { reason: `${b} is not in the report` }]),
    ["jest", 1, report(entry(a, { message: "Cannot find module", assertionResults: [] })), [a], { reason: `${a} failed to run: Cannot find module` }],
    ...[[E], [F, E]].map((c) => ["pytest", 1, junit(...c.map((child) => tc("tests.test_x", child))), [X], { verdict: "error", reason: "pytest: 1 error(s) in collection, setup or teardown" }]),
    ["pytest", 0, junit(), [X], { reason: "no test ran" }],
    ...[null, "<html>", "<testsuites>"].map((xml) => ["pytest", 1, xml, [X], { reason: "pytest wrote no readable report" }]),
    ...Object.entries({ 2: "interrupted", 3: "internal error", 4: "usage error", 5: "no tests collected", 9: "exit 9" })
      .map(([code, why]) => ["pytest", Number(code), junit(tc("tests.test_x", F)), [X], { reason: `pytest: ${why}` }]),
  ])("%s exit %s: %j for %j is %j", (runner, exitCode, rep, files, expected, root) => {
    expect(classify({ runner, exitCode, report: rep, files, root })).toMatchObject(expected);
  });
});
describe("lastLines", () => {
  it("keeps the last 20 lines", () => expect(lastLines(`${Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n")}\n`).split("\n")).toEqual(Array.from({ length: 20 }, (_, i) => `l${i + 10}`)));
});
