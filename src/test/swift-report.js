// HU-5606: `swift test` for Swift packages: which tests to run, and what each one did. Pure: nothing runs here.
// Xcode projects (xcodebuild) are HU-5624.
import { readTestcases } from "./junit-report.js";

const SOURCE = /^Tests\/([^/]+)\/(?:.*\/)?([^/]+)\.swift$/;
const escaped = (name) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** SwiftPM's module (c99name) for a target: what its tests are listed under. */
const moduleName = (target) => target.replaceAll(/[^\p{L}\p{N}_]/gu, "_").replace(/^(?=\p{N})/u, "_");

/** `swift test` filtered to the files' types, `types` giving each file's `<Target>.<Type>`; else null.
 * Limit: the test type must be named as its file, or it gets no test in the report and the file stays unverified. */
export function swiftRunner(has, files, reportFile) {
  const found = files.map((file) => SOURCE.exec(file));
  if (found.includes(null) || !has("Package.swift")) return null;
  const filters = found.flatMap(([, target, type]) => ["--filter", String.raw`^${escaped(moduleName(target))}\.${escaped(type)}/`]);
  const xunit = reportFile.endsWith(".xml") ? reportFile : `${reportFile}.xml`; // Swift Testing writes <name>-swift-testing.xml
  const types = Object.fromEntries(found.map(([file, target, type]) => [file, `${moduleName(target)}.${type}`]));
  return { name: "swift", command: "swift", args: ["test", "--xunit-output", xunit, ...filters], types };
}

// Linux names an XCTest `Type.test`; Apple's XCTest on macOS, `-[Module.Type test]`.
const NAME = String.raw`(?:-\[[\w.]+ \w+\]|\w+\.\w+)`;
const CASE = new RegExp(String.raw`^Test Case '(${NAME})' (started|passed|failed|skipped)\b`);
const ISSUE = new RegExp(String.raw`^.*?: error: (${NAME}) : (.*)$`);
const parsed = (name) => {
  const path = name.startsWith("-[") ? name.slice(2, name.indexOf(" ")).split(".") : name.split(".").slice(0, 1);
  return { type: path.at(-1), module: path.at(-2) };
};

/** XCTest's tests in the console. One that started and never ended (a crash) is failed with no issue to trust. */
function xctests(output) {
  const results = new Map();
  const issues = new Map();
  for (const line of output.split(/\r?\n/)) {
    const [, name, result] = CASE.exec(line) ?? [];
    if (name) results.set(name, result);
    const [, owner, message] = ISSUE.exec(line) ?? [];
    if (owner) issues.set(owner, [...(issues.get(owner) ?? []), message]);
  }
  return [...results].map(([name, result]) => (result === "started"
    ? { ...parsed(name), result: "failed", issues: [] }
    : { ...parsed(name), result, issues: issues.get(name) ?? [] }));
}

const RESULTS = { passed: "passed", skipped: "skipped", failure: "failed", error: "failed" };
const swiftTestingTests = (xunit) => readTestcases(xunit ?? "").map((t) => ({ classname: t.classname, result: RESULTS[t.outcome], issues: t.failures.map((f) => f.message) }));

/** Gives a `<Target>.<Type>`'s tests, from both sources. The Linux console names no target: when two of `ids` share
 * the type name, its XCTest tests cannot be told apart and count as failed with no issue to trust. */
export function swiftTests({ output, xunit }, ids) {
  const fromConsole = xctests(output);
  const fromXunit = swiftTestingTests(xunit);
  return (id) => {
    const [target, type] = id.split(".");
    const shared = new Set(ids.filter((other) => other.endsWith(`.${type}`))).size > 1;
    const own = fromConsole.filter((t) => t.type === type && (t.module ?? target) === target)
      .map((t) => (shared && !t.module ? { result: "failed", issues: [] } : t));
    return [...own, ...fromXunit.filter((t) => t.classname === id || t.classname.startsWith(`${id}.`))];
  };
}
