// HU-5611: kj test picks mocha or node:test for a JavaScript project and judges each tester file from its report.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chooseRunner, classify } from "../../src/test/red-check.js";

const REPORTER = fileURLToPath(new URL("../../src/test/node-test-reporter.js", import.meta.url));
const chosen = (pkg) => chooseRunner({ pkg, reportFile: "/p/report" }, ["test/a.spec.js"]);

describe("chooseRunner mocha and node:test", () => {
  it("runs mocha with the JSON reporter into the report file", () => {
    expect(chosen({ devDependencies: { mocha: "^11" } })).toEqual({ name: "mocha", command: "npx", args: ["mocha", "--reporter", "json", "--reporter-option", "output=/p/report", "test/a.spec.js"] });
  });
  it.each(["node --test", "node --test --experimental-x"])("runs node with kj's reporter when scripts.test is %s", (test) => {
    expect(chosen({ scripts: { test } })).toEqual({ name: "node-test", command: "node", args: ["--test", `--test-reporter=${REPORTER}`, "--test-reporter-destination=/p/report", "test/a.spec.js"] });
  });
  it("keeps vitest first and jest before mocha; another script is no node:test", () => {
    expect(chosen({ devDependencies: { vitest: "1", jest: "1", mocha: "1" } }).name).toBe("vitest");
    expect(chosen({ devDependencies: { jest: "1", mocha: "1" } }).name).toBe("jest");
    expect(chosen({ scripts: { test: "node run.js && other --test" } })).toBeNull();
  });
});

const entry = (title, file, err = {}) => ({ title, fullTitle: title, file: `/p/${file}`, err });
const ASSERT = { stack: "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n1 !== 2\n", message: "x" };
const BOOM = { stack: "TypeError: boom\n    at x", message: "boom" };
const mocha = ({ tests = [], passes = [], failures = tests.filter((t) => t.err.stack) }, exitCode = failures.length, files = ["a.spec.js"]) =>
  classify({ runner: "mocha", exitCode, report: { tests, passes, failures, pending: [] }, files, root: "/p" });

describe("classify mocha", () => {
  const passed = entry("passes", "a.spec.js");
  it("is red on a failed assertion", () => {
    expect(mocha({ tests: [entry("assertion", "a.spec.js", ASSERT), passed], passes: [passed] })).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it("is unverified on any other failure, beside an assertion too", () => {
    expect(mocha({ tests: [entry("assertion", "a.spec.js", ASSERT), entry("throws", "a.spec.js", BOOM)] }).verdict).toBe("unverified");
  });
  it.each(['"before each" hook for "after hook"', '"after all" hook in "suite"', '"before each" hook: seed for "x"'])("is unverified when the hook %s fails", (title) => {
    expect(mocha({ tests: [entry("assertion", "a.spec.js", ASSERT)], failures: [entry(title, "a.spec.js", BOOM)] })).toEqual({ verdict: "unverified", reason: "a.spec.js: a mocha hook failed" });
  });
  it("is green when a file only passes, naming it, and when the whole run passes", () => {
    const other = entry("assertion", "b.spec.js", ASSERT);
    expect(mocha({ tests: [passed, other], passes: [passed] }, 1, ["a.spec.js", "b.spec.js"])).toEqual({ verdict: "green", reason: "a.spec.js has no failing test" });
    expect(mocha({ tests: [passed], passes: [passed] }, 0)).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("is unverified for a file with no test and without a report", () => {
    expect(mocha({}, 0).verdict).toBe("unverified");
    expect(classify({ runner: "mocha", exitCode: 1, report: null, files: ["a.spec.js"], root: "/p" }))
      .toEqual({ verdict: "unverified", reason: "mocha wrote no report (a file failed to load: does it import code the card has not written yet?)" });
  });
});

const event = (over) => ({ result: "fail", file: "/p/a.test.js", name: "t", nesting: 0, suite: false, skip: false, failureType: "testCodeFailure", assertion: true, ...over });
const ok = event({ result: "pass", failureType: undefined, assertion: false });
const node = (events, exitCode = 1) => classify({ runner: "node-test", exitCode, report: events.map((e) => JSON.stringify(e)).join("\n"), files: ["a.test.js"], root: "/p" });

describe("classify node-test", () => {
  it("is red on a failed assertion", () => {
    expect(node([event({}), ok])).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it("is unverified on a thrown error", () => {
    expect(node([event({}), event({ assertion: false })]).verdict).toBe("unverified");
  });
  it.each([
    { failureType: "hookFailed", assertion: false },
    { name: "/p/a.test.js", assertion: false },
    { name: "a.test.js", assertion: false },
  ])("is unverified on a hook or load failure %o", (over) => {
    expect(node([event({}), event(over)])).toEqual({ verdict: "unverified", reason: "a.test.js failed to load or a hook failed" });
  });
  it.each(["hookFailed", "testCodeFailure"])("is unverified when a suite fails with %s", (failureType) => {
    const suite = event({ suite: true, failureType, assertion: false });
    expect(node([ok, event({}), suite])).toEqual({ verdict: "unverified", reason: "a.test.js failed to load or a hook failed" });
  });
  const parent = event({ name: "parent", failureType: "subtestsFailed", assertion: false });
  it("is red on a failed assertion in an awaited subtest, not counting the parent", () => {
    expect(node([event({ name: "child", nesting: 1 }), parent])).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it("is unverified when the subtest under a subtestsFailed parent threw a TypeError", () => {
    expect(node([event({ name: "child", nesting: 1, assertion: false }), parent]).verdict).toBe("unverified");
  });
  it("ignores suite and skipped events; only passing tests are green", () => {
    const suite = event({ suite: true, failureType: "subtestsFailed", assertion: false });
    expect(node([event({}), suite]).verdict).toBe("red");
    expect(node([ok, suite, event({ skip: true })])).toEqual({ verdict: "green", reason: "a.test.js has no failing test" });
    expect(node([ok], 0)).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("is unverified when the report has no test for the file", () => {
    expect(node([event({ file: "/p/b.test.js" })])).toEqual({ verdict: "unverified", reason: "node --test reported no test for a.test.js" });
  });
});
