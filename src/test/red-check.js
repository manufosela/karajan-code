// HU-5332: which runner runs the tester's files, and whether its report proves they fail before the code exists. Pure: nothing runs here.
// vitest, jest, pytest (HU-5340), PHPUnit (HU-5603), Maven and Gradle (HU-5604), Dart and Flutter (HU-5607), Swift packages (HU-5606), Go (HU-5608), mocha and node:test (HU-5611), rspec (HU-5610), .NET (HU-5609) are each read from their own failure format.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readDartTests } from "./dart-report.js";
import { goRunner, readGoTests } from "./go-report.js";
import { attributes, readTestcases } from "./junit-report.js";
import { swiftRunner, swiftTests } from "./swift-report.js";
import { dotnetRunner, noTestProject, readTrx, trxRunError } from "./trx-report.js";
import { unrunVerdict, withoutMark, withoutUnrun } from "./unrun-files.js";
const asArgs = (files) => files.map((f) => (f.startsWith("-") ? `./${f}` : f)); // a file starting with "-" would read as an option
const hasDep = (pkg, name) => Boolean(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);

const isPhpunit = (composer, files) => files.every((f) => f.endsWith(".php")) && Boolean(composer?.require?.["phpunit/phpunit"] || composer?.["require-dev"]?.["phpunit/phpunit"]);
/** composer.json's PSR-4 maps, dev's included, as one: a prefix in both keeps the directories of both. */
function psr4(composer) {
  const map = { ...composer.autoload?.["psr-4"] };
  for (const [prefix, dirs] of Object.entries(composer["autoload-dev"]?.["psr-4"] ?? {})) map[prefix] = prefix in map ? [map[prefix], dirs].flat() : dirs;
  return map;
}
// HU-6250: a PHP file's comments and strings, in one pass so neither hides the other (`#[` opens an attribute, no comment). Limit: a heredoc reads as code.
const PHP_NOISE = /\/\*[\s\S]*?\*\/|(?:\/\/|#(?!\[)).*$|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"/gm;
// a namespace's declaration (`namespace A\B;`, `namespace A\B {`, the global `namespace {`) or a named class's: never `new class`, `X::class`, `$x->class`, `$class`
const PHP_DECLARATION = /\bnamespace\b(?:\s+([A-Za-z_][\w\\]*))?\s*[;{]|(?<![$>:]\s*|\bnew\s+)\bclass\s+([A-Za-z_]\w*)/gi;
/** HU-6250: the full names of the classes a PHP file declares, each in the namespace declared before it. */
function phpClasses(code) {
  const names = [];
  let space = "";
  for (const [, declared = "", cls] of code.replaceAll(PHP_NOISE, " ").matchAll(PHP_DECLARATION)) {
    if (cls) names.push(space ? `${space}\\${cls}` : cls);
    else space = declared;
  }
  return names;
}
/** HU-6250: with the classes each file declares (`source` gives its text), so a data provider PHPUnit says is invalid is told to its file when the report has no test of it. */
function phpunitRunner(composer, source, files, reportFile) {
  const runner = { name: "phpunit", command: "vendor/bin/phpunit", args: ["--do-not-cache-result", "--log-junit", reportFile, ...asArgs(files)], autoload: psr4(composer) };
  const declared = files.map((file) => [file, phpClasses(source(file))]).filter(([, names]) => names.length);
  return declared.length ? { ...runner, classes: Object.fromEntries(declared) } : runner;
}

const JVM_SOURCE = /^(?:(.*?)\/)?src\/([^/]+)\/(?:java|kotlin)\/(?:.*\/)?([^/]+)\.(?:java|kt)$/;
const inModule = (module, path) => (module ? `${module}/${path}` : path);
const withoutComments = (code) => code.replaceAll(/(?:\/\*[\s\S]*?\*\/)|(?:\/\/.*$)/gm, "");
/** A Java or Kotlin file's module ("" for the root), file name without extension and Android test kind, else null. */
function jvmFile(file) {
  const [, module = "", sourceSet, name] = JVM_SOURCE.exec(file) ?? [];
  return name ? { file, module, name, kind: sourceSet.startsWith("androidTest") ? "instrumented" : "unit" } : null;
}
// HU-5605. Limit: only the debug variant. A project with product flavors has no testDebugUnitTest: the build fails, no report, unverified.
const ANDROID_PLUGIN = /["']com\.android\.(?:application|library|dynamic-feature|test)["']|\blibs\.plugins\.android\.?(?:application|library|dynamic\.?feature|test)\b/i;
const ANDROID_REPORTS = { unit: "build/test-results/testDebugUnitTest", instrumented: "build/outputs/androidTest-results/connected/debug" };
/** `apply false` only declares the plugin for the subprojects, as a root build file does. */
const QUOTED = String.raw`["'][^"']*["']`;
const DECLARATION = String.raw`(?:\bid\s*(?:\(\s*${QUOTED}\s*\)|${QUOTED})|\balias\s*\([^()]*\))`; // id "x", id("x"), alias(...)
const VERSION = String.raw`(?:\s*\.?\s*version\b\s*(?:\([^()]*\)|${QUOTED}|[\w.]+))?`;
const APPLY_FALSE = String.raw`\s*\.?\s*apply\s*\(?\s*false\b\s*\)?`;
const NOT_APPLIED = new RegExp(`${DECLARATION}${VERSION}${APPLY_FALSE}`, "g");
const applied = (code) => withoutComments(code).replaceAll(NOT_APPLIED, "");
const isAndroid = (module, source) => ["build.gradle", "build.gradle.kts"].some((name) => ANDROID_PLUGIN.test(applied(source(inModule(module, name)))));
/** The class is the file's declared package, which need not mirror its directories, plus the file name. */
function jvmClass(test, source) {
  if (!test) return null;
  const code = withoutComments(source(test.file)); // a commented-out package line is not the declaration
  const pkg = /^\s*package\s+([\w$]+(?:\s*\.\s*[\w$]+)*)/m.exec(code)?.[1].replaceAll(/\s+/g, "");
  return { ...test, cls: pkg ? `${pkg}.${test.name}` : test.name }; // limit: a Kotlin class not named as its file gets no test in the report, so the file stays unverified
}
/** `--tests` filters the task before it, so each module's task gets only its own classes: a filter matching nothing fails Gradle.
 * The root's task is qualified too: a bare `test` would also run every subproject's. The connected task has no `--tests`. */
function gradleTasks(module, own) {
  const prefix = module ? `:${module.replaceAll("/", ":")}` : "";
  const task = (name) => `${prefix}:${name}`;
  const filtered = (name, tests) => (tests.length ? [task(name), "--rerun", ...tests.flatMap((t) => ["--tests", t.cls])] : []);
  if (!own[0].android) return filtered("test", own);
  const connected = own.some((t) => t.instrumented) ? [task("connectedDebugAndroidTest"), "--rerun"] : [];
  return [...filtered("testDebugUnitTest", own.filter((t) => !t.instrumented)), ...connected];
}
function gradleArgs(tests) {
  const tasks = [...Map.groupBy(tests, (t) => t.module)].flatMap(([module, own]) => gradleTasks(module, own));
  const classes = tests.filter((t) => t.instrumented).map((t) => t.cls).join(",");
  return [...tasks, ...(classes ? [`-Pandroid.testInstrumentationRunnerArguments.class=${classes}`] : []), "--continue", "--console=plain"];
}
const modulesOf = (tests) => [...new Set(tests.map((t) => t.module))];
function mavenArgs(tests) {
  const modules = modulesOf(tests);
  const only = modules.some(Boolean) ? ["-pl", modules.map((m) => m || ".").join(","), "-am"] : [];
  return ["-B", "--fail-at-end", "test",`-Dtest=${tests.map((t) => t.cls).join(",")}`, "-Dsurefire.failIfNoSpecifiedTests=false", ...only];
}
const JVM = {
  gradle: { builds: ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"], wrapper: "gradlew", command: "gradle", args: gradleArgs, reportDir: "build/test-results/test" },
  maven: { builds: ["pom.xml"], wrapper: "mvnw", command: "mvn", args: mavenArgs, reportDir: "target/surefire-reports" },
};
function androidTest(test, source) {
  const android = isAndroid(test.module, source);
  return { ...test, android, instrumented: android && test.kind === "instrumented" };
}
const JVM_EXTENSION = /\.(?:java|kt)$/;
function jvmRunner(has, source, files) {
  const classed = files.map((file) => jvmClass(jvmFile(file), source)).filter(Boolean);
  const [name, tool] = Object.entries(JVM).find(([, t]) => t.builds.some(has)) ?? [];
  // HU-6250: a Java or Kotlin file outside src/<set>/java|kotlin is never run by the build, and is named as not run
  if (!tool || !classed.length || !files.every((file) => JVM_EXTENSION.test(file))) return null;
  const tests = name === "gradle" ? classed.map((t) => androidTest(t, source)) : classed;
  const reportDirs = [...new Set(tests.map((t) => inModule(t.module, t.android ? ANDROID_REPORTS[t.kind] : tool.reportDir)))]; // only the ones the tester's classes need
  const instrumented = tests.filter((t) => t.instrumented).map((t) => t.file);
  const runner = { name, command: has(tool.wrapper) ? `./${tool.wrapper}` : tool.command, args: tool.args(tests), classes: Object.fromEntries(tests.map((t) => [t.file, t.cls])), reportDirs };
  return instrumented.length ? { ...runner, instrumented } : runner;
}

const DART = new Set(["dart", "flutter"]);
function dartRunner(has, source, files, reportFile) {
  if (!files.every((f) => f.endsWith(".dart")) || !has("pubspec.yaml")) return null;
  const name = /^\s*sdk:\s*flutter\s*(?:#.*)?$/m.test(source("pubspec.yaml")) ? "flutter" : "dart";
  return { name, command: name, args: ["test", "--file-reporter", `json:${reportFile}`, ...asArgs(files)] };
}

const NODE_REPORTER = fileURLToPath(new URL("./node-test-reporter.js", import.meta.url));
/** Whether a package's test script runs node --test. */
const runsNodeTest = (pkg) => /\bnode\b[^&|;]*\s--test\b/.test(pkg?.scripts?.test ?? "");
const nodeTestRunner = (files, reportFile) => ({ name: "node-test", command: "node", args: ["--test", `--test-reporter=${NODE_REPORTER}`, `--test-reporter-destination=${reportFile}`, ...asArgs(files)] });
function mochaOrNodeRunner(pkg, files, reportFile) {
  if (hasDep(pkg, "mocha")) return { name: "mocha", command: "npx", args: ["mocha", "--reporter", "json", "--reporter-option", `output=${reportFile}`, ...asArgs(files)] };
  return runsNodeTest(pkg) ? nodeTestRunner(files, reportFile) : null;
}

function rspecRunner(has, source, files, reportFile) {
  if (!has(".rspec") && !/\brspec\b/.test(source("Gemfile"))) return null;
  const args = ["--format", "json", "--out", reportFile, ...asArgs(files)];
  return has("Gemfile") ? { name: "rspec", command: "bundle", args: ["exec", "rspec", ...args] } : { name: "rspec", command: "rspec", args };
}

/** The command that runs only `files`, writing its report (JSON, rspec's too; pytest and PHPUnit: JUnit XML; Dart, Flutter and node:test: JSON lines) to `reportFile`; Maven and Gradle
 * write theirs in `reportDirs`, those `files` need (`instrumented` names the Android files that need a device). `has(name)` tells whether the project root has that file; `source(path)`
 * gives a file's text, "" when unreadable; `list(dir)` a directory's file names, [] when unreadable. null when no runner is known. */
export function chooseRunner({ pkg = null, python = "", composer = null, has = () => false, source = () => "", list = () => [], reportFile }, files) {
  const jvm = jvmRunner(has, source, files); // before the Node runners: an Android or Kotlin repo may carry a package.json
  if (jvm) return jvm;
  const dart = dartRunner(has, source, files, reportFile);
  if (dart) return dart;
  const go = goRunner(has, source, files); // before the Node runners too: a Go repo may carry a package.json
  if (go) return go;
  if (files.every((f) => f.endsWith(".cs"))) return dotnetRunner(list, source, files, reportFile); // no other runner reads C#
  if (files.every((f) => f.endsWith(".swift"))) return swiftRunner(has, files, reportFile); // no other runner reads Swift
  if (files.every((f) => f.endsWith(".rb"))) return rspecRunner(has, source, files, reportFile); // no other runner reads Ruby
  // first: a PHP project may also have vitest for its front end
  // no result cache: phpunit.xml may ask for one, and kj test refuses a run that changes files
  // PHPUnit 10+ runs every file given; PHPUnit 9 runs only the first, and the others come out unverified, never red
  if (isPhpunit(composer, files)) return phpunitRunner(composer, source, files, reportFile);
  if (hasDep(pkg, "vitest")) return vitestRunner(files, reportFile);
  if (hasDep(pkg, "jest")) return { name: "jest", command: "npx", args: ["jest", "--ci", "--json", `--outputFile=${reportFile}`, "--runTestsByPath", ...asArgs(files)] };
  const mochaOrNode = mochaOrNodeRunner(pkg, files, reportFile);
  if (mochaOrNode) return mochaOrNode;
  if (/\bpytest\b/.test(python)) {
    const args = ["-p", "no:cacheprovider", "--rootdir=.", "--tb=long", // wins over the project's addopts: only the long traceback ends a failure in `path:line: AssertionError`, what ASSERTED.pytest reads
      "-o", "junit_family=xunit1", `--junitxml=${reportFile}`, ...asArgs(files)];
    return { name: "pytest", command: "pytest", args, env: { PYTHONDONTWRITEBYTECODE: "1" } }; // no cache, no __pycache__: the run must not change the tree
  }
  return null;
}
export const vitestRunner = (files, reportFile) => ({ name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`, ...asArgs(files)] });
const VITEST_CONFIGS = ["js", "mjs", "cjs", "ts", "mts", "cts"].map((ext) => `vitest.config.${ext}`);
/** A package owns its vitest only by declaring it, a vitest dependency or a vitest config of its own: its scripts are never parsed. */
export const ownsVitest = (pkg, has) => hasDep(pkg, "vitest") || VITEST_CONFIGS.some(has);
/** HU-5620: the directory ("" for the root) whose runner runs `file`: the nearest package.json's between the file and the root, when that package owns its runner,
 * its vitest (a vitest dependency or a vitest config) or, HU-6060, the node:test its test script runs. `pkgAt(dir)` gives a directory's package.json, null when none; `has(path)` whether a file exists. */
export function testHome(file, { pkgAt, has }) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return ""; // only a file vitest runs
  for (let dir = dirname(file); dir !== "." && dir !== "/"; dir = dirname(dir)) {
    const pkg = pkgAt(dir);
    if (pkg) return ownsVitest(pkg, (name) => has(`${dir}/${name}`)) || runsNodeTest(pkg) ? dir : "";
  }
  return "";
}
/** HU-6060: the runner of a package testHome chose, in its order: its vitest, else the node:test its test script runs, never a runner
 * its other dependencies name (jest, mocha); null when it owns none. `has(name)` tells whether the package has that file. */
export function packageRunner(pkg, has, files, reportFile) {
  if (ownsVitest(pkg, has)) return vitestRunner(files, reportFile);
  return runsNodeTest(pkg) ? nodeTestRunner(files, reportFile) : null;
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
  const names = [...new Set(verdicts.flatMap((v) => v.names ?? []))];
  const notes = [missing.length && `missing module(s) not written yet: ${missing.join(", ")}`, names.length && `name(s) not written yet in project modules: ${names.join(", ")}`];
  return [failed, ...notes.filter(Boolean)].join("; ");
};
const count = (items, test) => items.filter(test).length;
/** What keeps a passed run (exit 0) from being green, in precedence order. */
const blockingPassed = (verdicts) => ["error", "unverified"].map((k) => verdicts.find((v) => v.verdict === k)).find(Boolean);
/** HU-6027: vitest gives what a `.resolves` / `.rejects` matcher throws the stack its proxy captured, a plain Error whose first frame is the proxy's.
 * What throws before any matcher runs keeps its own: a non-promise's TypeError, a function given to `.rejects` (the proxy's frame comes below it).
 * Limit: a matcher's own TypeError (`.toMatch()` given a number) gets the proxy's stack too, so it counts as an assertion.
 * HU-6344: Node names the proxy's class `_Assertion`, the browser bundle `Assertion`. Limit: Firefox and WebKit give a stack with no message, so there nothing can be told. */
const VITEST_PROMISE_FRAME = /^\s+at _?Assertion\.__VITEST_(?:RESOLVES|REJECTS)__ /;
const firstFrame = (stack) => stack.split("\n").find((line) => /^\s+at /.test(line)) ?? "";
const vitestAsserted = (stack) => /AssertionError/.test(stack) || (stack.startsWith("Error: ") && VITEST_PROMISE_FRAME.test(firstFrame(stack)));
/** What tells, per runner, a failed assertion from any other failure (a hook that throws fails the test too). */
const ASSERTED = {
  vitest: (a) => vitestAsserted(a.failureMessages?.[0] ?? ""),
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
  vitest: /^Cannot find module '(?<specifier>\.{1,2}\/[^']+)' imported from (?<quote>'?)(?<importer>.+?)\k<quote>(?=\n|$)/, // HU-6122: vitest 3 quotes the importer, vitest 4 does not
  jest: /^\s*● Test suite failed to run\s+Cannot find module '(?<specifier>\.{1,2}\/[^']+)' from '(?<importer>.+)'(?=\n|$)/,
};
/** HU-5571: the project path of a module the test file itself imports by a relative path and that is not on disk yet (the card creates it), else null.
 * HU-5620: `root` resolves the run's paths, `boundary` is the project the module must be in: a workspace package's test may import a sibling package's. */
function missingModule({ name, message }, root, boundary, pattern) {
  const { specifier, importer } = pattern.exec(String(message))?.groups ?? {};
  if (!specifier || resolve(root, importer) !== resolve(root, name)) return null;
  const target = resolve(root, dirname(importer), specifier);
  const path = relative(boundary, target);
  return path.split(sep)[0] === ".." || existsSync(target) ? null : path;
}
// HU-6250: vitest's banner, beside its JSON report, for an error outside the tests that stopped the run (a global setup that throws): the report lacks every file then
const VITEST_UNHANDLED = /\bUnhandled Errors?\b/;
function judgeEntry(f, root, boundary, runner, output) {
  // HU-6250: a file the report lacks was never run, unless vitest's console (`output`) says its run stopped outside the tests
  if (f.missing) return unrunUnlessBroken(runner === "vitest" && VITEST_UNHANDLED.test(output), unrunVerdict(`${f.name} is not in the report`, "error"));
  const missing = missingModule(f, root, boundary, MISSING_MODULE[runner]);
  if (missing) return { verdict: "red", failed: 0, missing };
  const broken = brokenReason(f, runner);
  return broken ? error(broken) : judgeNode(f, runner);
}
// HU-6241: a name the test file asks of a module of the project itself (the card writes it), told from the report's own text.
const MODULE_NAME = /^\w+(?:\.\w+)*$/;
const MODULE_ATTR = /^E\s+AttributeError: module '([\w.]+)' has no attribute '(\w+)'\s*$/m;
const FROM_IMPORT = /^E\s+ImportError: cannot import name '(\w+)' from '([\w.]+)'(?: \((.*)\))?/m; // then the file Python loaded the module from, or "unknown location"
const lastPath = (text, frame) => [...text.matchAll(frame)].at(-1)?.[1];
// pytest writes a chain's exceptions in order, one of these lines between each and the next: the failure ends with the last
const CHAINED = /^(?:The above exception was the direct cause of the following exception|During handling of the above exception, another exception occurred):$/m;
/** The text of the exception the failure ends with, its `E` lines and its last `path:line`: one earlier in its chain never tells why it failed. */
const finalException = (text) => text.split(CHAINED).at(-1);
const sameFile = (path, file, root) => Boolean(path) && resolve(root, path) === resolve(root, file);
/** A module's own files, relative to the import path's directory that holds it (`shop/cart.py`, `shop/cart/__init__.py`); none for a name no module has. */
const moduleFiles = (module) => (MODULE_NAME.test(module) ? [".py", "/__init__.py"].map((end) => `${module.replaceAll(".", "/")}${end}`) : []);
const INSTALLED = new Set(["site-packages", "dist-packages"]); // where pip, a virtualenv or the system's Python installs a package
/** Whether the file an ImportError names, where Python loaded the module from, is the module's own in the project, never an installed copy. */
function projectFile(location, module, root) {
  const path = relative(root, resolve(root, location));
  const parts = path.split(sep);
  if (isAbsolute(path) || parts[0] === ".." || parts.some((part) => INSTALLED.has(part))) return false;
  return moduleFiles(module).some((f) => `/${parts.join("/")}`.endsWith(`/${f}`));
}
/** The site-packages of each virtualenv (its pyvenv.cfg marks it) at the project's top level: `lib/python3.12/site-packages`, Windows' `Lib/site-packages`. */
function venvPackages(root) {
  const libs = (venv) => [resolve(venv, "Lib"), ...(existsSync(resolve(venv, "lib")) ? readdirSync(resolve(venv, "lib")).map((name) => resolve(venv, "lib", name)) : [])];
  const venvs = readdirSync(root).map((name) => resolve(root, name)).filter((dir) => existsSync(resolve(dir, "pyvenv.cfg")));
  return venvs.flatMap(libs).map((lib) => resolve(lib, "site-packages"));
}
/** An AttributeError names no file: the module is the project's when it is on disk in it (its root or src/) and no virtualenv of the project has a copy installed.
 * Limit: a copy installed outside the project (another virtualenv, the system's Python) is not seen, and Python may have loaded that one. */
function inProject(module, root) {
  const has = (dir) => moduleFiles(module).some((f) => existsSync(resolve(dir, f)));
  return [root, resolve(root, "src")].some(has) && !venvPackages(root).some(has);
}
/** `module.name` when the failure ends with an AttributeError raised in the test file itself on a project module, else null. */
function missingName({ text }, file, root) {
  const last = finalException(text);
  const [, module, name] = MODULE_ATTR.exec(last) ?? [];
  const raised = lastPath(last, /^(.+?):\d+: AttributeError$/gm);
  return module && sameFile(raised, file, root) && inProject(module, root) ? `${module}.${name}` : null;
}
/** A collection ImportError of a name from a project module, imported by the test file itself: red, else unverified. `text` is the exception collection ended with. */
function collectionImport(file, text, root) {
  const [, name, module, location = ""] = FROM_IMPORT.exec(text) ?? [];
  const importedBy = lastPath(text, /^(.+?):\d+: in <module>$/gm);
  if (name && sameFile(importedBy, file, root) && projectFile(location, module, root)) return { verdict: "red", failed: 0, names: [`${module}.${name}`], collection: true };
  return { verdict: "unverified", reason: `${file} imports a name that is not in a module of the project` };
}
/** A collection error (no classname): an absolute import cannot tell a module the card creates from a missing dependency. */
function judgeError(file, { classname, message, text }, root) {
  const collection = classname === "" && message === "collection failure";
  if (collection && text.includes("ModuleNotFoundError: No module named")) return { verdict: "unverified", reason: `${file} imports a module that does not exist yet or is not installed` };
  const last = finalException(text); // an ImportError caught and followed by another error is not why collection failed
  if (collection && FROM_IMPORT.test(last)) return collectionImport(file, last, root);
  if (!collection && MODULE_ATTR.test(text)) return { verdict: "unverified", reason: `${file}: a fixture or hook raised an AttributeError on a module` };
  return error(`${file}: ${message}`);
}
const casesOf = (file, cases, root) => cases.filter((t) => t.file && resolve(root, t.file) === resolve(root, file));
/** The files of the test classes whose suite the report holds (PHPUnit's carry their file), resolved from `root`. */
const classSuites = (xml, root) => new Set([...xml.matchAll(/<testsuite\b([^>]*)>/g)].map(([, attrs]) => attributes(attrs).file).filter(Boolean).map((file) => resolve(root, file)));
/** HU-6250: the test classes, by their full name, with a data provider PHPUnit says is invalid (it throws, it does not exist): their other tests may still have run. */
const invalidProviders = (output) => [...new Set([...output.matchAll(/The data provider .*?specified for ([^\s:]+)::\S+ is invalid/g)].map(([, name]) => name))];
/** HU-6250: the classes the report names for each file (resolved from `root`): its class suites' names and its testcases' classes, as PHPUnit writes them. */
function reportedClasses(xml, root) {
  const named = [...xml.matchAll(/<(testsuite|testcase)\b([^>]*)>/g)].map(([, tag, attrs]) => {
    const { file, name, class: cls, classname } = attributes(attrs);
    return { file, name: tag === "testsuite" ? name : cls ?? classname?.replaceAll(".", "\\") };
  });
  return Map.groupBy(named.filter((n) => n.file && n.name && !n.name.includes("::")), (n) => resolve(root, n.file));
}
/** Whether two names can be one class: the same, or one is the other without its namespace, as a report may write it. */
const sameClass = (a, b) => a === b || a.endsWith(`\\${b}`) || b.endsWith(`\\${a}`);
/** Whether class `name` can be the one PHPUnit finds in `file` (relative to the project) by the path alone: named as the file, as PHPUnit finds a
 * file's class, and each directory of the file, from the last, names the namespace's segment at its place, case aside, while the namespace lasts. */
function pathFits(name, file) {
  const [short, ...spaces] = name.split("\\").toReversed();
  const dirs = file.split(/[\\/]/).slice(0, -1).toReversed();
  return short === basename(file, ".php") && dirs.every((dir, i) => i >= spaces.length || dir.toLowerCase() === spaces[i].toLowerCase());
}
/** HU-6250: whether a file holds the class `name`: one its source declares (`declared`, by file), or the class the report names for it. When it names
 * none (no test of it ran), never a class the report names for another file, else a file Composer's PSR-4 map gives the class when it maps it, else
 * one whose path fits its namespace: never by the file's name alone, so a class of the same name in another namespace is never this file's. */
const holdsClass = (known, root, autoload, declared) => (file, name) => {
  if (declared[file]?.includes(name)) return true; // PHPUnit loads the file itself: its class need not fit its path nor Composer's map
  const own = known.get(resolve(root, file));
  if (own) return own.some((n) => sameClass(n.name, name));
  if ([...known.values()].flat().some((n) => n.name === name)) return false;
  const tried = psr4Files(name, root, autoload);
  return tried.length ? tried.includes(resolve(root, file)) : pathFits(name, relative(root, resolve(root, file)));
};
/** HU-6250: a file whose class has such a provider proves nothing, whatever its testcases gave, as a setup that failed beside them; else null. */
const badProvider = (invalid, holds, file) => (invalid.some((name) => holds(file, name))
  ? { verdict: "unverified", reason: `phpunit: a data provider of ${file} is invalid (does it throw or not exist?), so ${file} proves nothing` } : null);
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
const notRun = (runner, file) => unrunVerdict(`${runner}'s report has no test for ${file}${runner in JVM || runner === "swift" ? " (does the test code compile?)" : ""}`);
/** HU-6250: a file whose build failed (its JVM module's, its Go package's) is judged as before, never a file the runner left unrun. */
const notBuilt = (runner, file) => withoutMark(notRun(runner, file));
/** HU-6250: a file with no result in a run whose report or output says something failed outside the tests that gave one (a crash, a failed setup
 * or teardown, an error no test owns) was run and broke: judged as before, as notBuilt does, never as a file the runner left unrun. */
const unrunUnlessBroken = (broken, verdict) => (broken ? withoutMark(verdict) : verdict);
/** HU-6250: a run whose test process stopped before it ended (it crashed, exited or was killed, in a teardown too) proves no red nor green,
 * whatever results a file gave before it stopped; any other verdict stands. */
const ifStopped = (stopped, runner, file, verdict) => (stopped && ["red", "green"].includes(verdict.verdict)
  ? { verdict: "unverified", reason: `${runner}'s test process stopped before the run ended (did it crash or exit?), so ${file} proves nothing` } : verdict);
const jvmOutside = (runner, file) => unrunVerdict(`${file} is outside src/<source set>/java or kotlin, where ${runner} looks for tests`);
/** A passed run (exit 0) is green only when every file has a passed test: one the report lacks never ran (unverified), a skipped-only one is an error.
 * `before` gives a file's verdict before its testcases are judged, null to judge them. */
function judgePassed(runner, files, ownCases, before) {
  const verdicts = files.map((file) => {
    const own = ownCases(file);
    return before(file) ?? (own.length ? judge(file, 0, count(own, (t) => t.outcome === "passed")) : notRun(runner, file));
  });
  return blockingPassed(verdicts) ?? GREEN;
}
/** A failed testcase that is not an assertion, and not explained by a class the card creates (`missingOf`), leaves the
 * whole file unverified, whatever else failed. */
function judgeJunit(file, own, absent, { asserted, missingOf }) {
  if (!own.length) return absent;
  const failed = own.filter((t) => t.outcome === "failure" || t.outcome === "error");
  const paths = failed.filter((t) => !asserted(t)).map((t) => missingOf(t, file));
  if (paths.includes(null)) return untold(file);
  const assertions = failed.length - paths.length;
  if (paths.length) return { verdict: "red", failed: assertions, missing: [...new Set(paths)] };
  return judge(file, assertions, count(own, (t) => t.outcome === "passed"));
}
/** Gradle writes <failure> for every failed test: only the type tells an assertion. An instrumented one has no type: its text starts with the class. */
const JVM_ASSERTION = /(AssertionError|AssertionFailedError|ComparisonFailure|MultipleFailuresError)$/;
const exceptionOf = (t) => t.type ?? /^\s*([\w$.]+)(?::|\s|$)/.exec(t.text)?.[1] ?? "";
const classCases = (cls, cases) => cases.filter((t) => t.classname === cls || t.classname.startsWith(`${cls}$`));
/** A JVM file's testcases come only from its own report directory: two modules, or unit and instrumented tests, may have
 * the same class. `report` has the Android directory as a key only when the runner asked for it. */
function fileReport(runner, file, report) { // HU-6250: its text, none when its module wrote no report
  const { module, kind } = jvmFile(file);
  const android = inModule(module, ANDROID_REPORTS[kind]);
  return report[android in report ? android : inModule(module, JVM[runner].reportDir)];
}
const fileCases = (runner, file, report) => readTestcases(fileReport(runner, file, report) ?? "");
// HU-6250: a build step that failed before the tests ran (a compiler, the dependencies, the test JVM), as the output tells it. Gradle names each
// failed task with its project's path, Maven a failed goal's project, not its directory. A test JVM that did not start or died fails the test task
// or goal too and writes no report, or only the classes' that reported before it died: one failed only by its tests when the build says so, never by default.
const GRADLE_FAILED = /(?:Execution failed for|Could not determine the dependencies of) task '(:[^']*)'/g; // the task's path, `:<project path>:<task>`
const GRADLE_TEST_TASKS = new Set(["test", "testDebugUnitTest", "connectedDebugAndroidTest"]);
const MAVEN_FAILED = /^\[ERROR\] Failed to execute goal (?:(\S+) \([^)]*\) )?on project /gm;
/** Each failure `pattern` finds in the output, with what the build says of it: the output up to the next failure. */
const failuresIn = (output, pattern) => [...output.matchAll(pattern)].map((found, i, all) => ({ found, said: output.slice(found.index, all[i + 1]?.index) }));
const gradleModule = ([, path]) => path.split(":").slice(1, -1).join("/"); // the task's project, as its module's directory
/** A failed test task collected no test only when Gradle says so: its `--tests` filter matched nothing. */
const foundNoTest = ([, path], said) => GRADLE_TEST_TASKS.has(path.split(":").at(-1)) && /No tests found/.test(said);
/** How surefire says its forked test JVM did not start, died or timed out: a word such as a report path's `/fork/` or a class `ForkTest` says none of it. */
const SUREFIRE_FORK_FAILED = /The forked VM terminated|Error occurred in starting fork|There was an error in the forked process|There was a timeout (?:or other error )?in the fork|SurefireBooterForkException|Crashed tests:/;
/** Surefire's test goal failed by its tests only when Maven says so and does not say its forked JVM failed. */
const surefireTestsFailed = ([, goal], said) => Boolean(goal?.endsWith(":test")) && /There are test failures/.test(said) && !SUREFIRE_FORK_FAILED.test(said);
/** How each build names a failure, its module (null: untold), whether the failure is the tests' own, never a build that failed, and whether
 * its tests alone failed it (Gradle's "There were failing tests"; Maven's such goal is already the tests' own). */
const BUILD_FAILURES = {
  gradle: { pattern: GRADLE_FAILED, moduleOf: gradleModule, byTests: foundNoTest, testsAlone: (_, said) => /There were failing tests/.test(said) },
  maven: { pattern: MAVEN_FAILED, moduleOf: () => null, byTests: surefireTestsFailed, testsAlone: surefireTestsFailed },
};
/** The build failures the output tells, each as its module ("" the root; null for a failed Maven goal, its module untold) and whether its tests alone failed it. */
function buildFailures(runner, output) {
  const { pattern, moduleOf, byTests, testsAlone } = BUILD_FAILURES[runner];
  return failuresIn(output, pattern).filter(({ found, said }) => !byTests(found, said)).map(({ found, said }) => ({ module: moduleOf(found), testsAlone: testsAlone(found, said) }));
}
/** Whether a module's build failed: in it, or in a module no file of the run is in (one it may depend on, or one kj cannot tell). HU-6250: for a module
 * that wrote a report (`reported`), its tests failing alone is no failed build; any other failure is, a test JVM that died after a sibling class reported. */
function buildFailed(runner, output, classes) {
  const failed = buildFailures(runner, output);
  const asked = new Set(Object.keys(classes).map((file) => jvmFile(file).module));
  return (module, reported) => failed.some((f) => (f.module === module || !asked.has(f.module)) && !(reported && f.testsAlone));
}
/** Maven's, Gradle's and PHPUnit's reports: whose testcases are a file's, and what its failures mean. */
function classifyJunit({ runner, exitCode, report, files, root, autoload, classes, output = "" }) {
  const jvm = runner in JVM;
  const cases = jvm ? [] : readTestcases(report);
  const ownCases = (file) => (jvm ? classCases(classes[file], fileCases(runner, file, report)) : casesOf(file, cases, root));
  const invalid = jvm ? [] : invalidProviders(output);
  const holds = jvm ? null : holdsClass(reportedClasses(report, root), root, autoload, classes);
  const before = (file) => badProvider(invalid, holds, file); // HU-6250: a PHPUnit class with an invalid data provider, before its testcases
  // a JVM build may exit 0 with failed tests (ignoreFailures, testFailureIgnore): only its report tells
  if (exitCode === 0 && !jvm) return judgePassed(runner, files, ownCases, before);
  // every PHPUnit <failure> is an assertion; an <error> is any other exception (setUp's too)
  const rules = jvm ? { asserted: (t) => JVM_ASSERTION.test(exceptionOf(t)), missingOf: () => null }
    : { asserted: (t) => t.outcome === "failure", missingOf: (t, file) => missingClass(t, file, root, autoload) };
  // HU-6250: a class missing from its module's report was not run; it did not build or its test JVM died only when the output says its module's build
  // failed, also when a sibling class of the module wrote the report
  const failedIn = jvm && buildFailed(runner, output, classes);
  const taken = jvm ? null : classSuites(report, root); // HU-6250: PHPUnit writes a class's suite before its before-class methods: one with no testcase was stopped there
  const broken = (file) => (jvm ? failedIn(jvmFile(file).module, Boolean(fileReport(runner, file, report))) : taken.has(resolve(root, file)));
  const absent = (file) => unrunUnlessBroken(broken(file), notRun(runner, file));
  const verdicts = files.map((file) => (jvm && !classes[file] ? jvmOutside(runner, file) : before(file) ?? judgeJunit(file, ownCases(file), absent(file), rules)));
  return byExit(exitCode, verdicts);
}
/** A run judged from its report whatever the exit code. "the run passed" only when it did and every file is green;
 * otherwise it is judged as a failed run is: red only when every file is. */
function byExit(exitCode, verdicts) {
  if (exitCode !== 0) return worst(verdicts);
  return blockingPassed(verdicts) ?? (verdicts.every((v) => v.verdict === "green") ? GREEN : worst(verdicts));
}
const isLoad = (t) => t.hidden || t.name === `loading ${t.path}`;
const WIDGET_ERROR = "Test failed. See exception logs above.";
/** Flutter's testWidgets reports a failed expect as an error: only the exceptions it prints tell.
 * One unexplained error (a throwing tearDown beside a failed expect) and the test is not an assertion. */
function dartAsserted({ errors, prints }) {
  const thrown = [...prints.join("\n").matchAll(/The following (\S+) was thrown/g)].map(([, type]) => type);
  const widgetFailure = thrown.length > 0 && thrown.every((type) => type === "TestFailure");
  return errors.length > 0 && errors.every((e) => e.isFailure || (widgetFailure && e.message.startsWith(WIDGET_ERROR)));
}
function notLoaded(file, { errors }) {
  const lines = (errors[0]?.message ?? "").split("\n");
  const why = lines[lines.findIndex((l) => l.startsWith("Failed to load")) + 1] ?? lines[0];
  return { verdict: "unverified", reason: `${file} failed to load (does it compile?): ${why}` };
}
function judgeDart(file, own, runner, stopped) {
  const broken = own.find((t) => isLoad(t) && t.result === "error");
  if (broken) return notLoaded(file, broken);
  const visible = own.filter((t) => !isLoad(t));
  if (!visible.length) return unrunUnlessBroken(stopped, notRun(runner, file));
  const failed = visible.filter((t) => t.result === "failure" || t.result === "error");
  if (!failed.every(dartAsserted)) return untold(file);
  return ifStopped(stopped, runner, file, judge(file, failed.length, count(visible, (t) => t.result === "success" && !t.skipped)));
}
function classifyDart({ runner, exitCode, report, files, root }) {
  const tests = readDartTests(report);
  const stopped = tests.some((t) => t.result === undefined); // HU-6250: a test, a setUpAll or a tearDownAll that started and never ended (one that exits): the process stopped there
  const ownTests = (file) => tests.filter((t) => t.path && resolve(root, t.path) === resolve(root, file));
  return byExit(exitCode, files.map((file) => judgeDart(file, ownTests(file), runner, stopped)));
}
/** A failed Swift test is an assertion only when it has issues and every one is (XCTest's, or Swift Testing's). */
const SWIFT_ASSERTION = /^(?:XCT\w+ failed|failed - |Expectation failed:|Issue recorded)/;
const swiftAsserted = ({ issues }) => issues.length > 0 && issues.every((issue) => SWIFT_ASSERTION.test(issue));
/** HU-6250: Swift's runtime and SwiftPM say the test process crashed; one that exits or is killed says nothing, but a suite or a test run it started
 * has no end. XCTest names each class's suite that failed. A file with no result in a run that died, or whose suite failed with no test of it
 * reported (a class setUp), was run and broke; one with results proves nothing in a run that died (a class tearDown that crashes). Each line is
 * told as its runner prints it, at the start of a line, never by what a test prints inside one (an assertion's message may hold the same words):
 * the runtime's fatal error (after its file and line in a debug build), SwiftPM's error for a process a signal ended, XCTest's suite lines and
 * Swift Testing's run lines (after the symbol it starts them with, any platform's). */
const SWIFT_CRASHED = /^(?:[^\s:]+:\d+: )?Fatal error\b|^(?:error: )?Exited with (?:unexpected )?signal code\b/m;
const SWIFT_STARTED = /^(?:Test Suite '[^'\n]+' started\b|(?:[^\s\p{L}\p{N}] )?Test run started\b)/gmu;
const SWIFT_ENDED = /^(?:Test Suite '[^'\n]+' (?:passed|failed)\b|(?:[^\s\p{L}\p{N}] )?Test run with \d+ tests?\b)/gmu;
const swiftDied = (output) => SWIFT_CRASHED.test(output) || [...output.matchAll(SWIFT_STARTED)].length > [...output.matchAll(SWIFT_ENDED)].length;
const failedSuites = (output) => new Set([...output.matchAll(/^Test Suite '([^']+)' failed\b/gm)].map(([, name]) => name));
function judgeSwift(file, own, died, suiteFailed) {
  if (!own.length) return unrunUnlessBroken(died || suiteFailed, notRun("swift", file));
  const failed = own.filter((t) => t.result === "failed");
  if (!failed.every(swiftAsserted)) return untold(file);
  return ifStopped(died, "swift", file, judge(file, failed.length, count(own, (t) => t.result === "passed")));
}
function classifySwift({ exitCode, report, files, types }) {
  const testsOf = swiftTests(report, Object.values(types));
  const [died, failed] = [swiftDied(report.output), failedSuites(report.output)];
  return byExit(exitCode, files.map((file) => judgeSwift(file, testsOf(types[file]), died, failed.has(types[file].split(".").at(-1)))));
}
/** HU-6250: a file its package's failed test binary left with no result (a TestMain or an init that panics or exits, a test that exits) was run
 * and broke: judged as before, never unrun. One with no Test function only when no test of its package gave a result. */
const binaryDied = (pkg, file) => ({ verdict: "unverified", reason: `go: ${pkg} failed with no result for ${file} (did its test binary die in a TestMain, an init or a test that exits?)` });
/** HU-6250: a test binary that died outside its tests (a TestMain that panics after m.Run, too) is a hook that throws: no file of its package
 * proves a red, whatever results its tests gave. Limit: a TestMain that only exits non-zero after m.Run leaves no trace in the events. */
const diedOutside = (pkg, file) => ({ verdict: "unverified", reason: `go: ${pkg}'s test binary died outside its tests (in a TestMain or an init), so ${file} proves nothing` });
/** Only the file's own top-level tests count. A panic leaves it unverified, not an error (as an exception does in every
 * other runner): it also aborts the binary, so the tests after it get no event. */
function judgeGo(file, { pkg, names, constrained, ignored }, { tests, unbuilt, reported, failedPackages, died }) {
  if (ignored) return unrunVerdict(`go: ${file} is ignored by the go tool (its name starts with . or _)`);
  if (constrained) return { verdict: "unverified", reason: `go: ${file} has build constraints, so kj cannot tell whether it was built` };
  if (unbuilt.has(pkg)) return { verdict: "unverified", reason: `go: ${file} does not build (does it use code the card has not written yet?)` };
  if (!reported.has(pkg)) return notBuilt("go", file); // HU-6250: go test stopped before its package (a file of the run does not load): judged as before
  if (died.has(pkg)) return diedOutside(pkg, file);
  const own = tests.filter((t) => t.pkg === pkg && names.includes(t.test));
  if (!own.length && failedPackages.has(pkg) && (names.length || !tests.some((t) => t.pkg === pkg))) return binaryDied(pkg, file);
  if (!names.length) return unrunVerdict(`go: ${file} has no Test function for go test to run`); // HU-6250: why it never ran
  if (!own.length) return notRun("go", file);
  const twice = names.find((name) => count(own, (t) => t.test === name) > 1);
  if (twice) return { verdict: "unverified", reason: `go: ${twice} runs twice in ${pkg} (an internal and an external test package both declare it), so its result cannot be told apart` };
  const missing = names.find((name) => !own.some((t) => t.test === name));
  if (missing) return { verdict: "unverified", reason: `go's report has no result for ${missing} in ${file} (did the test binary die?)` };
  const failed = own.filter((t) => t.result === "fail");
  if (failed.some((t) => t.output.some((line) => line.startsWith("panic: ")))) return untold(file);
  return judge(file, failed.length, count(own, (t) => t.result === "pass"));
}
function classifyGo({ exitCode, report, files, root, tests }) {
  const ran = readGoTests(report, root);
  return byExit(exitCode, files.map((file) => judgeGo(file, tests[file], ran)));
}
/** The TRX gives no exception type: an assertion needs positive evidence (xUnit and MSTest name the assert, NUnit says
 * `Expected` or numbers the stack) and none of the ways each framework words an unexpected exception. */
const DOTNET_ASSERT = /^(?:\w*Assert\.\w+(?:\(\) Failure| failed\.)|\s+Expected\b|Multiple failures or warnings in test:)/;
const DOTNET_NUMBERED_STACK = /^1\)\s+at /m;
const DOTNET_EXCEPTION = /^(?:\w+ ?: )?[\w.+`]+ : /m;
const dotnetThrew = (message) => message.includes("threw exception") || DOTNET_EXCEPTION.test(message);
const dotnetAsserted = ({ outcome, message, stack }) =>
  outcome === "Failed" && (DOTNET_ASSERT.test(message) || DOTNET_NUMBERED_STACK.test(stack)) && !dotnetThrew(message);
const DOTNET_NOT_RUN = new Set(["NotExecuted", "Inconclusive"]);
function judgeDotnet(file, { project, classes, partial, reason: why }, ran, results) {
  const unverified = (reason) => ({ verdict: "unverified", reason });
  if (partial) return unverified(`${file} declares the partial class ${partial}; the TRX cannot tell which file its tests are in`);
  if (!project) return unrunVerdict(noTestProject(file, why)); // HU-6250: these four never ran
  if (project !== ran) return unrunVerdict(`${file} is not in ${ran}, the test project kj ran`);
  if (!classes.length) return unrunVerdict(`kj found no class in ${file}`);
  const own = results.filter((t) => classes.includes(t.className) && !DOTNET_NOT_RUN.has(t.outcome));
  if (!own.length) return unrunVerdict(`${file}: no test of it ran`);
  const failed = own.filter((t) => t.outcome !== "Passed");
  if (!failed.every(dotnetAsserted)) return untold(file);
  return judge(file, failed.length, own.length - failed.length);
}
const DOTNET_BUILD_ERROR = /\berror [A-Z]+\d+:/;
/** Why part of the run is missing from the results (a framework that did not run, build or report), else null. */
function dotnetIncomplete(runs, frameworks, output) {
  const broken = runs.find((run) => run.failure !== null);
  if (broken) return `dotnet test could not run ${broken.framework}: ${broken.failure}`;
  const silent = frameworks.find((name) => !runs.some((run) => run.framework === name));
  if (silent) return `dotnet test wrote no report for ${silent} (did it build and start?)`;
  const line = output.split("\n").find((text) => DOTNET_BUILD_ERROR.test(text));
  return line ? `dotnet test reported a build error: ${line.trim()}` : null;
}
/** `report` is { trx, output }, one TRX per target framework: an incomplete run leaves every file unverified. */
function classifyDotnet({ exitCode, report, files, tests, frameworks = [], lead = files[0] }) {
  if (!report && exitCode !== 0) return { verdict: "unverified", reason: "dotnet test did not build (does it use code the card has not written yet?)" };
  if (!report) return error(`dotnet wrote no report (exit ${exitCode})`);
  const runs = report.trx.map(({ framework, text }) => ({ framework, results: readTrx(text), failure: trxRunError(text) }));
  const incomplete = dotnetIncomplete(runs, frameworks, report.output);
  if (incomplete) return { verdict: "unverified", reason: incomplete };
  const results = runs.flatMap((run) => run.results.map((result) => ({ ...result, framework: run.framework })));
  const ran = tests[lead].project; // the runner's project is the run's first file's
  return byExit(exitCode, files.map((file) => judgeDotnet(file, tests[file], ran, results)));
}
const isOwn = (file, root) =>(t) => Boolean(t.file) && resolve(root, t.file) === resolve(root, file);
/** `"before each" hook for "x"`, `"after all" hook in "suite"`, a named one as `"before each" hook: name for "x"`. */
const MOCHA_HOOK = /^"[^"]+" hook(?::.*)? (?:for|in) "/;
const mochaAsserted = ({ err }) => Boolean(err.stack?.startsWith("AssertionError"));
/** HU-6250: a hook that failed, another file's or a root one, or an error mocha caught outside any test (its phony runnable's title). */
const failedOutside = (failures) => failures.some((t) => MOCHA_HOOK.test(t.title) || t.title === "Uncaught error outside test suite");
function judgeMocha(file, root, { tests = [], passes = [], failures = [] }) {
  const own = isOwn(file, root);
  if (failures.some((t) => own(t) && MOCHA_HOOK.test(t.title))) return { verdict: "unverified", reason: `${file}: a mocha hook failed` };
  const ran = tests.filter(own);
  if (!ran.length) return unrunUnlessBroken(failedOutside(failures), notRun("mocha", file));
  const failed = ran.filter((t) => Object.keys(t.err ?? {}).length);
  if (!failed.every(mochaAsserted)) return untold(file);
  return judge(file, failed.length, count(passes, own));
}
const jsonLines = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
function judgeNodeTest(file, root, events) {
  // "subtestsFailed", on a suite or a parent test, only echoes its children's failures
  const inFile = events.filter(isOwn(file, root)).filter((e) => e.failureType !== "subtestsFailed");
  const own = inFile.filter((e) => !e.suite);
  const failed = own.filter((e) => e.result === "fail" && !e.skip);
  // a file that cannot load is a failed top-level test named as the file itself
  const broken = failed.some((e) => e.nesting === 0 && resolve(root, e.name) === resolve(root, file));
  // a suite's own failure (hook, throwing body) is reported on the suite only
  const hook = inFile.some((e) => e.failureType && (e.suite || e.failureType !== "testCodeFailure"));
  if (broken || hook) return { verdict: "unverified", reason: `${file} failed to load or a hook failed` };
  // HU-6250: only after its suites' failures, so a suite that threw before it registered a test is a file that ran and broke, never one not run
  if (!own.length) return unrunVerdict(`node --test reported no test for ${file}`);
  if (!failed.every((e) => e.assertion)) return untold(file);
  return judge(file, failed.length, count(own, (e) => e.result === "pass" && !e.skip));
}
function classifyMochaOrNode({ runner, exitCode, report, files, root }) {
  const events = runner === "node-test" ? jsonLines(report) : null;
  return byExit(exitCode, files.map((file) => (events ? judgeNodeTest(file, root, events) : judgeMocha(file, root, report))));
}
const RSPEC_ASSERTIONS = new Set(["RSpec::Expectations::ExpectationNotMetError", "RSpec::Expectations::MultipleExpectationsNotMetError"]);
/** A file that fails to load aborts the whole run: only the report's top-level messages say which one and why. */
function rspecLoadError(file, root, messages) {
  const names = (path) => path && resolve(root, path) === resolve(root, file);
  for (const message of messages) {
    const raised = /While loading (.+?\.rb) a `raise ([\w:]+)` occurred/.exec(message);
    if (names(raised?.[1])) return error(`${file} failed to load: ${raised[2]}`);
  }
  const broken = messages.find((message) => names(/An error occurred while loading (.+?\.rb)\./.exec(message)?.[1]));
  if (!broken) return null;
  if (broken.includes("LoadError:")) return { verdict: "unverified", reason: `${file} requires a file that does not exist yet or is not installed` };
  return error(`${file} failed to load: ${/^[A-Z][\w:]*:$/m.exec(broken)?.[0] ?? broken.trim()}`);
}
const RSPEC_LOAD_WORDINGS = [/While loading .+?\.rb a `raise [\w:]+` occurred/, /An error occurred while loading .+?\.rb\./];
/** An error outside the examples that is no file's load error (a hook, say), or one counted without a message: no example's failure proves red then. */
function rspecOutsideError(messages, counted = 0) {
  if (!counted) return null;
  const outside = messages.find((message) => !RSPEC_LOAD_WORDINGS.some((wording) => wording.test(message)));
  if (outside === undefined && counted <= messages.length) return null;
  const line = outside?.trim().split("\n")[0] ?? "no message in the report";
  return { verdict: "unverified", reason: `rspec reported an error outside the examples (a before(:all)/after(:all) hook or similar): ${line}` };
}
/** HU-6250: an example that started and never ended (one that exits), or a report with no summary (a formatter that broke), stopped the run there.
 * Limit: a before(:context) or after(:context) hook that only exits leaves no trace in the report. */
const rspecStopped = (examples, summary) => !summary || examples.some((e) => !e.status);
function judgeRspec(file, root, { examples = [], messages = [], summary }) {
  const broken = rspecLoadError(file, root, messages) ?? rspecOutsideError(messages, summary?.errors_outside_of_examples_count);
  if (broken) return broken;
  const own = examples.filter((e) => resolve(root, e.file_path) === resolve(root, file));
  if (!own.length && summary?.errors_outside_of_examples_count) return { verdict: "unverified", reason: `rspec stopped before running ${file} (another file failed to load)` };
  const stopped = rspecStopped(examples, summary);
  if (!own.length) return unrunUnlessBroken(stopped, notRun("rspec", file));
  const failed = own.filter((e) => e.status === "failed");
  if (!failed.every((e) => RSPEC_ASSERTIONS.has(e.exception?.class))) return untold(file);
  return ifStopped(stopped, "rspec", file, judge(file, failed.length, count(own, (e) => e.status === "passed")));
}
// HU-6250: pytest.exit() stopped the run, which only the console (`output`) says: a file left with no result then was taken, not unrun
const PYTEST_EXITED = /_pytest\.outcomes\.Exit: /;
function judgePytest(file, cases, root, output) {
  const own = casesOf(file, cases, root);
  if (!own.length) return unrunUnlessBroken(PYTEST_EXITED.test(output), notRun("pytest", file));
  const broken = own.find((t) => t.outcome === "error");
  if (broken) return judgeError(file, broken, root);
  const failed = own.filter((t) => t.outcome === "failure");
  const asserted = count(failed, ASSERTED.pytest);
  const names = failed.filter((t) => !ASSERTED.pytest(t)).map((t) => missingName(t, file, root));
  if (!asserted && names.includes(null)) return untold(file); // HU-6241: with no failed assertion, a failure that is neither one nor a missing name
  // judged as judgeTests judges it, a missing name counting as a failed test: a failure neither one explains is not counted
  const found = names.filter(Boolean);
  const judged = judge(file, asserted + found.length, count(own, (t) => t.outcome === "passed"));
  return found.length ? { ...judged, names: [...new Set(found)] } : judged;
}
const PYTEST_EXITS = { 3: "internal error", 4: "usage error" };
const PYTEST_NO_TESTS = 5; // HU-6250: no file of the run was collected
const PYTEST_INTERRUPTED = 2; // the run stopped early (collection errors, pytest.exit, Ctrl-C): its partial report says why a file did not run, never that all are red
/** A JVM report (one entry per report directory) with every entry null is no report. */
const isEmptyJvm = (runner, report) => runner in JVM && !Object.values(report ?? {}).some(Boolean);
/** A run judged per file of the tester's `files` (`root` resolves relative ones; a missing module must be in `boundary`, the project, `root` by default), so no file rides on another's failure.
 * HU-6014: with `proveGreen` a passed vitest, jest or pytest run is read from its report too: green then needs a passed test in every file. */
function judgeRun({ runner = "vitest", exitCode, report, files, root = "/", boundary = root, autoload = {}, classes = {}, types = {}, tests = {}, frameworks, proveGreen = false, lead, output = "" }) {
  if (!Number.isInteger(exitCode)) return error("the runner did not finish (killed, timed out or not started)");
  if (runner === "dotnet") return classifyDotnet({ exitCode, report, files, tests, frameworks, lead }); // a passed run is read from the report too
  if (runner === "pytest" && exitCode === PYTEST_NO_TESTS) return unrunVerdict("pytest: no tests collected", "error"); // HU-6250: none of them ran
  const byReport = ["phpunit", "swift", "go", "mocha", "node-test", "rspec"].includes(runner) || runner in JVM || DART.has(runner); // their passed run is read from the report too
  if (exitCode === 0 && !byReport && !proveGreen) return GREEN;
  if (runner === "pytest" && PYTEST_EXITS[exitCode]) return error(`pytest: ${PYTEST_EXITS[exitCode]}`);
  const empty = isEmptyJvm(runner, report);
  if (empty && exitCode !== 0) return classifyJunit({ runner, exitCode, report: report ?? {}, files, root, autoload, classes, output }); // HU-6250: no module wrote a report: a file was not built only when the output says its module's build failed
  if (!report && exitCode !== 0 && DART.has(runner)) return { verdict: "unverified", reason: `${runner} wrote no report (exit ${exitCode})` };
  if (!report && exitCode !== 0 && runner === "mocha") return { verdict: "unverified", reason: "mocha wrote no report (a file failed to load: does it import code the card has not written yet?)" };
  if (empty || !report) return error(`${runner} wrote no report (exit ${exitCode})`);
  if (runner === "rspec") return byExit(exitCode, files.map((file) => judgeRspec(file, root, report)));
  if (runner === "mocha" || runner === "node-test") return classifyMochaOrNode({ runner, exitCode, report, files, root });
  if (runner === "vitest" || runner === "jest") return byExit(exitCode, ownEntries(report, files, root).map((f) => judgeEntry(f, root, boundary, runner, output)));
  if (DART.has(runner)) return classifyDart({ runner, exitCode, report, files, root });
  if (runner === "swift") return classifySwift({ exitCode, report, files, types });
  if (runner === "go") return classifyGo({ exitCode, report, files, root, tests });
  if (byReport) return classifyJunit({ runner, exitCode, report, files, root, autoload, classes, output });
  const cases = readTestcases(report);
  const verdicts = files.map((file) => judgePytest(file, cases, root, output));
  const judged = byExit(exitCode, verdicts);
  // HU-6241: an interrupted run is red only when each file's red is its own collection error
  return exitCode === PYTEST_INTERRUPTED && judged.verdict === "red" && !verdicts.every((v) => v.collection) ? error("pytest: interrupted") : judged;
}
// HU-6127: each test's status by file, for the runners JavaScript, TypeScript and Python tests run with: their reports give it test by test
const vitestStatuses = (report, file, root) => (ownEntries(report, [file], root)[0].assertionResults ?? []).map((a) => a.status);
const MOCHA_LISTS = { passes: "passed", pending: "pending", failures: "failed" };
const nodeTestStatus = (e) => {
  if (e.skip) return "skipped or todo"; // kj's node:test reporter writes a todo as a skip
  return e.result === "pass" ? "passed" : "failed";
};
const TEST_STATUSES = {
  vitest: vitestStatuses,
  jest: vitestStatuses,
  mocha: (report, file, root) => Object.entries(MOCHA_LISTS).flatMap(([list, status]) => (report[list] ?? []).filter(isOwn(file, root)).map(() => status)),
  "node-test": (report, file, root) => jsonLines(report).filter(isOwn(file, root)).map(nodeTestStatus),
  pytest: (report, file, root) => casesOf(file, readTestcases(report), root).map((t) => t.outcome),
};
const RED_STATUSES = new Set(["failed", "failure", "error"]); // pytest's JUnit says failure or error
/** HU-6127: whether kj reads from the runner's report each test's status: vitest's, jest's, mocha's, node:test's and pytest's. */
export const readsEachTest = (runner) => Object.hasOwn(TEST_STATUSES, runner);
/** HU-6127: the first file with no failed test and a test its report gives as anything but passed (skipped, todo, pending, disabled), with that status; else null. */
function testNotRun({ runner, report, files, root }) {
  for (const file of files) {
    const statuses = TEST_STATUSES[runner](report, file, root);
    const status = statuses.some((s) => RED_STATUSES.has(s)) ? null : statuses.find((s) => s !== "passed");
    if (status) return { file, status };
  }
  return null;
}
/** The run's verdict, as judgeRun gives it. HU-6127: with `everyTest`, a green run of a runner readsEachTest names is an error when a file that
 * passes has a test that did not run: a retry that only changes values is recorded without a red only when every test of its files passed. */
function judgedRun({ everyTest = false, runner = "vitest", root = "/", ...run }) {
  const judged = judgeRun({ ...run, runner, root });
  const off = everyTest && judged.verdict === "green" && readsEachTest(runner) ? testNotRun({ ...run, runner, root }) : null;
  return off ? error(`${off.file}: a test did not run, ${runner} reports it as ${off.status}`) : judged;
}
export const classify = (run) => withoutMark(judgedRun(run));
/** HU-6250: the round's verdict, kj test's: a red of the files the runner ran, `unrun` naming the others with their reason; none ran: classify's verdict, never a red, with `noneRan`. */
export const classifyRound = (run) => withoutUnrun(judgedRun, run);
export const lastLines = (text, count = 20) => text.trimEnd().split("\n").slice(-count).join("\n");
