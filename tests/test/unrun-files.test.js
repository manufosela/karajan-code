// HU-6250: unit tests for unrun test file tracking and round classification.
import { describe, expect, it, vi } from "vitest";
import { goRunner } from "../../src/test/go-report.js";
import { chooseRunner, classify, classifyRound } from "../../src/test/red-check.js";
import { unrunNote, unrunSummary, unrunVerdict, withoutMark, withoutUnrun } from "../../src/test/unrun-files.js";

describe("unrunVerdict and withoutMark", () => {
  it("marks an unrun file with unverified by default or the given verdict", () => {
    expect(unrunVerdict("not collected")).toEqual({ verdict: "unverified", reason: "not collected", unrun: true });
    expect(unrunVerdict("absent from report", "error")).toEqual({ verdict: "error", reason: "absent from report", unrun: true });
  });

  it("strips only the boolean unrun mark while preserving an unrun list", () => {
    expect(withoutMark({ verdict: "error", reason: "absent", unrun: true })).toEqual({ verdict: "error", reason: "absent" });
    expect(withoutMark({ verdict: "red", reason: "1 test(s) failed" })).toEqual({ verdict: "red", reason: "1 test(s) failed" });
    expect(withoutMark({ verdict: "red", reason: "1 test(s) failed", unrun: [{ file: "b.js", reason: "absent" }] }))
      .toEqual({ verdict: "red", reason: "1 test(s) failed", unrun: [{ file: "b.js", reason: "absent" }] });
  });
});

describe("unrunSummary and unrunNote", () => {
  const unrun = [{ file: "a.test.js", reason: "not in report" }, { file: "b.test.js", reason: "outside" }];

  it("formats each unrun file with its reason", () => {
    expect(unrunSummary(unrun)).toBe("a.test.js (not in report); b.test.js (outside)");
    expect(unrunSummary([])).toBe("");
  });

  it("distinguishes partial unrun files from rounds where no test ran", () => {
    expect(unrunNote(unrun)).toBe("The runner did not run these test files, so they prove nothing yet: a.test.js (not in report); b.test.js (outside).");
    expect(unrunNote(unrun, true)).toBe("No test ran: the runner did not run any of the tester's files: a.test.js (not in report); b.test.js (outside).");
  });
});

describe("withoutUnrun", () => {
  const unrunFile = { verdict: "error", reason: "not in report", unrun: true };
  const red = { verdict: "red", reason: "1 test(s) failed" };
  const green = { verdict: "green", reason: "the run passed" };
  const broken = { verdict: "error", reason: "syntax error" };

  it("delegates directly when files are empty or none are unrun", () => {
    const judge = vi.fn(() => ({ ...red, unrun: true }));
    expect(withoutUnrun(judge, { files: [] })).toEqual(red);
    expect(withoutUnrun(vi.fn(() => red), { files: ["a.js", "b.js"] })).toEqual(red);
  });

  it("keeps a red verdict of the files that ran and lists unrun files", () => {
    const judge = vi.fn(({ files }) => (files.length === 1 && files[0] === "u.js" ? unrunFile : red));
    expect(withoutUnrun(judge, { files: ["r.js", "u.js"] })).toEqual({
      ...red,
      unrun: [{ file: "u.js", reason: "not in report" }],
    });
  });

  it("keeps green alongside unrun only when proveGreen is set", () => {
    const judge = vi.fn(({ files }) => {
      if (files.includes("u.js")) return files.length === 1 ? unrunFile : { verdict: "unverified", reason: "u.js absent" };
      return green;
    });
    expect(withoutUnrun(judge, { files: ["g.js", "u.js"], proveGreen: true })).toEqual({
      ...green,
      unrun: [{ file: "u.js", reason: "not in report" }],
    });
    expect(withoutUnrun(judge, { files: ["g.js", "u.js"], proveGreen: false })).toEqual({
      verdict: "unverified",
      reason: "u.js absent",
      unrun: [{ file: "u.js", reason: "not in report" }],
    });
  });

  it("falls back to the full-run verdict when ran files are neither red nor green", () => {
    const judge = vi.fn(({ files }) => {
      if (files.length === 1 && files[0] === "u.js") return unrunFile;
      return broken;
    });
    expect(withoutUnrun(judge, { files: ["b.js", "u.js"] })).toEqual({
      ...broken,
      unrun: [{ file: "u.js", reason: "not in report" }],
    });
  });

  it("marks noneRan when every file is unrun and prevents red or green verdicts", () => {
    const judgeRed = vi.fn(({ files }) => (files.length === 1 ? unrunFile : red));
    expect(withoutUnrun(judgeRed, { files: ["u1.js", "u2.js"] })).toEqual({
      verdict: "unverified",
      reason: "no test ran: u1.js (not in report); u2.js (not in report)",
      unrun: [{ file: "u1.js", reason: "not in report" }, { file: "u2.js", reason: "not in report" }],
      noneRan: true,
    });
    const judgeErr = vi.fn(() => unrunFile);
    expect(withoutUnrun(judgeErr, { files: ["u1.js"] })).toEqual({
      verdict: "error",
      reason: "not in report",
      unrun: [{ file: "u1.js", reason: "not in report" }],
      noneRan: true,
    });
  });

  it("preserves lead as the original first file across filtered calls", () => {
    const calls = [];
    const judge = vi.fn((run) => {
      calls.push({ files: run.files, lead: run.lead });
      return run.files.length === 1 && run.files[0] === "first.cs" ? unrunFile : red;
    });
    withoutUnrun(judge, { files: ["first.cs", "second.cs"] });
    expect(calls.every((c) => c.lead === "first.cs")).toBe(true);
    expect(calls.at(-1)).toEqual({ files: ["second.cs"], lead: "first.cs" });
  });
});

describe("classifyRound", () => {
  const root = "/p";
  const vitestEntry = (file, assertionResults, over = {}) => ({
    name: `${root}/${file}`,
    status: assertionResults.some((a) => a.status === "failed") || over.message ? "failed" : "passed",
    assertionResults,
    ...over,
  });

  it.each([
    ["fatal error and signal", "Test Suite 'ZBrokenTests' started.\nFatal error: broken setup\nerror: Exited with unexpected signal code 4\n"],
    ["signal only", "error: Exited with unexpected signal code 4\n"],
    ["failed suite", "Test Suite 'ZBrokenTests' failed (0.001 seconds).\n"],
  ])("refuses Swift class setup failure: %s", (_label, failure) => {
    const a = "Tests/CalcTests/RedTests.swift", b = "Tests/CalcTests/ZBrokenTests.swift";
    const output = "Test Case '-[CalcTests.RedTests testRed]' started.\n/p/RedTests.swift:5: error: -[CalcTests.RedTests testRed] : XCTAssertEqual failed: 1 != 2\nTest Case '-[CalcTests.RedTests testRed]' failed (0.001 seconds).\n";
    const run = { runner: "swift", exitCode: 1, report: { output: output + failure }, files: [a, b], types: { [a]: "CalcTests.RedTests", [b]: "CalcTests.ZBrokenTests" }, root };
    const round = classifyRound(run);
    expect(round.verdict).toBe("unverified");
    expect(round).toEqual(classify(run));
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
    const normal = classifyRound({ ...run, report: { output } });
    expect(normal.verdict).toBe("red");
    expect(normal.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it("keeps a vitest global setup error distinct from an empty collection", () => {
    const run = { runner: "vitest", exitCode: 1, report: { testResults: [] }, files: ["tests/a.test.js"], root };
    const broken = classifyRound({ ...run, output: "──── Unhandled Error ────\nError: global setup failed" });
    expect(broken.verdict).toBe("error");
    expect(broken.noneRan).not.toBe(true);
    expect(broken).toEqual(classify({ ...run, output: "──── Unhandled Error ────\nError: global setup failed" }));
    expect(classifyRound(run).noneRan).toBe(true);
  });

  it.each([
    ["before each hook", { title: '"before each" hook for "test b"', fullTitle: 'suite "before each" hook for "test b"', file: "/p/tests/setup.js", err: { stack: "Error: setup failed" } }],
    ["outside suite", { title: "Uncaught error outside test suite", fullTitle: "Uncaught error outside test suite", err: { stack: "Error: uncaught" } }],
  ])("refuses mocha %s beside an assertion failure", (_label, failure) => {
    const a = "tests/a.spec.js", b = "tests/b.spec.js";
    const red = { title: "red", fullTitle: "red", file: `${root}/${a}`, err: { stack: "AssertionError: fail" } };
    const report = { tests: [red], passes: [], pending: [], failures: [red, failure] };
    const run = { runner: "mocha", exitCode: 1, report, files: [a, b], root };
    const broken = classifyRound(run);
    expect(broken.verdict).toBe("unverified");
    expect(broken.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
    const normal = classifyRound({ ...run, report: { ...report, failures: [red] } });
    expect(normal.verdict).toBe("red");
    expect(normal.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it("refuses a pytest exit after an assertion instead of marking another file unrun", () => {
    const a = "tests/test_exit.py", b = "tests/test_z.py";
    const report = '<testsuite><testcase classname="tests.test_exit" name="test_red" file="tests/test_exit.py"><failure>tests/test_exit.py:2: AssertionError</failure></testcase></testsuite>';
    const run = { runner: "pytest", exitCode: 1, report, files: [a, b], root };
    const broken = classifyRound({ ...run, output: "!!!! _pytest.outcomes.Exit: broken run !!!!" });
    expect(broken.verdict).toBe("unverified");
    expect(broken.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
    const normal = classifyRound(run);
    expect(normal.verdict).toBe("red");
    expect(normal.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it("refuses a PHPUnit class setup failure reported as a suite without testcases", () => {
    const a = "tests/ATest.php", b = "tests/BTest.php";
    const red = `<testsuite name="ATest" file="${root}/${a}"><testcase name="testA" file="${root}/${a}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">fail</failure></testcase></testsuite>`;
    const run = { runner: "phpunit", exitCode: 1, files: [a, b], root };
    const broken = classifyRound({ ...run, report: `<testsuites>${red}<testsuite name="BTest" file="${root}/${b}" tests="0" errors="1"/></testsuites>` });
    expect(broken.verdict).toBe("unverified");
    expect(broken.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
    const normal = classifyRound({ ...run, report: `<testsuites>${red}</testsuites>` });
    expect(normal.verdict).toBe("red");
    expect(normal.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it("keeps Maven red when the report path contains fork and a class is absent", () => {
    const a = "src/test/java/com/ex/ATest.java", b = "src/test/java/com/ex/BTest.java";
    // The directory contains only TEST-com.ex.ATest.xml.
    const report = { "target/surefire-reports": '<testsuite><testcase classname="com.ex.ATest" name="red"><failure type="org.opentest4j.AssertionFailedError">fail</failure></testcase></testsuite>' };
    const output = "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project x: There are test failures.\n[ERROR] Please refer to /work/fork/target/surefire-reports for the individual test results.";
    const round = classifyRound({ runner: "maven", exitCode: 1, report, output, files: [a, b], classes: { [a]: "com.ex.ATest", [b]: "com.ex.BTest" }, root });
    expect(round.verdict).toBe("red");
    expect(round.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it.each([
    ["maven", "target/surefire-reports", "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project x: There are test failures.\n[ERROR] The forked VM terminated without properly saying goodbye. VM crash or System.exit called?"],
    ["gradle", "build/test-results/test", "Execution failed for task ':test'.\n> Process 'Gradle Test Executor 1' finished with non-zero exit value 1"],
  ])("refuses a %s round when the test process crashes after a sibling class reports", (runner, dir, output) => {
    const a = "src/test/java/com/ex/ATest.java", b = "src/test/java/com/ex/BTest.java";
    const report = { [dir]: '<testsuite><testcase classname="com.ex.ATest" name="red"><failure type="org.opentest4j.AssertionFailedError">fail</failure></testcase></testsuite>' };
    const round = classifyRound({ runner, exitCode: 1, report, output, files: [a, b], classes: { [a]: "com.ex.ATest", [b]: "com.ex.BTest" }, root });
    expect(round.verdict).toBe("unverified");
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
  });

  it.each([
    ["gradle", "Execution failed for task ':b:test'.\n> Process 'Gradle Test Executor 2' finished with non-zero exit value 1"],
    ["maven", "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project b: The forked VM terminated without properly saying goodbye"],
  ])("does not classify a failed %s test process as an unrun module", (runner, output) => {
    const a = "a/src/test/java/com/ex/ATest.java", b = "b/src/test/java/com/ex/BTest.java";
    const dir = runner === "gradle" ? "build/test-results/test" : "target/surefire-reports";
    const report = { [`a/${dir}`]: '<testsuite><testcase classname="com.ex.ATest" name="red"><failure type="org.opentest4j.AssertionFailedError">fail</failure></testcase></testsuite>', [`b/${dir}`]: null };
    const round = classifyRound({ runner, exitCode: 1, report, output, files: [a, b], classes: { [a]: "com.ex.ATest", [b]: "com.ex.BTest" }, root });
    expect(round.verdict).not.toBe("red");
    expect(round.noneRan).not.toBe(true);
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
  });

  it("reports a Gradle module as unrun when its test filter matches nothing beside a red module", () => {
    const a = "a/src/test/java/com/ex/ATest.java", b = "b/src/test/java/com/ex/BTest.java";
    const report = { "a/build/test-results/test": '<testsuite><testcase classname="com.ex.ATest" name="red"><failure type="org.opentest4j.AssertionFailedError">fail</failure></testcase></testsuite>', "b/build/test-results/test": null };
    const output = "Execution failed for task ':b:test'.\n> No tests found for given includes: [com.ex.BTest](--tests filter)";
    const round = classifyRound({ runner: "gradle", exitCode: 1, report, output, files: [a, b], classes: { [a]: "com.ex.ATest", [b]: "com.ex.BTest" }, root });
    expect(round.verdict).toBe("red");
    expect(round.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });

  it.each(["gradle", "maven"])("distinguishes an empty module from a failed build beside a red %s module", (runner) => {
    const a = "a/src/test/java/com/ex/ATest.java", b = "b/src/test/java/com/ex/BTest.java";
    const dir = runner === "gradle" ? "build/test-results/test" : "target/surefire-reports";
    const report = { [`a/${dir}`]: '<testsuite><testcase classname="com.ex.ATest" name="red"><failure type="org.opentest4j.AssertionFailedError">fail</failure></testcase></testsuite>', [`b/${dir}`]: null };
    const round = { runner, exitCode: 1, report, files: [a, b], classes: { [a]: "com.ex.ATest", [b]: "com.ex.BTest" }, root };
    const emptyOutput = runner === "gradle"
      ? "Execution failed for task ':a:test'\nExecution failed for task ':b:test'\nNo tests found"
      : "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project a: There are test failures.";
    const empty = classifyRound({ ...round, output: emptyOutput });
    expect(empty.verdict).toBe("red");
    expect(empty.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);

    const brokenOutput = runner === "gradle"
      ? "Execution failed for task ':b:compileTestJava'"
      : "[ERROR] COMPILATION ERROR :\n[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.13.0:testCompile (default-testCompile) on project b: Compilation failure";
    const broken = classifyRound({ ...round, output: brokenOutput });
    expect(broken.verdict).toBe("unverified");
    expect(broken.noneRan).not.toBe(true);
    expect(broken.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: b })]));
  });

  it("returns red with unrun when vitest has a red file and an uncollected file", () => {
    const report = { testResults: [vitestEntry("tests/a.test.js", [{ status: "failed", failureMessages: ["AssertionError: fail"] }])] };
    expect(classifyRound({ runner: "vitest", exitCode: 1, report, files: ["tests/a.test.js", "tests/scenarios/x.scenario.js"], root })).toEqual({
      verdict: "red",
      reason: "1 test(s) failed",
      unrun: [{ file: "tests/scenarios/x.scenario.js", reason: "/p/tests/scenarios/x.scenario.js is not in the report" }],
    });
  });

  it("refuses with error when a collected vitest file breaks instead of treating it as unrun", () => {
    const report = {
      testResults: [
        vitestEntry("tests/a.test.js", [{ status: "failed", failureMessages: ["AssertionError: fail"] }]),
        vitestEntry("tests/broken.test.js", [], { message: "SyntaxError: Unexpected token" }),
      ],
    };
    expect(classifyRound({ runner: "vitest", exitCode: 1, report, files: ["tests/a.test.js", "tests/broken.test.js"], root })).toEqual({
      verdict: "error",
      reason: "/p/tests/broken.test.js failed to run: SyntaxError: Unexpected token",
    });
  });

  it("reports noneRan when pytest collects no tests (exit 5)", () => {
    expect(classifyRound({ runner: "pytest", exitCode: 5, report: '<testsuite tests="0"/>', files: ["extra/test_a.py"], root })).toEqual({
      verdict: "error",
      reason: "pytest: no tests collected",
      unrun: [{ file: "extra/test_a.py", reason: "pytest: no tests collected" }],
      noneRan: true,
    });
  });

  it("keeps green with unrun when proveGreen is true and phpunit or vitest leaves a file out", () => {
    const report = { testResults: [vitestEntry("tests/a.test.js", [{ status: "passed" }])] };
    expect(classifyRound({ runner: "vitest", exitCode: 0, proveGreen: true, report, files: ["tests/a.test.js", "tests/b.test.js"], root })).toEqual({
      verdict: "green",
      reason: "the run passed",
      unrun: [{ file: "tests/b.test.js", reason: "/p/tests/b.test.js is not in the report" }],
    });
    const phpXml = `<testsuite><testcase name="t" file="${root}/tests/ATest.php"/></testsuite>`;
    expect(classifyRound({ runner: "phpunit", exitCode: 0, report: phpXml, files: ["tests/ATest.php", "tests/BTest.php"], root })).toEqual({
      verdict: "unverified",
      reason: "phpunit's report has no test for tests/BTest.php",
      unrun: [{ file: "tests/BTest.php", reason: "phpunit's report has no test for tests/BTest.php" }],
    });
  });

  it("gives a non-empty no-match -run pattern and noneRan when all _test.go files have no Test function", () => {
    const files = ["calc/bench_test.go", "calc/helper_test.go"];
    const sources = {
      "go.mod": "module example.com/go1\n",
      "calc/bench_test.go": "package calc\nfunc BenchmarkAdd(b *testing.B) {}\n",
      "calc/helper_test.go": "package calc\nfunc helper() {}\n",
    };
    const runner = goRunner((name) => name === "go.mod", (path) => sources[path] ?? "", files);
    expect(runner).toMatchObject({ name: "go", command: "go" });
    const runIdx = runner.args.indexOf("-run");
    expect(runIdx).toBeGreaterThanOrEqual(0);
    const pattern = runner.args[runIdx + 1];
    expect(pattern).toEqual(expect.stringMatching(/\S/));
    expect(["Test", "TestA", "TestOther", "Test_1"].some((t) => new RegExp(pattern).test(t))).toBe(false);
    const report = `${JSON.stringify({ Action: "output", Package: "example.com/go1/calc", Output: "testing: warning: no tests to run\n" })}\n${JSON.stringify({ Action: "pass", Package: "example.com/go1/calc", Elapsed: 0 })}\n`;
    const round = classifyRound({ runner: runner.name, exitCode: 0, report, files, tests: runner.tests });
    expect(round.noneRan).toBe(true);
    expect(round.verdict).toBe("unverified");
    expect(round.unrun).toEqual(files.map((file) => ({ file, reason: `go: ${file} has no Test function for go test to run` })));
  });

  it("gives the broken ran file's verdict and reason in vitest beside an uncollected file, in both orders", () => {
    const report = { testResults: [vitestEntry("tests/a.test.js", [], { message: "SyntaxError: Unexpected token" })] };
    for (const files of [["tests/a.test.js", "tests/scenarios/x.scenario.js"], ["tests/scenarios/x.scenario.js", "tests/a.test.js"]]) {
      expect(classifyRound({ runner: "vitest", exitCode: 1, report, files, root })).toEqual({
        verdict: "error",
        reason: "/p/tests/a.test.js failed to run: SyntaxError: Unexpected token",
        unrun: [{ file: "tests/scenarios/x.scenario.js", reason: "/p/tests/scenarios/x.scenario.js is not in the report" }],
      });
    }
  });

  it("gives the unverified ran file's reason in Go beside one with no Test function, in both orders", () => {
    const sources = {
      "go.mod": "module example.com/go1\n",
      "calc/linux_test.go": "//go:build linux\npackage calc\nfunc TestLinux(t *testing.T) {}\n",
      "calc/helper_test.go": "package calc\nfunc helper() {}\n",
    };
    const report = `${JSON.stringify({ Action: "output", Package: "example.com/go1/calc", Output: "testing: warning: no tests to run\n" })}\n${JSON.stringify({ Action: "pass", Package: "example.com/go1/calc", Elapsed: 0 })}\n`;
    for (const files of [["calc/linux_test.go", "calc/helper_test.go"], ["calc/helper_test.go", "calc/linux_test.go"]]) {
      const runner = goRunner((name) => name === "go.mod", (path) => sources[path] ?? "", files);
      expect(classifyRound({ runner: runner.name, exitCode: 0, report, files, tests: runner.tests })).toEqual({
        verdict: "unverified",
        reason: "go: calc/linux_test.go has build constraints, so kj cannot tell whether it was built",
        unrun: [{ file: "calc/helper_test.go", reason: "go: calc/helper_test.go has no Test function for go test to run" }],
      });
    }
  });

  it("is not green without proveGreen when the ran file passes and another was not run, in both orders", () => {
    const phpXml = `<testsuite><testcase name="t" file="${root}/tests/ATest.php"/></testsuite>`;
    for (const files of [["tests/ATest.php", "tests/BTest.php"], ["tests/BTest.php", "tests/ATest.php"]]) {
      const round = classifyRound({ runner: "phpunit", exitCode: 0, proveGreen: false, report: phpXml, files, root });
      expect(round.verdict).toBe("unverified");
      expect(round.reason).toContain("tests/BTest.php");
      expect(round.unrun).toEqual([{ file: "tests/BTest.php", reason: "phpunit's report has no test for tests/BTest.php" }]);
    }
  });
});

describe("interrupted runner lifecycle", () => {
  const root = "/p";
  it.each([false, true])("refuses a namespaced PHPUnit invalid provider with only App autoloaded (reversed: %s)", (reversed) => {
    const broken = "tests/BrokenTest.php", red = "tests/RedTest.php";
    const sources = {
      [broken]: "<?php\nnamespace Tests\\Unit;\nfinal class BrokenTest extends \\PHPUnit\\Framework\\TestCase { #[\\PHPUnit\\Framework\\Attributes\\DataProvider('cases')] public function testX(): void {} }\n",
      [red]: "<?php\nfinal class RedTest extends \\PHPUnit\\Framework\\TestCase { public function testRed(): void { $this->fail('failure'); } }\n",
    };
    const composer = { "require-dev": { "phpunit/phpunit": "^10.5" }, autoload: { "psr-4": { "App\\": "src/" } } };
    const report = `<testsuite><testcase name="testRed" file="${root}/${red}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">failure</failure></testcase></testsuite>`;
    const files = reversed ? [red, broken] : [broken, red];
    const runner = chooseRunner({ composer, source: (file) => sources[file] ?? "", reportFile: "/p/report.xml" }, files);
    expect(runner.name).toBe("phpunit");
    expect(runner.classes[broken]).toContain("Tests\\Unit\\BrokenTest");
    const round = classifyRound({ runner: runner.name, classes: runner.classes, autoload: runner.autoload, files, root, report, exitCode: 2, output: "The data provider specified for Tests\\Unit\\BrokenTest::testX is invalid" });
    expect(round.verdict).toBe("unverified");
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: broken })]));
  });
  it.each(["suite", "testing"])("does not call an interrupted Swift %s unrun", (kind) => {
    const a = "Tests/CalcTests/RedTests.swift", b = "Tests/CalcTests/ZBrokenTests.swift";
    const red = "Test Case '-[CalcTests.RedTests testRed]' started.\n/p/RedTests.swift:5: error: -[CalcTests.RedTests testRed] : XCTAssertEqual failed: 1 != 2\nTest Case '-[CalcTests.RedTests testRed]' failed (0.001 seconds).\n";
    const start = kind === "suite" ? "Test Suite 'Selected tests' started at 2026-01-01.\nTest Suite 'ZBrokenTests' started at 2026-01-01.\n" : "Test run started.\n";
    const end = kind === "suite" ? "Test Suite 'ZBrokenTests' passed (0.001 seconds).\nTest Suite 'Selected tests' failed (0.001 seconds).\n" : "Test run with 0 tests passed after 0.001 seconds.\n";
    const run = { runner: "swift", exitCode: 1, files: [a, b], types: { [a]: "CalcTests.RedTests", [b]: "CalcTests.ZBrokenTests" }, root };
    const broken = { ...run, report: { output: red + start } };
    expect(classify(broken).verdict).toBe("unverified");
    expect(classifyRound(broken).verdict).toBe("unverified");
    expect(classifyRound(broken).unrun ?? []).toEqual([]);
    const control = classifyRound({ ...run, report: { output: red + start + end } });
    expect(control.verdict).toBe("red");
    expect(control.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });
  it.each(["dart", "flutter"])("detects an unfinished %s tearDownAll", (runner) => {
    const a = "test/a_test.dart", b = "test/b_test.dart";
    const events = [{ type: "suite", suite: { id: 1, path: a } }, { type: "testStart", test: { id: 1, suiteID: 1, name: "red" } }, { type: "error", testID: 1, error: "Expected: <2>", isFailure: true }, { type: "testDone", testID: 1, result: "failure", skipped: false, hidden: false }, { type: "testStart", test: { id: 2, suiteID: 1, name: "(tearDownAll)" } }];
    const report = (xs) => xs.map((e) => JSON.stringify(e)).join("\n");
    const run = { runner, exitCode: 1, files: [a, b], root, report: report(events) };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const control = classifyRound({ ...run, report: report([...events, { type: "testDone", testID: 2, result: "success", skipped: false, hidden: true }]) });
    expect(control.verdict).toBe("red");
    expect(control.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });
  it.each(["The data provider specified for App\\Tests\\BTest::testB is invalid", "The data provider App\\Tests\\BTest::cases specified for App\\Tests\\BTest::testB is invalid"])("detects PHPUnit invalid provider: %s", (output) => {
    const a = "tests/ATest.php", b = "tests/BTest.php";
    const report = `<testsuite><testcase name="testA" file="${root}/${a}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">x</failure></testcase></testsuite>`;
    const run = { runner: "phpunit", exitCode: 1, files: [a, b], root, report, output };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const control = classifyRound({ ...run, output: "" });
    expect(control.verdict).toBe("red");
    expect(control.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });
  it("refuses an invalid PHPUnit data provider even when another test in the same class fails or passes", () => {
    const file = "tests/ATest.php";
    const output = "The data provider specified for App\\Tests\\ATest::testWithData is invalid";
    const report = (result) => `<testsuite name="ATest" file="${root}/${file}"><testcase name="testOther" file="${root}/${file}">${result}</testcase></testsuite>`;
    const run = { runner: "phpunit", files: [file], root, output };
    const failed = { ...run, exitCode: 1, report: report('<failure type="PHPUnit\\Framework\\ExpectationFailedException">failed</failure>') };
    const passed = { ...run, exitCode: 0, report: report("") };
    expect(classify(failed).verdict).toBe("unverified");
    expect(classifyRound(failed).verdict).toBe("unverified");
    expect(classify(passed).verdict).not.toBe("green");
    expect(classifyRound(passed).verdict).not.toBe("green");
  });
  it.each(["suite", "class", "classname"])("distinguishes same-named PHPUnit classes by report %s", (kind) => {
    const unit = "tests/Unit/UserTest.php", integration = "tests/Integration/UserTest.php";
    const unitClass = "Tests\\Unit\\UserTest", integrationClass = "Tests\\Integration\\UserTest";
    const suite = (file, cls, result) => kind === "suite"
      ? `<testsuite name="${cls}" file="${root}/${file}"><testcase name="testUser" file="${root}/${file}">${result}</testcase></testsuite>`
      : `<testsuite><testcase name="testUser" ${kind}="${cls}" file="${root}/${file}">${result}</testcase></testsuite>`;
    const report = `<testsuites>${suite(unit, unitClass, "")}${suite(integration, integrationClass, '<failure type="PHPUnit\\Framework\\ExpectationFailedException">failed</failure>')}</testsuites>`;
    const output = `The data provider specified for ${unitClass}::testWithData is invalid`;
    const run = { runner: "phpunit", exitCode: 1, report, output, root };
    expect(classify({ ...run, files: [integration] }).verdict).toBe("red");
    expect(classifyRound({ ...run, files: [integration] }).verdict).toBe("red");
    expect(classify({ ...run, files: [unit] }).verdict).toBe("unverified");
    expect(classifyRound({ ...run, files: [unit] }).verdict).toBe("unverified");
    const both = { ...run, files: [unit, integration] };
    expect(classify(both).verdict).toBe("unverified");
    expect(classifyRound(both).verdict).toBe("unverified");
    expect(classifyRound(both).unrun ?? []).toEqual([]);
  });
  it("does not assign another namespace's invalid provider to an uncollected PHPUnit file", () => {
    const b = "tests/B/ExampleTest.php", red = "tests/RedTest.php";
    const report = `<testsuite><testcase name="testRed" file="${root}/${red}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">failed</failure></testcase></testsuite>`;
    const run = { runner: "phpunit", exitCode: 1, files: [b, red], root, report, output: "The data provider specified for A\\ExampleTest::testExample is invalid" };
    const result = classifyRound(run);
    expect(result.verdict).toBe("red");
    expect(result.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });
  it("keeps a completed XCTest failure red when its message contains Test run started", () => {
    const file = "Tests/CalcTests/RedTests.swift";
    const output = "Test Suite 'RedTests' started at 2026-01-01.\nTest Case '-[CalcTests.RedTests testRed]' started.\n/p/RedTests.swift:5: error: -[CalcTests.RedTests testRed] : XCTAssertEqual failed: Test run started\nTest Case '-[CalcTests.RedTests testRed]' failed (0.001 seconds).\nTest Suite 'RedTests' failed (0.001 seconds).\n";
    const run = { runner: "swift", exitCode: 1, files: [file], types: { [file]: "CalcTests.RedTests" }, root, report: { output } };
    expect(classifyRound(run).verdict).toBe("red");
  });
  it("detects an unfinished RSpec example and a broken formatter", () => {
    const a = "spec/a_spec.rb", b = "spec/b_spec.rb";
    const red = { status: "failed", file_path: `./${a}`, exception: { class: "RSpec::Expectations::ExpectationNotMetError", message: "fail" } };
    const unfinished = { status: "", file_path: `./${a}` };
    const run = { runner: "rspec", exitCode: 1, files: [a, b], root, report: { examples: [red, unfinished], summary: { errors_outside_of_examples_count: 0 } } };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const empty = { ...run, report: {} };
    expect(classify(empty).verdict).toBe("unverified");
    expect(classifyRound(empty).verdict).toBe("unverified");
    expect(classifyRound(empty).noneRan).not.toBe(true);
    const control = classifyRound({ ...run, report: { ...run.report, examples: [red, { ...unfinished, status: "passed" }] } });
    expect(control.verdict).toBe("red");
    expect(control.unrun).toEqual([expect.objectContaining({ file: b, reason: expect.any(String) })]);
  });
});

describe("interrupted lifecycle in the selected file", () => {
  const root = "/p";
  it.each(["dart", "flutter"])("refuses an unfinished %s tearDownAll after a failure", (runner) => {
    const file = "test/a_test.dart";
    const events = [{ type: "suite", suite: { id: 1, path: file } }, { type: "testStart", test: { id: 1, suiteID: 1, name: "red" } }, { type: "error", testID: 1, error: "Expected: <2>", isFailure: true }, { type: "testDone", testID: 1, result: "failure", skipped: false, hidden: false }, { type: "testStart", test: { id: 2, suiteID: 1, name: "(tearDownAll)" } }];
    const report = (items) => items.map((item) => JSON.stringify(item)).join("\n");
    const run = { runner, exitCode: 1, files: [file], root, report: report(events) };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const control = { ...run, report: report([...events, { type: "testDone", testID: 2, result: "success", skipped: false, hidden: true }]) };
    expect(classify(control).verdict).toBe("red");
    expect(classifyRound(control).verdict).toBe("red");
  });

  it.each(["fatal teardown", "unfinished suite"])("refuses Swift %s after a failure", (kind) => {
    const file = "Tests/CalcTests/RedTests.swift";
    const red = "Test Case '-[CalcTests.RedTests testRed]' started.\n/p/RedTests.swift:5: error: -[CalcTests.RedTests testRed] : XCTAssertEqual failed: 1 != 2\nTest Case '-[CalcTests.RedTests testRed]' failed (0.001 seconds).\n";
    const start = "Test Suite 'RedTests' started at 2026-01-01.\n";
    const end = "Test Suite 'RedTests' failed (0.001 seconds).\n";
    const run = { runner: "swift", exitCode: 1, files: [file], types: { [file]: "CalcTests.RedTests" }, root, report: { output: start + red + (kind === "fatal teardown" ? "Fatal error: broken teardown\n" : "") } };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const control = { ...run, report: { output: start + red + end } };
    expect(classify(control).verdict).toBe("red");
    expect(classifyRound(control).verdict).toBe("red");
  });

  it.each(["unfinished example", "missing summary"])("refuses RSpec with %s after a failure", (kind) => {
    const file = "spec/a_spec.rb";
    const red = { status: "failed", file_path: `./${file}`, exception: { class: "RSpec::Expectations::ExpectationNotMetError", message: "fail" } };
    const completed = { status: "passed", file_path: `./${file}` };
    const summary = { errors_outside_of_examples_count: 0 };
    const report = kind === "unfinished example" ? { examples: [red, { ...completed, status: "" }], summary } : { examples: [red, completed] };
    const run = { runner: "rspec", exitCode: 1, files: [file], root, report };
    expect(classify(run).verdict).toBe("unverified");
    expect(classifyRound(run).verdict).toBe("unverified");
    expect(classifyRound(run).unrun ?? []).toEqual([]);
    const control = { ...run, report: { examples: [red, completed], summary } };
    expect(classify(control).verdict).toBe("red");
    expect(classifyRound(control).verdict).toBe("red");
  });
});
