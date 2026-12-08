// HU-5607: the reader of Dart's and Flutter's JSON reporter lines.
import { describe, expect, it } from "vitest";
import { readDartTests } from "../../src/test/dart-report.js";
import { done, expectFailure, lines, loaded, printOf, start } from "./_dart-events.js";

describe("readDartTests", () => {
  it("gives each test its suite's path, outcome, errors and prints, hidden load tests included", () => {
    const report = lines(...loaded("test/a_test.dart"), ...expectFailure(1), start(2, "widget"), printOf(2, "hello"), done(2, "success", { skipped: true }), { success: false, type: "done" });
    const base = { path: "test/a_test.dart", skipped: false, hidden: false, failure: false, errors: [], prints: [] };
    expect(readDartTests(report)).toEqual([
      { ...base, name: "loading test/a_test.dart", hidden: true, result: "success" },
      { ...base, name: "assertion", result: "failure", failure: true, errors: ["Expected: <2>\n  Actual: <1>\n"] },
      { ...base, name: "widget", result: "success", skipped: true, prints: ["hello"] },
    ]);
  });
  it("skips lines that are not JSON objects", () => {
    const report = `Building package...\n[{"event":"test.startedProcess"}]\nnull\n42\n{"truncated\n${lines(...loaded("t.dart"))}`;
    expect(readDartTests(report).map((t) => t.name)).toEqual(["loading t.dart"]);
  });
});
