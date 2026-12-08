// HU-5332: which runner runs the tester's files, and whether its report proves they fail before the code exists. Pure: nothing runs here.
// Red is verified for vitest only: jest and pytest need their own report parsing (HU-5340).
import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
const asArgs = (files) => files.map((f) => (f.startsWith("-") ? `./${f}` : f)); // a file starting with "-" would read as an option
const hasDep = (pkg, name) => Boolean(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);

/** vitest runs only `files`, writing its JSON report to `reportFile`; jest and pytest are named, with no command. null when none is known. */
export function chooseRunner({ pkg = null, python = "", reportFile }, files) {
  if (hasDep(pkg, "vitest")) return { name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`, ...asArgs(files)] };
  if (hasDep(pkg, "jest")) return { name: "jest" };
  if (/\bpytest\b/.test(python)) return { name: "pytest" };
  return null;
}
const error = (reason) => ({ verdict: "error", reason }); const GREEN ={ verdict: "green", reason: "the run passed" };
/** Each of the tester's files' report entry, by exact absolute path: vitest reads paths as filters, so other files may run. */
function ownEntries(report, files, root) {
  const byPath = new Map((report.testResults ?? []).map((f) => [resolve(root, f.name), f]));
  return files.map((file) => byPath.get(resolve(root, file)) ?? { name: resolve(root, file), missing: true });
}
/** A file absent from the report, with a file-level error (import, syntax, hook) or failed with no failing assertion did not run. */
function brokenReason(f) {
  if (f.missing) return `${f.name} is not in the report`;
  const noFailedAssertion = f.status === "failed" && !f.assertionResults?.some((a) => a.status === "failed");
  return f.message || noFailedAssertion ? `${f.name} failed to run: ${String(f.message).split("\n")[0]}` : null;
}
/** One file's verdict: red with a failed test, green with only passing ones, an error when none ran (empty or skipped-only). */
const judge = (name, failed, passed) => (failed ? { verdict: "red", failed }
  : (passed && { verdict: "green", reason: `${name} has no failing test` }) || error(`${name}: no test ran`));
/** Red only when every file is: else the first file in error, then green, then unverified, says why. */
const worst = (verdicts) => ["error", "green", "unverified"].map((k) => verdicts.find((v) => v.verdict === k)).find(Boolean) ?? { verdict: "red", reason: redReason(verdicts) };
const redReason = (verdicts) => {
  const missing = verdicts.flatMap((v) => v.missing ?? []);
  const failed = `${verdicts.reduce((n, v) => n + v.failed, 0)} test(s) failed`;
  return missing.length ? `${failed}; missing module(s) not written yet: ${missing.join(", ")}` : failed;
};
const count = (items, test) => items.filter(test).length; const asserted = (a) => /AssertionError/.test(a.failureMessages?.[0] ?? ""); // a hook that throws fails the test too
/** A vitest file: only a test failed by an assertion is red evidence; failures with none cannot be told from a hook error. */
function judgeNode({ name, assertionResults: tests = [] }) {
  const failed = tests.filter((a) => a.status === "failed");
  return failed.length && !failed.some(asserted) ? { verdict: "unverified", reason: `${name}: the report could not tell an assertion from a hook error` }
    : judge(name, count(failed, asserted), count(tests, (a) => a.status === "passed"));
}
/** HU-5571: the project path of a module the test file itself imports by a relative path and that is not on disk yet (the card creates it), else null. */
function missingModule({ name, message }, root) {
  const [, specifier, importer] = /^Cannot find module '(\.{1,2}\/[^']+)' imported from (.+)$/.exec(String(message).split("\n")[0]) ?? [];
  if (!specifier || resolve(importer) !== resolve(root, name)) return null;
  const target = resolve(dirname(importer), specifier);
  const path = relative(root, target);
  return path.split(sep)[0] === ".." || existsSync(target) ? null : path;
}
function judgeEntry(f, root) {
  const missing = missingModule(f, root);
  if (missing) return { verdict: "red", failed: 0, missing };
  const broken = brokenReason(f);
  return broken ? error(broken) : judgeNode(f);
}
/** A vitest run judged per file of the tester's `files` (`root` resolves relative ones), so no file rides on another's failure. */
export function classify({ exitCode, report, files, root = "/" }) {
  if (!Number.isInteger(exitCode)) return error("the runner did not finish (killed, timed out or not started)");
  if (exitCode === 0) return GREEN;
  if (!report) return error(`vitest wrote no report (exit ${exitCode})`);
  return worst(ownEntries(report, files, root).map((f) => judgeEntry(f, root)));
}
export const lastLines = (text, count = 20) => text.trimEnd().split("\n").slice(-count).join("\n");
