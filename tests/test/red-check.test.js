// HU-5332: kj test picks the project's test runner for the tester's files and reads its report, without running anything here.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify, lastLines } from "../../src/test/red-check.js";

const files = ["tests/a.test.js", "-b.test.js"]; const reportFile = "/tmp/r.json";
describe("chooseRunner", () => {
  it("runs vitest on the files with a JSON report; names jest, then pytest, with no command (HU-5340)", () => {
    expect(chooseRunner({ pkg: { devDependencies: { vitest: "^4", jest: "^29" } }, reportFile }, files)).toEqual({ name: "vitest", command: "npx",
      args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/r.json", "tests/a.test.js", "./-b.test.js"] });
    expect(chooseRunner({ pkg: { dependencies: { jest: "^29" } }, reportFile }, files)).toEqual({ name: "jest" });
    expect(chooseRunner({ python: "[project]\ndependencies = ['pytest>=8']\n", reportFile }, ["test_x.py"])).toEqual({ name: "pytest" });
  });
  it("knows no runner without a known Node runner or pytest", () => {
    expect([chooseRunner({ pkg: { devDependencies: { mocha: "^10" } }, python: "requests\n" }, files), chooseRunner({}, files)]).toEqual([null, null]);
  });
});
describe("classify", () => {
  const [a, b] = ["/p/tests/a.test.js", "/p/tests/b.test.js"]; const report = (...testResults) => ({ testResults });
  const entry = (name, over = {}) => ({ name, status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: expected 1 to be 2"] }, { status: "passed" }], ...over });
  const only = (status) => entry(b, { status: "passed", assertionResults: status ? [{ status }] : [] });
  it.each([
    [1, report(entry("/p/tests/../tests/a.test.js")), [a], { verdict: "red", reason: "1 test(s) failed" }],
    [1, report(entry(a)), ["tests/a.test.js"], { verdict: "red" }, "/p"],
    [1, report(entry(a), entry("/p/tests/a.test.js.bak", { assertionResults: [] })), [a], { verdict: "red" }], // only the tester's files, by exact path
    [0, null, [a], { verdict: "green", reason: "the run passed" }],
    // per file: a green, skipped-only or empty file does not ride on another file's failure
    [1, report(entry(a), only("passed")), [a, b], { verdict: "green", reason: `${b} has no failing test` }],
    ...["skipped", null].map((s) => [1, report(entry(a), only(s)), [a, b], { verdict: "error", reason: `${b}: no test ran` }]),
    [1, report(entry(a), entry(b, { message: "Failed to load url ./x\nstack", assertionResults: [] })), [a, b], { verdict: "error", reason: `${b} failed to run: Failed to load url ./x` }],
    [1, null, [a], { reason: "vitest wrote no report (exit 1)" }],
    [1, report(entry(a), entry(b, { assertionResults: [{ status: "failed", failureMessages: ["Error: beforeEach boom\n at x"] }] })), [a, b], { verdict: "unverified", reason: `${b}: the report could not tell an assertion from a hook error` }], // a throwing hook fails tests, never red
    [null, report(entry(a)), [a], { verdict: "error", reason: "the runner did not finish (killed, timed out or not started)" }],
    [1, report(entry(a, { message: "Hook beforeAll failed" })), [a], { reason: `${a} failed to run: Hook beforeAll failed` }],
    [1, report(entry(a)), [a, b], { reason: `${b} is not in the report` }],
    [1, report(entry(a, { status: "failed", assertionResults: [] })), [a], { reason: `${a} failed to run: ` }],
  ])("exit %s: %j for %j is %j", (exitCode, rep, files, expected, root) => {
    expect(classify({ exitCode, report: rep, files, root })).toMatchObject(expected);
  });
});
describe("lastLines", () => {
  it("keeps the last 20 lines", () => expect(lastLines(`${Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n")}\n`).split("\n")).toEqual(Array.from({ length: 20 }, (_, i) => `l${i + 10}`)));
});
