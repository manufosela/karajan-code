// HU-5332: kj test picks the project's test runner for the tester's files and reads its report, without running anything here.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify, lastLines } from "../../src/test/red-check.js";

const files = ["tests/a.test.js", "-b.test.js"]; const reportFile = "/tmp/r.json";
describe("chooseRunner", () => {
  it("runs vitest, preferred over jest, on the files with a JSON report", () => {
    expect(chooseRunner({ pkg: { devDependencies: { vitest: "^4", jest: "^29" } }, reportFile }, files)).toEqual({ name: "vitest", command: "npx",
      args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/r.json", "tests/a.test.js", "./-b.test.js"] });
  });
  it("runs jest on the literal paths, writing no snapshot (HU-5340)", () => {
    expect(chooseRunner({ pkg: { dependencies: { jest: "^30" } }, reportFile }, files)).toEqual({ name: "jest", command: "npx",
      args: ["jest", "--ci", "--json", "--outputFile=/tmp/r.json", "--runTestsByPath", "tests/a.test.js", "./-b.test.js"] });
  });
  it("runs pytest with a junit report, leaving no cache nor bytecode (HU-5340)", () => {
    expect(chooseRunner({ python: "[project]\ndependencies = ['pytest>=8']\n", reportFile }, ["test_x.py", "-y_test.py"])).toEqual({ name: "pytest", command: "pytest",
      args: ["-p", "no:cacheprovider", "--rootdir=.", "--tb=long", "-o", "junit_family=xunit1", "--junitxml=/tmp/r.json", "test_x.py", "./-y_test.py"], env: { PYTHONDONTWRITEBYTECODE: "1" } });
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
describe("classify jest (HU-5340)", () => {
  const a = "/p/tests/a.test.js";
  const expectFail = { status: "failed", failureMessages: ["Error: expect(received).toBe(expected)"], failureDetails: [{ matcherResult: { pass: false } }] };
  const thrown = { status: "failed", failureMessages: ["Error: boom"], failureDetails: [{}] };
  const entry = (assertionResults, message = "  ● a › b\n\n    boom", status = "failed") => ({ name: a, status, message, assertionResults });
  const suite = (specifier, importer = "tests/a.test.js") => entry([], `  ● Test suite failed to run\n\n    Cannot find module '${specifier}' from '${importer}'\n\n      at x`);
  it.each([
    ["an expect failure", entry([expectFail, { status: "passed" }]), { verdict: "red", reason: "1 test(s) failed" }],
    ["a hook or other error only", entry([thrown]), { verdict: "unverified", reason: `${a}: the report could not tell an assertion from a hook error` }],
    ["a passing file", entry([{ status: "passed" }], "", "passed"), { verdict: "green" }],
    ["a suite that failed to run", entry([], "  ● Test suite failed to run\n\n    SyntaxError: x"), { verdict: "error", reason: `${a} failed to run: ● Test suite failed to run` }],
    ["a missing relative module", suite("../src/slug"), { verdict: "red", reason: "0 test(s) failed; missing module(s) not written yet: src/slug" }],
    ["a missing package", suite("slug"), { verdict: "error" }],
    ["a module another file imports", suite("./slug", "src/other.js"), { verdict: "error" }],
    ["a module outside the project", suite("../../out"), { verdict: "error" }],
  ])("%s", (_, file, expected) => {
    expect(classify({ runner: "jest", exitCode: 1, report: { testResults: [file] }, files: ["tests/a.test.js"], root: "/p" })).toMatchObject(expected);
  });
  it("errors on a file absent from the report, or with no report", () => {
    expect(classify({ runner: "jest", exitCode: 1, report: { testResults: [] }, files: [a] })).toEqual({ verdict: "error", reason: `${a} is not in the report` });
    expect(classify({ runner: "jest", exitCode: 1, report: null, files: [a] }).reason).toBe("jest wrote no report (exit 1)");
  });
});
describe("classify pytest (HU-5340)", () => {
  const xml = (...cases) => `<?xml version="1.0"?><testsuites><testsuite name="pytest">${cases.join("")}</testsuite></testsuites>`;
  const tc = (inner = "", classname = "tests.test_a", file = "tests/test_a.py") => `<testcase classname="${classname}" name="t" file="${file}">${inner}</testcase>`;
  const failure = (kind) => tc(`<failure message="x">def test():\n\n/p/tests/test_a.py:8: ${kind}</failure>`);
  const collection = (text) => tc(`<error message="collection failure">${text}</error>`, "");
  const judged = (report, exitCode = 1) => classify({ runner: "pytest", exitCode, report, files: ["tests/test_a.py"], root: "/p" });
  it.each([
    ["an assertion", xml(failure("AssertionError"), tc()), { verdict: "red", reason: "1 test(s) failed" }],
    ["pytest.fail", xml(failure("Failed")), { verdict: "red" }],
    ["a NameError", xml(failure("NameError")), { verdict: "unverified" }],
    ["a setup error", xml(failure("AssertionError"), tc('<error message="failed on setup with x">E</error>')), { verdict: "error" }],
    ["a collection ModuleNotFoundError", xml(collection("E ModuleNotFoundError: No module named &apos;slug&apos;")), { verdict: "unverified", reason: "tests/test_a.py imports a module that does not exist yet or is not installed" }],
    ["another collection error", xml(collection("E SyntaxError: x")), { verdict: "error" }],
    ["no testcase for the file", xml(tc("", "tests.test_b", "tests/test_b.py")), { verdict: "unverified", reason: "pytest's report has no test for tests/test_a.py" }],
    ["only passing tests", xml(tc()), { verdict: "green" }],
  ])("%s", (_, report, expected) => expect(judged(report)).toMatchObject(expected));
  it("is green on exit 0, errors on exit 3, 4 and 5 in pytest's words, and without a report", () => {
    expect(judged(null, 0).verdict).toBe("green");
    expect([3, 4, 5].map((code) => judged(xml(failure("AssertionError")), code))).toEqual(["internal error", "usage error", "no tests collected"].map((w) => ({ verdict: "error", reason: `pytest: ${w}` })));
    expect(judged(null, 2)).toEqual({ verdict: "error", reason: "pytest wrote no report (exit 2)" });
  });
  it("is never red on exit 2, an interrupted run, though it still tells why a file did not run", () => {
    expect(judged(xml(failure("AssertionError")), 2)).toEqual({ verdict: "error", reason: "pytest: interrupted" });
    expect(judged(xml(collection("E ModuleNotFoundError: No module named &apos;slug&apos;")), 2)).toEqual({ verdict: "unverified", reason: "tests/test_a.py imports a module that does not exist yet or is not installed" });
    expect(judged(xml(collection("E SyntaxError: x")), 2)).toEqual({ verdict: "error", reason: "tests/test_a.py: collection failure" });
  });
});
describe("lastLines", () => {
  it("keeps the last 20 lines", () => expect(lastLines(`${Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n")}\n`).split("\n")).toEqual(Array.from({ length: 20 }, (_, i) => `l${i + 10}`)));
});
