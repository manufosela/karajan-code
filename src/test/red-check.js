// HU-5332: which runner runs the tester's files, and whether its report proves they fail before the code exists. Pure: nothing runs here.
// vitest, jest, pytest (HU-5340) and PHPUnit (HU-5603) are each read from their own failure format.
import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { readTestcases } from "./junit-report.js";
const asArgs = (files) => files.map((f) => (f.startsWith("-") ? `./${f}` : f)); // a file starting with "-" would read as an option
const hasDep = (pkg, name) => Boolean(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);

const isPhpunit = (composer, files) => files.every((f) => f.endsWith(".php")) && Boolean(composer?.require?.["phpunit/phpunit"] || composer?.["require-dev"]?.["phpunit/phpunit"]);
/** composer.json's PSR-4 maps, dev's included, as one: a prefix in both keeps the directories of both. */
function psr4(composer) {
  const map = { ...composer.autoload?.["psr-4"] };
  for (const [prefix, dirs] of Object.entries(composer["autoload-dev"]?.["psr-4"] ?? {})) map[prefix] = prefix in map ? [map[prefix], dirs].flat() : dirs;
  return map;
}

/** The command that runs only `files`, writing its report (JSON; pytest and PHPUnit: JUnit XML) to `reportFile`. null when no runner is known. */
export function chooseRunner({ pkg = null, python = "", composer = null, reportFile }, files) {
  // first: a PHP project may also have vitest for its front end
  // no result cache: phpunit.xml may ask for one, and kj test refuses a run that changes files
  // PHPUnit 10+ runs every file given; PHPUnit 9 runs only the first, and the others come out unverified, never red
  if (isPhpunit(composer, files)) return { name: "phpunit", command: "vendor/bin/phpunit", args: ["--do-not-cache-result", "--log-junit", reportFile, ...asArgs(files)], autoload: psr4(composer) };
  if (hasDep(pkg, "vitest")) return { name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`, ...asArgs(files)] };
  if (hasDep(pkg, "jest")) return { name: "jest", command: "npx", args: ["jest", "--ci", "--json", `--outputFile=${reportFile}`, "--runTestsByPath", ...asArgs(files)] };
  if (/\bpytest\b/.test(python)) {
    const args = ["-p", "no:cacheprovider", "--rootdir=.", "--tb=long", // wins over the project's addopts: only the long traceback ends a failure in `path:line: AssertionError`, what ASSERTED.pytest reads
      "-o", "junit_family=xunit1", `--junitxml=${reportFile}`, ...asArgs(files)];
    return { name: "pytest", command: "pytest", args, env: { PYTHONDONTWRITEBYTECODE: "1" } }; // no cache, no __pycache__: the run must not change the tree
  }
  return null;
}
const error = (reason) => ({ verdict: "error", reason }); const GREEN ={ verdict: "green", reason: "the run passed" };
/** Each of the tester's files' report entry, by exact absolute path: vitest reads paths as filters, so other files may run. */
function ownEntries(report, files, root) {
  const byPath = new Map((report.testResults ?? []).map((f) => [resolve(root, f.name), f]));
  return files.map((file) => byPath.get(resolve(root, file)) ?? { name: resolve(root, file), missing: true });
}
/** A file absent from the report or failed with no failing test did not run; for vitest, neither did one with a file-level message (jest's holds every failure). */
function brokenReason(f, runner) {
  if (f.missing) return `${f.name} is not in the report`;
  const noFailedAssertion = f.status === "failed" && !f.assertionResults?.some((a) => a.status === "failed");
  const fileError = runner === "vitest" && f.message;
  const message = runner === "jest" ? String(f.message).trim() : String(f.message);
  return fileError || noFailedAssertion ? `${f.name} failed to run: ${message.split("\n")[0]}` : null;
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
const count = (items, test) => items.filter(test).length;
/** What tells, per runner, a failed assertion from any other failure (a hook that throws fails the test too). */
const ASSERTED = {
  vitest: (a) => /AssertionError/.test(a.failureMessages?.[0] ?? ""),
  jest: (a) => Boolean(a.failureDetails?.[0]?.matcherResult),
  pytest: (t) => /: (AssertionError|Failed)$/.test(t.text.trimEnd()),
};
const untold = (name) => ({ verdict: "unverified", reason: `${name}: the report could not tell an assertion from a hook error` });
/** Only a test failed by an assertion is red evidence; failures with none cannot be told from a broken test. */
function judgeTests(name, failed, passed, asserted) {
  return failed.length && !failed.some(asserted) ? untold(name) : judge(name, count(failed, asserted), passed);
}
function judgeNode({ name, assertionResults: tests = [] }, runner) {
  return judgeTests(name, tests.filter((a) => a.status === "failed"), count(tests, (a) => a.status === "passed"), ASSERTED[runner]);
}
/** How each runner words a relative import it cannot resolve: [specifier, importer]. */
const MISSING_MODULE = {
  vitest: /^Cannot find module '(\.{1,2}\/[^']+)' imported from (.+)(?=\n|$)/,
  jest: /^\s*● Test suite failed to run\s+Cannot find module '(\.{1,2}\/[^']+)' from '(.+)'(?=\n|$)/,
};
/** HU-5571: the project path of a module the test file itself imports by a relative path and that is not on disk yet (the card creates it), else null. */
function missingModule({ name, message }, root, pattern) {
  const [, specifier, importer] = pattern.exec(String(message)) ?? [];
  if (!specifier || resolve(root, importer) !== resolve(root, name)) return null;
  const target = resolve(root, dirname(importer), specifier);
  const path = relative(root, target);
  return path.split(sep)[0] === ".." || existsSync(target) ? null : path;
}
function judgeEntry(f, root, runner) {
  const missing = missingModule(f, root, MISSING_MODULE[runner]);
  if (missing) return { verdict: "red", failed: 0, missing };
  const broken = brokenReason(f, runner);
  return broken ? error(broken) : judgeNode(f, runner);
}
/** A collection error (no classname): an absolute import cannot tell a module the card creates from a missing dependency. */
function judgeError(file, { classname, message, text }) {
  const collection = classname === "" && message === "collection failure";
  if (collection && text.includes("ModuleNotFoundError: No module named")) return { verdict: "unverified", reason: `${file} imports a module that does not exist yet or is not installed` };
  return error(`${file}: ${message}`);
}
const casesOf = (file, cases, root) => cases.filter((t) => t.file && resolve(root, t.file) === resolve(root, file));
/** Every file Composer's PSR-4 lookup tries for class `name`, in its order: each matching prefix, longest first, then each of its directories. */
const psr4Files = (name, root, autoload) => Object.keys(autoload).filter((p) => name.startsWith(p)).toSorted((a, b) => b.length - a.length)
  .flatMap((p) => [autoload[p]].flat().map((dir) => resolve(root, dir, `${name.slice(p.length).replaceAll("\\", "/")}.php`)));
/** HU-5603: the project file PSR-4 gives a class the test file itself references (the trace's first `path:line` after
 * the message) and PHP did not find, when no file Composer tries is on disk yet (the card creates it), else null. */
function missingClass({ type, text }, file, root, autoload) {
  const found = type === "Error" ? /^Error: Class "([^"]+)" not found$/m.exec(text) : null;
  const origin = found && /^(.+):\d+$/m.exec(text.slice(found.index + found[0].length))?.[1];
  if (!origin || resolve(root, origin) !== resolve(root, file)) return null;
  const targets = psr4Files(found[1], root, autoload);
  if (!targets.length) return null;
  const path = relative(root, targets[0]);
  return path.split(sep)[0] === ".." || targets.some((t) => existsSync(t)) ? null : path;
}
const notRun = (file) => ({ verdict: "unverified", reason: `phpunit's report has no test for ${file}` });
/** A passed run (exit 0) is green only when every file has a passed test: one the report lacks never ran (unverified), a skipped-only one is an error. */
function judgePassedPhpunit(files, cases, root) {
  const verdicts = files.map((file) => {
    const own = casesOf(file, cases, root);
    return own.length ? judge(file, 0, count(own, (t) => t.outcome === "passed")) : notRun(file);
  });
  return ["error", "unverified"].map((k) => verdicts.find((v) => v.verdict === k)).find(Boolean) ?? GREEN;
}
/** Every PHPUnit <failure> is an assertion; an <error> is any other exception (setUp's too): one that is not a class
 * the card creates leaves the whole file unverified, whatever else failed. */
function judgePhpunit(file, cases, root, autoload) {
  const own = casesOf(file, cases, root);
  if (!own.length) return notRun(file);
  const paths = own.filter((t) => t.outcome === "error").map((t) => missingClass(t, file, root, autoload));
  if (paths.includes(null)) return untold(file);
  const failed = count(own, (t) => t.outcome === "failure");
  if (paths.length) return { verdict: "red", failed, missing: [...new Set(paths)] };
  return judge(file, failed, count(own, (t) => t.outcome === "passed"));
}
function judgePytest(file, cases, root) {
  const own = casesOf(file, cases, root);
  if (!own.length) return { verdict: "unverified", reason: `pytest's report has no test for ${file}` };
  const broken = own.find((t) => t.outcome === "error");
  if (broken) return judgeError(file, broken);
  return judgeTests(file, own.filter((t) => t.outcome === "failure"), count(own, (t) => t.outcome === "passed"), ASSERTED.pytest);
}
const PYTEST_EXITS = { 3: "internal error", 4: "usage error", 5: "no tests collected" };
const PYTEST_INTERRUPTED = 2; // the run stopped early (collection errors, pytest.exit, Ctrl-C): its partial report says why a file did not run, never that all are red
/** A run judged per file of the tester's `files` (`root` resolves relative ones), so no file rides on another's failure. */
export function classify({ runner = "vitest", exitCode, report, files, root = "/", autoload = {} }) {
  if (!Number.isInteger(exitCode)) return error("the runner did not finish (killed, timed out or not started)");
  if (exitCode === 0 && runner !== "phpunit") return GREEN;
  if (runner === "pytest" && PYTEST_EXITS[exitCode]) return error(`pytest: ${PYTEST_EXITS[exitCode]}`);
  if (!report) return error(`${runner} wrote no report (exit ${exitCode})`);
  if (runner === "vitest" || runner === "jest") return worst(ownEntries(report, files, root).map((f) => judgeEntry(f, root, runner)));
  const cases = readTestcases(report);
  if (exitCode === 0) return judgePassedPhpunit(files, cases, root);
  if (runner === "phpunit") return worst(files.map((file) => judgePhpunit(file, cases, root, autoload)));
  const judged = worst(files.map((file) => judgePytest(file, cases, root)));
  return exitCode === PYTEST_INTERRUPTED && judged.verdict === "red" ? error("pytest: interrupted") : judged;
}
export const lastLines = (text, count = 20) => text.trimEnd().split("\n").slice(-count).join("\n");
