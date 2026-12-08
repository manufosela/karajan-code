// HU-5607: kj test picks dart or flutter for the tester's .dart files and reads their JSON reporter lines.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify } from "../../src/test/red-check.js";
import { done, errorOf, expectFailure, lines, loaded, printOf, start, suite } from "./_dart-events.js";

describe("chooseRunner dart and flutter", () => {
  const has = (name) => name === "pubspec.yaml";
  const chosen = (pubspec, files = ["test/a_test.dart", "-b_test.dart"]) => chooseRunner({ pkg: { devDependencies: { vitest: "^4" } }, has, source: () => pubspec, reportFile: "/tmp/r" }, files);
  const args = ["test", "--file-reporter", "json:/tmp/r", "test/a_test.dart", "./-b_test.dart"];
  it("runs dart, before vitest, when the pubspec declares no Flutter SDK", () => {
    expect(chosen("name: x\ndev_dependencies:\n  test: ^1.26.0\n")).toEqual({ name: "dart", command: "dart", args });
  });
  it("runs flutter when the pubspec declares the Flutter SDK dependency", () => {
    expect(chosen("dependencies:\n  flutter:\n    sdk: flutter\n")).toEqual({ name: "flutter", command: "flutter", args });
  });
  it("falls through with a non-.dart file or no pubspec", () => {
    expect(chosen("name: x\n", ["test/a_test.dart", "a.test.js"])).toMatchObject({ name: "vitest" });
    expect(chooseRunner({ reportFile: "/tmp/r" }, ["test/a_test.dart"])).toBeNull();
  });
});
describe("classify dart and flutter", () => {
  const A = "test/a_test.dart";
  const judged = (events, over = {}) => classify({ runner: "dart", exitCode: 1, report: lines(...events), files: [A], root: "/p", ...over });
  const one = (...events) => [...loaded(A), start(1, "t"), ...events];
  const thrown = (type) => printOf(1, `══╡ EXCEPTION CAUGHT BY FLUTTER TEST FRAMEWORK ╞═══\nThe following ${type} was thrown running a test:\nx\n`);
  const widget = (...types) => one(...types.map(thrown), errorOf(1, "Test failed. See exception logs above.", false), done(1, "error"));
  const untold = { verdict: "unverified", reason: `${A}: the report could not tell an assertion from a hook error` };
  const red = { verdict: "red", reason: "1 test(s) failed" };
  const absent = { verdict: "unverified", reason: `dart's report has no test for ${A}` };
  it.each([
    ["an expect failure", [...loaded(A), ...expectFailure(1)], red],
    ["a fail()", one(errorOf(1, "nope", true), done(1, "failure")), red],
    ["a StateError", one(errorOf(1, "Bad state: boom", false), done(1, "error")), untold],
    ["a StateError beside an assertion", [...one(errorOf(1, "Bad state: boom", false), done(1, "error")), ...expectFailure(2)], untold],
    ["a throwing setUp", one(errorOf(1, "Bad state: setUp", false), done(1, "error")), untold],
    ["a widget test's TestFailure", widget("TestFailure"), red],
    ["a widget test's StateError", widget("StateError"), untold],
    ["a widget test with a TestFailure and a StateError", widget("TestFailure", "StateError"), untold],
    ["an expect failure plus a throwing tearDown", one(errorOf(1, "Expected: <2>\n  Actual: <1>\n", true), errorOf(1, "Bad state: teardown boom", false), done(1, "error")), untold],
    ["a widget test's TestFailure plus a separate StateError", one(thrown("TestFailure"), errorOf(1, "Test failed. See exception logs above.", false), errorOf(1, "Bad state: boom", false), done(1, "error")), untold],
    ["a passing file",one(done(1, "success")), { verdict: "green", reason: `${A} has no failing test` }],
    ["a skipped-only file", one(done(1, "success", { skipped: true })), { verdict: "error", reason: `${A}: no test ran` }],
    ["a file with no suite", loaded("test/other_test.dart"), absent],
    ["a suite with no visible test", loaded(A), absent],
  ])("%s", (_, events, expected) => expect(judged(events)).toEqual(expected));
  it("keeps a file that failed to load unverified, naming it and why", () => {
    const why = "test/a_test.dart:2:8: Error: Error when reading 'lib/calculator.dart': No such file or directory";
    const events = [suite(0, A), start(7, `loading ${A}`), errorOf(7, `Failed to load "${A}":\n${why}\nmore`, false), done(7, "error")];
    expect(judged(events)).toEqual({ verdict: "unverified", reason: `${A} failed to load (does it compile?): ${why}` });
  });
  it("matches Flutter's absolute suite paths", () => {
    expect(judged([...loaded("/p/test/a_test.dart"), ...expectFailure(1)], { runner: "flutter" })).toEqual(red);
  });
  it("judges a passed run from its report too", () => {
    expect(judged(one(done(1, "success")), { exitCode: 0 })).toEqual({ verdict: "green", reason: "the run passed" });
    expect(judged(loaded(A), { exitCode: 0 })).toEqual(absent);
  });
  it("tells a missing report by the exit code", () => {
    expect(classify({ runner: "flutter", exitCode: 1, report: null, files: [A] })).toEqual({ verdict: "unverified", reason: "flutter wrote no report (exit 1)" });
    expect(classify({ runner: "dart", exitCode: 0, report: null, files: [A] })).toEqual({ verdict: "error", reason: "dart wrote no report (exit 0)" });
  });
});
