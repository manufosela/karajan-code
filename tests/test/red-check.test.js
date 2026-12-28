// HU-5332: kj test picks the project's test runner for the tester's files and reads its report, without running anything here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    expect([chooseRunner({ pkg: { devDependencies: { ava: "^6" } }, python: "requests\n" }, files), chooseRunner({}, files)]).toEqual([null, null]);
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
    [0, report(), [a], { verdict: "green", reason: "the run passed" }], // only phpunit's passed run is read from its report (HU-5603)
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
    ["an assertion beside a TypeError", xml(failure("AssertionError"), failure("TypeError")), { verdict: "red", reason: "1 test(s) failed" }],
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
    expect(judged(xml(tc("", "tests.test_b", "tests/test_b.py")), 0).verdict).toBe("green"); // only phpunit's passed run is read from its report (HU-5603)
    expect([3, 4, 5].map((code) => judged(xml(failure("AssertionError")), code))).toEqual(["internal error", "usage error", "no tests collected"].map((w) => ({ verdict: "error", reason: `pytest: ${w}` })));
    expect(judged(null, 2)).toEqual({ verdict: "error", reason: "pytest wrote no report (exit 2)" });
  });
  it("is never red on exit 2, an interrupted run, though it still tells why a file did not run", () => {
    expect(judged(xml(failure("AssertionError")), 2)).toEqual({ verdict: "error", reason: "pytest: interrupted" });
    expect(judged(xml(collection("E ModuleNotFoundError: No module named &apos;slug&apos;")), 2)).toEqual({ verdict: "unverified", reason: "tests/test_a.py imports a module that does not exist yet or is not installed" });
    expect(judged(xml(collection("E SyntaxError: x")), 2)).toEqual({ verdict: "error", reason: "tests/test_a.py: collection failure" });
  });
});
describe("chooseRunner phpunit (HU-5603)", () => {
  const composer = { "require-dev": { "phpunit/phpunit": "^10.5" }, autoload: { "psr-4": { "App\\": "src/" } }, "autoload-dev": { "psr-4": { "Tests\\": ["tests/"], "App\\": "stubs/" } } };
  const pkg = { devDependencies: { vitest: "^4" } };
  it("runs .php files with phpunit, before vitest, with a junit report and the merged PSR-4 map", () => {
    expect(chooseRunner({ pkg, composer, reportFile }, ["tests/ATest.php", "-BTest.php"])).toEqual({ name: "phpunit", command: "vendor/bin/phpunit",
      args: ["--do-not-cache-result", "--log-junit", "/tmp/r.json", "tests/ATest.php", "./-BTest.php"], autoload: { "App\\": ["src/", "stubs/"], "Tests\\": ["tests/"] } });
    expect(chooseRunner({ composer: { require: { "phpunit/phpunit": "^10" } }, reportFile }, ["ATest.php"])).toMatchObject({ name: "phpunit", autoload: {} });
  });
  it("is not chosen without phpunit/phpunit, nor when any file is not .php", () => {
    expect(chooseRunner({ composer: { require: { php: "^8" } }, reportFile }, ["ATest.php"])).toBeNull();
    expect(chooseRunner({ pkg, composer, reportFile }, ["tests/ATest.php", "tests/a.test.js"])).toMatchObject({ name: "vitest" });
  });
});
describe("classify phpunit (HU-5603)", () => {
  const tc = (inner = "", file = "/p/tests/ATest.php") => `<testcase name="testX" file="${file}" class="Tests\\ATest" classname="Tests.ATest">${inner}</testcase>`;
  const xml = (...cases) => `<testsuites><testsuite name="CLI Arguments"><testsuite name="Tests\\ATest" file="/p/tests/ATest.php">${cases.join("")}</testsuite></testsuite></testsuites>`;
  const failure = (type) => tc(`<failure type="PHPUnit\\Framework\\${type}">Tests\\ATest::testX\nnope\n\n/p/tests/ATest.php:8</failure>`);
  const error = (type, message) => tc(`<error type="${type}">Tests\\ATest::testX\n${type}: ${message}\n\n/p/tests/ATest.php:9</error>`);
  const notFound = (name) => error("Error", `Class &quot;${name}&quot; not found`);
  const autoload = { "App\\": "src/", "App\\Deep\\": ["lib/"], "Out\\": "../out/", "Here\\": "" };
  const judged = (report, { exitCode = 1, root = "/p" } = {}) => classify({ runner: "phpunit", exitCode, report, files: ["tests/ATest.php"], root, autoload });
  const hook = { verdict: "unverified", reason: "tests/ATest.php: the report could not tell an assertion from a hook error" };
  const missing = (failed, path) => ({ verdict: "red", reason: `${failed} test(s) failed; missing module(s) not written yet: ${path}` });
  it.each([
    ["an ExpectationFailedException", xml(failure("ExpectationFailedException"), tc()), { verdict: "red", reason: "1 test(s) failed" }],
    ["an AssertionFailedError", xml(failure("AssertionFailedError")), { verdict: "red" }],
    ["a RuntimeException only", xml(error("RuntimeException", "boom")), hook],
    ["a missing autoloaded class", xml(notFound("App\\Slug")), missing(0, "src/Slug.php")],
    ["the longest prefix", xml(notFound("App\\Deep\\Slug"), failure("AssertionFailedError")), missing(1, "lib/Slug.php")],
    ["a missing class and a RuntimeException", xml(notFound("App\\Slug"), error("RuntimeException", "boom")), hook],
    ["a failure and a RuntimeException", xml(failure("AssertionFailedError"), error("RuntimeException", "boom")), hook],
    ["a missing class and a failure", xml(notFound("App\\Slug"), failure("ExpectationFailedException")), missing(1, "src/Slug.php")],
    ["a class outside the map", xml(notFound("Vendor\\Slug")), hook],
    ["a class outside the project", xml(notFound("Out\\Slug")), hook],
    ["a missing class another file references", xml(notFound("App\\Slug").replace("/p/tests/ATest.php:9", "/p/src/Service.php:7\n/p/tests/ATest.php:9")), hook],
    ["no testcase for the file", xml(tc("", "/p/tests/BTest.php")), { verdict: "unverified", reason: "phpunit's report has no test for tests/ATest.php" }],
    ["only passing tests", xml(tc()), { verdict: "green" }],
    ["only skipped tests", xml(tc("<skipped/>")), { verdict: "error", reason: "tests/ATest.php: no test ran" }],
  ])("%s", (_, report, expected) => expect(judged(report)).toMatchObject(expected));
  it("is unverified for a class whose file is already on disk, under any prefix Composer falls back to", () => {
    const root = mkdtempSync(join(tmpdir(), "kj-red-php-"));
    try {
      mkdirSync(join(root, "src/Deep"), { recursive: true });
      writeFileSync(join(root, "Slug.php"), "<?php\n"); writeFileSync(join(root, "src/Deep/Slug.php"), "<?php\n"); // App\Deep\Slug: absent from lib/, there under App\
      expect(["Here\\Slug", "App\\Deep\\Slug"].map((name) => judged(xml(notFound(name)).replaceAll("/p/", `${root}/`), { root }).verdict)).toEqual(["unverified", "unverified"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("is an error without report, on exit 0 too: only the report proves every file ran", () => {
    expect(judged(null, { exitCode: 0 })).toEqual({ verdict: "error", reason: "phpunit wrote no report (exit 0)" });
    expect(judged(null, { exitCode: 255 })).toEqual({ verdict: "error", reason: "phpunit wrote no report (exit 255)" });
  });
  it("is not green on exit 0 when the file's only testcase is skipped", () => {
    expect(judged(xml(tc("<skipped/>")), { exitCode: 0 })).toEqual({ verdict: "error", reason: "tests/ATest.php: no test ran" });
  });
  it("keeps unverified, whatever the exit, a file the report lacks: PHPUnit 9 runs only the first file given", () => {
    const both = (report, exitCode) => classify({ runner: "phpunit", exitCode, report, files: ["tests/ATest.php", "tests/BTest.php"], root: "/p", autoload });
    const absent = { verdict: "unverified", reason: "phpunit's report has no test for tests/BTest.php" };
    expect([both(xml(tc()), 0), both(xml(failure("ExpectationFailedException")), 1)]).toEqual([absent, absent]);
    expect(both(xml(tc(), tc("", "/p/tests/BTest.php")), 0)).toEqual({ verdict: "green", reason: "the run passed" });
  });
});
describe("chooseRunner maven and gradle (HU-5604)", () => {
  const has = (...names) => (name) => names.includes(name);
  const source = () => "package com.ex;\n";
  const pkg = { devDependencies: { vitest: "^4" } };
  const root = "src/test/java/com/ex/ATest.java";
  const app = "app/src/test/java/com/ex/BTest.java";
  const deep = "a/b/src/integrationTest/kotlin/com/ex/CTest.kt";
  it("runs only the root classes with maven, mvnw when present, before vitest", () => {
    expect(chooseRunner({ pkg, has: has("pom.xml"), source, reportFile }, [root])).toEqual({ name: "maven", command: "mvn",
      args: ["-B", "--fail-at-end", "test", "-Dtest=com.ex.ATest","-Dsurefire.failIfNoSpecifiedTests=false"], classes: { [root]: "com.ex.ATest" }, reportDirs: ["target/surefire-reports"] });
    expect(chooseRunner({ has: has("pom.xml", "mvnw"), source, reportFile }, [root]).command).toBe("./mvnw");
  });
  it("adds the modules to maven when any is not the root, reading only their reports", () => {
    expect(chooseRunner({ has: has("pom.xml"), source, reportFile }, [app, deep])).toMatchObject({ reportDirs: ["app/target/surefire-reports", "a/b/target/surefire-reports"],
      args: ["-B", "--fail-at-end", "test", "-Dtest=com.ex.BTest,com.ex.CTest", "-Dsurefire.failIfNoSpecifiedTests=false", "-pl", "app,a/b", "-am"] });
  });
  it("gives each gradle module's task, the root's qualified too, its own --tests, gradle winning over maven", () => {
    const other = "app/src/test/kotlin/com/ex/DTest.kt";
    expect(chooseRunner({ pkg, has: has("settings.gradle.kts", "pom.xml"), source, reportFile }, [app, root, deep, other])).toMatchObject({ name: "gradle", command: "gradle",
      reportDirs: ["app/build/test-results/test", "build/test-results/test", "a/b/build/test-results/test"],
      args: [":app:test", "--rerun", "--tests", "com.ex.BTest", "--tests", "com.ex.DTest", ":test", "--rerun", "--tests", "com.ex.ATest", ":a:b:test", "--rerun", "--tests", "com.ex.CTest", "--continue", "--console=plain"] });
    expect(["build.gradle", "build.gradle.kts", "settings.gradle"].map((f) => chooseRunner({ has: has(f, "gradlew"), source, reportFile }, [root]).command)).toEqual(["./gradlew", "./gradlew", "./gradlew"]);
  });
  it("takes the class from the file's own package declaration, not from its directories", () => {
    const sources = { "src/test/java/com/ex/ATest.java": "// x\npackage org.other;\n", "src/test/kotlin/BTest.kt": "package com.example\n\nclass BTest\n", "src/test/java/com/ex/CTest.java": "class CTest {}\n" };
    expect(chooseRunner({ has: has("pom.xml"), source: (path) => sources[path], reportFile }, Object.keys(sources)).classes)
      .toEqual({ "src/test/java/com/ex/ATest.java": "org.other.ATest", "src/test/kotlin/BTest.kt": "com.example.BTest", "src/test/java/com/ex/CTest.java": "CTest" });
  });
  it("ignores a package line inside a comment", () => {
    const commented = () => "/*\npackage old.example;\n*/\npackage com.ex;\n";
    expect(chooseRunner({ has: has("pom.xml"), source: commented, reportFile }, [root]).classes).toEqual({ [root]: "com.ex.ATest" });
  });
  it("reads a package name written with spaces around its dots", () => {
    expect(chooseRunner({ has: has("pom.xml"), source: () => "package com . ex ;\n", reportFile }, [root]).classes).toEqual({ [root]: "com.ex.ATest" });
  });
  it("is not chosen for a file that maps to no test class, or without a build file", () => {
    expect([["tests/ATest.java"], [root, "src/test/resources/x.json"], [root, "tests/a.test.js"]].map((files) => chooseRunner({ has: has("pom.xml"), source, reportFile }, files))).toEqual([null, null, null]);
    expect(chooseRunner({ has: has(), source, reportFile }, [root])).toBeNull();
  });
});
describe.each(["maven", "gradle"])("classify %s (HU-5604)", (runner) => {
  const file = "src/test/java/com/ex/ATest.java";
  const tc = (inner = "", classname = "com.ex.ATest") => `<testcase name="t" classname="${classname}" time="0.002">${inner}</testcase>`;
  const bad = (type, tag = "failure", classname) => tc(`<${tag} message="x" type="${type}"><![CDATA[${type}: x\n\tat com.ex.ATest.t(ATest.java:7)\n]]></${tag}>`, classname);
  const xml = (...cases) => `<testsuite name="com.ex.ATest">${cases.join("")}</testsuite>`;
  const dir = runner === "maven" ? "target/surefire-reports" : "build/test-results/test";
  const judged = (report, exitCode = 1) => classify({ runner, exitCode, report: report && { [dir]: report }, files: [file], classes: { [file]: "com.ex.ATest" } });
  it("judges the same class in two modules only by its own module's report", () => {
    const files = [`a/${file}`, `b/${file}`];
    const report = { [`a/${dir}`]: xml(bad("java.lang.AssertionError")), [`b/${dir}`]: xml(tc()) };
    const classes = Object.fromEntries(files.map((f) => [f, "com.ex.ATest"]));
    expect(classify({ runner, exitCode: 1, report, files, classes })).toEqual({ verdict: "green", reason: `${files[1]} has no failing test` });
  });
  const hook = { verdict: "unverified", reason: `${file}: the report could not tell an assertion from a hook error` };
  const absent = { verdict: "unverified", reason: `${runner}'s report has no test for ${file} (does the test code compile?)` };
  const thrown = bad("java.lang.IllegalStateException", "error");
  it.each([
    ["an AssertionFailedError", xml(bad("org.opentest4j.AssertionFailedError"), tc()), { verdict: "red", reason: "1 test(s) failed" }],
    ["a java.lang.AssertionError", xml(bad("java.lang.AssertionError")), { verdict: "red" }],
    ["a ComparisonFailure and a MultipleFailuresError", xml(bad("org.junit.ComparisonFailure"), bad("org.opentest4j.MultipleFailuresError")), { verdict: "red", reason: "2 test(s) failed" }],
    ["an IllegalStateException only", xml(thrown), hook],
    ["an IllegalStateException written as a failure", xml(bad("java.lang.IllegalStateException")), hook],
    ["an assertion and an IllegalStateException", xml(bad("java.lang.AssertionError"), thrown), hook],
    ["nested class cases", xml(bad("java.lang.AssertionError", "failure", "com.ex.ATest$Inner")), { verdict: "red", reason: "1 test(s) failed" }],
    ["no testcase for the file", xml(bad("java.lang.AssertionError", "failure", "com.ex.ATestOther")), absent],
    ["only passing tests", xml(tc()), { verdict: "green" }],
    ["only skipped tests", xml(tc("<skipped/>")), { verdict: "error", reason: `${file}: no test ran` }],
  ])("%s", (_, report, expected) => expect(judged(report)).toMatchObject(expected));
  it("without report is unverified on a failed build and an error on exit 0", () => {
    expect(judged(null)).toEqual(absent);
    expect(judged(null, 0)).toEqual({ verdict: "error", reason: `${runner} wrote no report (exit 0)` });
  });
  it("is judged from the report on exit 0", () => {
    expect(judged(xml(tc()), 0)).toEqual({ verdict: "green", reason: "the run passed" });
    expect(judged(xml(tc("", "com.ex.BTest")), 0)).toEqual(absent);
  });
  const other = "src/test/java/com/ex/BTest.java";
  const twoFilesExit0 = (report) => classify({ runner, exitCode: 0, report: { [dir]: report }, files: [file, other], classes: { [file]: "com.ex.ATest", [other]: "com.ex.BTest" } });
  it("is unverified on exit 0 when one file passes and another is not in the report", () => {
    expect(twoFilesExit0(xml(tc()))).toEqual({ verdict: "unverified", reason: `${runner}'s report has no test for ${other} (does the test code compile?)` });
  });
  it("is green for the passing file, never the whole run, on exit 0 when another file fails", () => {
    expect(twoFilesExit0(xml(tc(), bad("org.opentest4j.AssertionFailedError", "failure", "com.ex.BTest")))).toEqual({ verdict: "green", reason: `${file} has no failing test` });
  });
  it("reads failures on exit 0 too: the build may ignore them", () => {
    expect(judged(xml(bad("org.opentest4j.AssertionFailedError"), tc()), 0)).toEqual({ verdict: "red", reason: "1 test(s) failed" });
    expect(judged(xml(thrown), 0)).toEqual(hook);
  });
});
describe("chooseRunner Android (HU-5605)", () => {
  const has = (...names) => (name) => names.includes(name);
  const unit = "app/src/test/java/com/ex/ATest.java";
  const device = "app/src/androidTest/java/com/ex/BTest.java";
  const lib = "lib/src/test/java/com/ex/CTest.java";
  const chosen = (files, builds) => chooseRunner({ has: has("settings.gradle.kts"), source: (path) => (path.includes("src/") ? "package com.ex;\n" : (builds[path] ?? "")), reportFile }, files);
  const APP = { "app/build.gradle.kts": "plugins {\n  alias(libs.plugins.android.application)\n}\n" };
  const PROP = "-Pandroid.testInstrumentationRunnerArguments.class=";
  const END = ["--continue", "--console=plain"];
  const UNIT_DIR = "app/build/test-results/testDebugUnitTest";
  const DEVICE_DIR = "app/build/outputs/androidTest-results/connected/debug";
  it.each([
    ["app/build.gradle.kts", 'plugins { id("com.android.application") }'],
    ["app/build.gradle", "apply plugin: 'com.android.library'"],
    ["app/build.gradle", "plugins { id 'com.android.dynamic-feature' }"],
    ["app/build.gradle.kts", 'plugins { id("com.android.test") }'],
    ["app/build.gradle.kts", "plugins { alias(libs.plugins.android.library) }"],
    ["app/build.gradle", "plugins { alias(libs.plugins.android.application) }"],
  ])("runs the debug unit test task when %s says %s", (path, text) => {
    expect(chosen([unit], { [path]: text })).toMatchObject({ args: [":app:testDebugUnitTest", "--rerun", "--tests", "com.ex.ATest", ...END], reportDirs: [UNIT_DIR] });
  });
  it("runs instrumented classes with the connected task and the class property, telling which files they are", () => {
    expect(chosen([device], APP)).toMatchObject({ args: [":app:connectedDebugAndroidTest", "--rerun", `${PROP}com.ex.BTest`, ...END], reportDirs: [DEVICE_DIR], instrumented: [device] });
  });
  it("takes a variant's instrumented source set, androidTestDebug, as instrumented", () => {
    const variant = "app/src/androidTestDebug/kotlin/com/ex/BTest.kt";
    expect(chosen([variant], APP)).toMatchObject({ args: [":app:connectedDebugAndroidTest", "--rerun", `${PROP}com.ex.BTest`, ...END], reportDirs: [DEVICE_DIR], instrumented: [variant] });
  });
  it("runs both tasks for a module with both kinds, and a plain module's test task", () => {
    const other = "other/src/androidTest/kotlin/com/ex/DTest.kt";
    expect(chosen([device, unit, lib, other], { ...APP, "other/build.gradle": "apply plugin: 'com.android.library'" })).toMatchObject({
      args: [":app:testDebugUnitTest", "--rerun", "--tests", "com.ex.ATest", ":app:connectedDebugAndroidTest", "--rerun", ":lib:test", "--rerun", "--tests", "com.ex.CTest", ":other:connectedDebugAndroidTest", "--rerun", `${PROP}com.ex.BTest,com.ex.DTest`, ...END],
      reportDirs: [DEVICE_DIR, UNIT_DIR, "lib/build/test-results/test", "other/build/outputs/androidTest-results/connected/debug"], instrumented: [device, other] });
  });
  it("applies a plugin declared on the same line as another one with `apply false`", () => {
    const text = 'plugins { id("com.android.application"); id("org.example") apply false }';
    expect(chosen([unit], { "app/build.gradle.kts": text })).toMatchObject({ reportDirs: [UNIT_DIR] });
  });
  it.each(['plugins { id("java-library") }', "plugins { alias(libs.plugins.android.application) apply false }", 'plugins { id("com.android.application") apply false }', 'id("com.android.application") version "8.1.0" apply false', "id 'com.android.library' version '8.1.0' apply(false)", '// id("com.android.application")'])("keeps a module that does not apply the plugin as plain Gradle: %s", (text) => {
    const runner = chosen([unit, device], { "app/build.gradle.kts": text });
    expect(runner).toMatchObject({ args: [":app:test", "--rerun", "--tests", "com.ex.ATest", "--tests", "com.ex.BTest", ...END], reportDirs: ["app/build/test-results/test"] });
    expect(runner.instrumented).toBeUndefined();
  });
});
describe("classify Android (HU-5605)", () => {
  const unit = "app/src/test/java/com/ex/ATest.java";
  const device = "app/src/androidTest/java/com/ex/ATest.java";
  const [UNIT_DIR, DEVICE_DIR] = ["app/build/test-results/testDebugUnitTest", "app/build/outputs/androidTest-results/connected/debug"];
  const xml = (inner = "") => `<testsuite name="com.ex.ATest"><testcase name="t" classname="com.ex.ATest" time="0.0">${inner}</testcase></testsuite>`;
  const typed = (type) => xml(`<failure message="x" type="${type}">${type}: x</failure>`);
  const typeless = (text) => xml(`<failure>${text}\n\tat org.junit.Assert.fail(Assert.java:89)\n</failure>`);
  const judged = (files, report) => classify({ runner: "gradle", exitCode: 1, report, files, classes: Object.fromEntries(files.map((f) => [f, "com.ex.ATest"])) });
  const hook = (file) => ({ verdict: "unverified", reason: `${file}: the report could not tell an assertion from a hook error` });
  it("judges a unit report by the failure's type", () => {
    expect(judged([unit], { [UNIT_DIR]: typed("java.lang.AssertionError") })).toMatchObject({ verdict: "red" });
    expect(judged([unit], { [UNIT_DIR]: typed("java.lang.IllegalStateException") })).toEqual(hook(unit));
  });
  it("reads the exception class from the text of a failure without type", () => {
    expect(judged([device], { [DEVICE_DIR]: typeless("java.lang.AssertionError: expected:&lt;2&gt; but was:&lt;1&gt;") })).toMatchObject({ verdict: "red" });
    expect(judged([device], { [DEVICE_DIR]: typeless("java.lang.AssertionError") })).toMatchObject({ verdict: "red" });
    expect(judged([device], { [DEVICE_DIR]: typeless("java.lang.IllegalStateException: boom") })).toEqual(hook(device));
  });
  it("judges each file only by its own report directory", () => {
    const report = { [UNIT_DIR]: typed("java.lang.AssertionError"), [DEVICE_DIR]: xml() };
    expect(judged([unit, device], report)).toEqual({ verdict: "green", reason: `${device} has no failing test` });
    expect(judged([unit], { [UNIT_DIR]: null, [DEVICE_DIR]: typed("java.lang.AssertionError") })).toMatchObject({ verdict: "unverified" });
  });
});
describe("lastLines", () => {
  it("keeps the last 20 lines", () => expect(lastLines(`${Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n")}\n`).split("\n")).toEqual(Array.from({ length: 20 }, (_, i) => `l${i + 10}`)));
});
