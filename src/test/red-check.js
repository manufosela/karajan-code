// HU-5332: which runner runs the tester's files, and whether its report proves they fail before the code exists. Pure: nothing runs here.
import { resolve } from "node:path";
const pytestError = (code) => ({ 2: "interrupted", 3: "internal error", 4: "usage error", 5: "no tests collected" })[code] ?? `exit ${code}`;
const asArgs = (files) => files.map((f) => (f.startsWith("-") ? `./${f}` : f)); // a file starting with "-" would read as an option
const hasDep = (pkg, name) => Boolean(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);

/** The runner that runs only `files`, vitest and jest writing their JSON report to `reportFile`; else pytest. null when none is known. */
export function chooseRunner({ pkg = null, python = "", reportFile }, files) {
  const args = asArgs(files);
  if (hasDep(pkg, "vitest")) return { name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`, ...args] };
  if (hasDep(pkg, "jest")) return { name: "jest", command: "npx", args: ["jest", "--json", `--outputFile=${reportFile}`, ...args] };
  if (/\bpytest\b/.test(python)) return { name: "pytest", command: "pytest", args: [`--junitxml=${reportFile}`, ...args] };
  return null;
}
const error = (reason) => ({ verdict: "error", reason }); const GREEN ={ verdict: "green", reason: "the run passed" };
/** Each of the tester's files' report entry, by exact absolute path: vitest and jest read paths as filters, so other files may run. */
function ownEntries(report, files, root) {
  const byPath = new Map((report.testResults ?? []).map((f) => [resolve(root, f.name), f]));
  return files.map((file) => byPath.get(resolve(root, file)) ?? { name: resolve(root, file), missing: true });
}
/** A file absent from the report, with a vitest file-level error (import, syntax, hook) or failed with no failing assertion did not run. */
function brokenReason(runner, f) {
  if (f.missing) return `${f.name} is not in the report`;
  const message = f.message || f.failureMessage;
  const noFailedAssertion = f.status === "failed" && !f.assertionResults?.some((a) => a.status === "failed");
  return (runner === "vitest" && message) || noFailedAssertion ? `${f.name} failed to run: ${String(message).split("\n")[0]}` : null;
}
/** One file's verdict: red with a failed test, green with only passing ones, an error when none ran (empty or skipped-only). */
const judge = (name, failed, passed) => (failed ? { verdict: "red", failed }
  : (passed && { verdict: "green", reason: `${name} has no failing test` }) || error(`${name}: no test ran`));
/** Red only when every file is: else the first file in error, then green, then unverified, says why. */
const worst = (verdicts) => ["error", "green", "unverified"].map((k) => verdicts.find((v) => v.verdict === k)).find(Boolean) ?? { verdict: "red", reason: `${verdicts.reduce((n, v) => n + v.failed, 0)} test(s) failed` };
const count = (items, test) => items.filter(test).length; const asserted = (a) => /AssertionError/.test(a.failureMessages?.[0] ?? ""); // a hook that throws fails the test too
/** A vitest or jest file: only a test failed by an assertion is red evidence; failures with none cannot be told from a hook error. */
function judgeNode({ name, assertionResults: tests = [] }) {
  const failed = tests.filter((a) => a.status === "failed");
  return failed.length && !failed.some(asserted) ? { verdict: "unverified", reason: `${name}: the report could not tell an assertion from a hook error` }
    : judge(name, count(failed, asserted), count(tests, (a) => a.status === "passed"));
}
/** Judged per file of the tester's `files` (`root` resolves relative ones), so no file rides on another's failure. */
export function classify({ runner, exitCode, report, files, root = "/" }) {
  if (!Number.isInteger(exitCode)) return error("the runner did not finish (killed, timed out or not started)");
  if (runner === "pytest") return classifyPytest(exitCode, report, files);
  if (exitCode === 0) return GREEN;
  if (!report) return error(`${runner} wrote no report (exit ${exitCode})`);
  return worst(ownEntries(report, files, root).map((f) => (brokenReason(runner, f) ? error(brokenReason(runner, f)) : judgeNode(f))));
}
/** The <testcase>s of a junit report: classname (pytest's node id, dotted: module, then class) and body. */
const testcases = (xml) => [...xml.matchAll(/<testcase\s([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, attrs, body = ""]) => ({ classname: /\bclassname="([^"]*)"/.exec(attrs)?.[1] ?? "", body }));
/** A file's own testcases, by module; null when the report attributes none to it: it cannot be judged per file. */
function pytestFile(cases, file) {
  const mod = file.replace(/\.py$/, "").replaceAll("/", ".");
  const own = cases.filter((c) => c.classname === mod || c.classname.startsWith(`${mod}.`));
  return own.length ? judge(file, count(own, (c) => c.body.includes("<failure")), count(own, (c) => !/<(failure|skipped)/.test(c.body))) : null;
}
/** pytest's exit 1 also covers setup and teardown errors: only its junit report tells a failing test apart. */
function classifyPytest(exitCode, xml, files) {
  if (exitCode !== 0 && exitCode !== 1) return error(`pytest: ${pytestError(exitCode)}`);
  if (!/<testsuite\s/.test(String(xml ?? ""))) return error("pytest wrote no readable report");
  const cases = testcases(xml);
  const errors = count(cases, (c) => c.body.includes("<error")); if (errors) return error(`pytest: ${errors} error(s) in collection, setup or teardown`);
  if (!cases.length) return error("no test ran");
  const verdicts = files.map((file) => pytestFile(cases, file));
  return verdicts.includes(null) ? { verdict: "unverified", reason: "pytest's report does not say which file each test is in" } : worst(verdicts);
}
export const lastLines = (text, count = 20) => text.trimEnd().split("\n").slice(-count).join("\n");
