// HU-6250: kj test names unrun test files with the reason instead of refusing or losing a verified red, for every runner.
import { execFileSync, spawnSync } from "node:child_process";
vi.mock("node:child_process", async (original) => { const actual = await original(); return { ...actual, spawnSync: vi.fn(actual.spawnSync) }; });
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
import { runRecordedTests, testAuthorCommand } from "../../src/commands/test-author.js";

let repo, logger, oldExit;
const CARD = "HU-6250", CONTRACT = `.karajan/harness/test-contract/${CARD}.json`;
const RED_JS = "tests/a.test.js", SCENARIO_X = "tests/scenarios/x.scenario.js", SCENARIO_Y = "tests/scenarios/y.scenario.js";
const BODY_RED = "import { expect, it } from 'vitest'; it('MARKER_RED', () => expect(1).toBe(2));\n";
const BODY_SCENARIO = "import { expect, it } from 'vitest'; it('MARKER_SCENARIO', () => expect(1).toBe(2));\n";
const BODY_SYNTAX = "import { expect, it } from 'vitest'; const broken = (((;\n";
const REASON_RE = /not in the report|no test|not collected|did not collect|absent|ignored|build constraint|no class|no \.csproj|not in .*test project|outside|no Test/i;
const JAVA_RED = ["src/test/java/com/ex/ATest.java", "package com.ex;\nclass ATest { @Test void red() {} }\n"];
const JAVA_UNRUN = ["src/test/java/com/ex/BTest.java", "package com.ex;\nclass BTest { @Test void unrun() {} }\n"];
const JUNIT_FAIL = '<testsuite><testcase name="red" classname="com.ex.ATest"><failure type="org.opentest4j.AssertionFailedError"><![CDATA[x]]></failure></testcase></testsuite>';

const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path) => readFileSync(join(repo, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const outputOf = (result) => [result?.error, ...logger.info.mock.calls.flat(), ...logger.warn.mock.calls.flat(), ...logger.error.mock.calls.flat()]
  .filter((line) => line && !String(line).includes("refused-tests")).join("\n");
const vitestEntry = (cwd, file, assertionResults, over = {}) => ({ name: join(cwd, file), status: assertionResults.some((a) => a.status === "failed") || over.message ? "failed" : "passed", assertionResults, ...over });
const vitestRed = (cwd, file = RED_JS) => vitestEntry(cwd, file, [{ status: "failed", failureMessages: ["AssertionError: expected 1 to be 2"] }]);
const writeVitestReport = (args, entries) => writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: entries }));
const dartJsonl = (path, args) => writeFileSync(args[2].slice(5), `${[JSON.stringify({ type: "suite", suite: { id: 1, path } }), JSON.stringify({ type: "testStart", test: { id: 1, suiteID: 1, name: "red" } }), JSON.stringify({ type: "error", testID: 1, error: "Expected: <2>", isFailure: true }), JSON.stringify({ type: "testDone", testID: 1, result: "failure", skipped: false, hidden: false })].join("\n")}\n`);
const goFail = () => ({ exitCode: 1, output: `${JSON.stringify({ Action: "output", Package: "example.com/go1/calc", Test: "TestRed", Output: "red_test.go:3: fail\n" })}\n${JSON.stringify({ Action: "fail", Package: "example.com/go1/calc", Test: "TestRed", Elapsed: 0 })}\n${JSON.stringify({ Action: "fail", Package: "example.com/go1/calc", Elapsed: 0 })}\n` });
const setupFiles = (files) => {
  for (const [p, t] of Object.entries(files)) if (t === null) rmSync(join(repo, p), { force: true }); else put(p, t);
  git("add", "-A"); git("commit", "-qm", "setup");
};
const resetRound = () => { rmSync(join(repo, CONTRACT), { force: true }); git("clean", "-qfd"); logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }; };
const resetRetry = (before, removePath) => {
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  process.exitCode = undefined;
  if (before) put(CONTRACT, before);
  if (removePath) rmSync(join(repo, removePath), { force: true });
};
const setupRetry = () => {
  put(RED_JS, BODY_RED); git("add", RED_JS); git("commit", "-qm", "initial test");
  const before = JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: RED_JS, sha256: sha(BODY_RED) }] });
  put(CONTRACT, before);
  put("src/app.js", "// MARKER_CODER_DIRTY\n");
  put(".karajan/findings.md", "MARKER_FINDING\n");
  return { before, findings: { retry: true, taskFile: join(repo, ".karajan/findings.md") } };
};
const runnerArgs = (writes, runTestFiles) => ({
  resolveCardContext: async () => ({ huId: CARD, title: "MARKER_UNRUN", acceptanceTests: [{ content: "Then red" }] }),
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
  createAgent: () => ({ runTask: async () => { Object.entries(writes).forEach(([p, t]) => put(p, t)); return { ok: true, provider: "agy" }; } }),
  runTestFiles: vi.fn(runTestFiles),
});
const runCard = (writes, runTestFiles, flags = {}) => testAuthorCommand({
  config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } },
  logger, flags: { card: CARD, ...flags }, deps: runnerArgs(writes, runTestFiles),
});

beforeEach(() => {
  oldExit = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-unrun-"));
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  git("init", "-q"); put(".gitignore", ".karajan/\ntarget/\nbuild/\n"); put("src/app.js", "// MARKER_BASE\n");
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
  git("add", "-A"); git("commit", "-qm", "init");
});
afterEach(() => { process.exitCode = oldExit; rmSync(repo, { recursive: true, force: true }); });

const RUNNERS = [
  { name: "vitest", setup: {}, red: [RED_JS, BODY_RED], unrun: [SCENARIO_X, BODY_SCENARIO], report: ({ args, cwd }) => { writeVitestReport(args, [vitestRed(cwd)]); return { exitCode: 1, output: "" }; } },
  { name: "jest", setup: { "package.json": JSON.stringify({ devDependencies: { jest: "^30" } }) }, red: [RED_JS, BODY_RED], unrun: [SCENARIO_X, BODY_SCENARIO], report: ({ args, cwd }) => { writeVitestReport(args, [vitestEntry(cwd, RED_JS, [{ status: "failed", failureMessages: ["fail"], failureDetails: [{ matcherResult: { pass: false } }] }], { message: "fail" })]); return { exitCode: 1, output: "" }; } },
  { name: "mocha", setup: { "package.json": JSON.stringify({ devDependencies: { mocha: "^11" } }) }, red: ["tests/a.spec.js", BODY_RED], unrun: [SCENARIO_X, BODY_SCENARIO], report: ({ args, cwd }) => { const t = { title: "red", fullTitle: "red", file: join(cwd, "tests/a.spec.js"), err: { stack: "AssertionError [ERR_ASSERTION]: 1 == 2" } }; writeFileSync(args.find((a) => a.startsWith("output=")).slice(7), JSON.stringify({ tests: [t], passes: [], failures: [t], pending: [] })); return { exitCode: 1, output: "" }; } },
  { name: "node-test", setup: { "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }) }, red: [RED_JS, "import test from 'node:test'; test('MARKER_RED', () => {});\n"], unrun: [SCENARIO_X, "import { it } from 'node:test'; it('MARKER_SCENARIO', () => {});\n"], report: ({ args, cwd }) => { writeFileSync(args.find((a) => a.startsWith("--test-reporter-destination=")).slice(28), `${JSON.stringify({ result: "fail", file: join(cwd, RED_JS), name: "red", nesting: 0, suite: false, skip: false, failureType: "testCodeFailure", assertion: true })}\n`); return { exitCode: 1, output: "" }; } },
  { name: "pytest", setup: { "package.json": null, "pyproject.toml": '[project]\ndependencies = ["pytest"]\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n' }, red: ["tests/test_a.py", "def test_red():\n    assert 1 == 2\n"], unrun: ["extra/test_b.py", "def test_unrun():\n    assert 1 == 2\n"], report: ({ args }) => { writeFileSync(args.find((a) => a.startsWith("--junitxml=")).slice(11), '<testsuite><testcase classname="tests.test_a" name="test_red" file="tests/test_a.py"><failure message="x">tests/test_a.py:2: AssertionError</failure></testcase></testsuite>'); return { exitCode: 1, output: "" }; } },
  { name: "phpunit", setup: { "package.json": null, "composer.json": JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" } }) }, red: ["tests/ATest.php", "<?php\nclass ATest { public function testA() {} }\n"], unrun: ["tests/BTest.php", "<?php\nclass BTest { public function testB() {} }\n"], report: ({ args, cwd }) => { writeFileSync(args[2], `<testsuite><testcase name="testA" file="${join(cwd, "tests/ATest.php")}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">x</failure></testcase></testsuite>`); return { exitCode: 1, output: "" }; } },
  { name: "maven", setup: { "package.json": null, "pom.xml": "<project/>\n" }, red: JAVA_RED, unrun: JAVA_UNRUN, report: ({ cwd }) => { mkdirSync(join(cwd, "target/surefire-reports"), { recursive: true }); writeFileSync(join(cwd, "target/surefire-reports/TEST-com.ex.ATest.xml"), JUNIT_FAIL); return { exitCode: 1, output: "" }; } },
  { name: "gradle", setup: { "package.json": null, "build.gradle.kts": "plugins { java }\n" }, red: JAVA_RED, unrun: JAVA_UNRUN, report: ({ cwd }) => { mkdirSync(join(cwd, "build/test-results/test"), { recursive: true }); writeFileSync(join(cwd, "build/test-results/test/TEST-com.ex.ATest.xml"), JUNIT_FAIL); return { exitCode: 1, output: "" }; } },
  { name: "dart", setup: { "package.json": null, "pubspec.yaml": "name: calc\ndev_dependencies:\n  test: ^1.26.0\n" }, red: ["test/a_test.dart", "void main() {}\n"], unrun: ["test/b_test.dart", "void main() {}\n"], report: ({ args }) => { dartJsonl("test/a_test.dart", args); return { exitCode: 1, output: "" }; } },
  { name: "flutter", setup: { "package.json": null, "pubspec.yaml": "name: calc\ndependencies:\n  flutter:\n    sdk: flutter\n" }, red: ["test/a_test.dart", "void main() {}\n"], unrun: ["test/b_test.dart", "void main() {}\n"], report: ({ args, cwd }) => { dartJsonl(join(cwd, "test/a_test.dart"), args); return { exitCode: 1, output: "" }; } },
  { name: "swift", setup: { "package.json": null, "Package.swift": "// swift-tools-version:6.0\n" }, red: ["Tests/CalcTests/RedTests.swift", "import XCTest\n"], unrun: ["Tests/CalcTests/UnrunTests.swift", "import XCTest\n"], report: () => ({ exitCode: 1, output: "Test Case '-[CalcTests.RedTests testRed]' started.\n/p/RedTests.swift:5: error: -[CalcTests.RedTests testRed] : XCTAssertEqual failed: (\"1\") is not equal to (\"2\")\nTest Case '-[CalcTests.RedTests testRed]' failed (0.001 seconds).\n" }) },
  { name: "go", setup: { "package.json": null, "go.mod": "module example.com/go1\n" }, red: ["calc/red_test.go", "package calc\nfunc TestRed(t *testing.T) {}\n"], unrun: ["calc/unrun_test.go", "package calc\nfunc helper() {}\n"], report: goFail },
  { name: "dotnet", setup: { "package.json": null, "Calc.Tests/Calc.Tests.csproj": "<Project />\n" }, red: ["Calc.Tests/RedTests.cs", "namespace Calc.Tests;\npublic class RedTests { }\n"], unrun: ["Calc.Tests/UnrunTests.cs", "namespace Calc.Tests;\npublic class UnrunTests { }\n"], report: ({ args }) => { writeFileSync(join(args[8], "report_net8.0_20261209030412.trx"), '<TestRun><TestDefinitions><UnitTest id="1"><TestMethod className="Calc.Tests.RedTests" name="t"/></UnitTest></TestDefinitions><Results><UnitTestResult testId="1" outcome="Failed"><Output><ErrorInfo><Message>Assert.Equal() Failure: Values differ</Message></ErrorInfo></Output></UnitTestResult></Results></TestRun>'); return { exitCode: 1, output: "" }; } },
  { name: "rspec", setup: { "package.json": null, ".rspec": "--require spec_helper\n", Gemfile: 'gem "rspec"\n' }, red: ["spec/a_spec.rb", "RSpec.describe 'a' do end\n"], unrun: ["spec/b_spec.rb", "RSpec.describe 'b' do end\n"], report: ({ args }) => { writeFileSync(args[5], JSON.stringify({ examples: [{ status: "failed", file_path: "./spec/a_spec.rb", exception: { class: "RSpec::Expectations::ExpectationNotMetError", message: "fail" } }], summary: { errors_outside_of_examples_count: 0 } })); return { exitCode: 1, output: "" }; } },
];

it.each(RUNNERS)("records red and names the unrun file with its reason for $name", async ({ setup, red, unrun, report }) => {
  if (Object.keys(setup).length) setupFiles(setup);
  const result = await runCard({ [red[0]]: red[1], [unrun[0]]: unrun[1] }, report);
  const out = outputOf(result);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(process.exitCode).toBeUndefined();
  expect(JSON.parse(read(CONTRACT)).red).toBe("verified");
  expect(out).toContain(unrun[0].split("/").at(-1));
  expect(out).toMatch(/not run|did not run/i);
  expect(out).toMatch(REASON_RE);
});

it("keeps a vitest round with a red test and an uncollected tests/scenarios/x.scenario.js red and names x.scenario.js with the reason", async () => {
  const result = await runCard({ [RED_JS]: BODY_RED, [SCENARIO_X]: BODY_SCENARIO }, ({ args, cwd }) => {
    writeVitestReport(args, [vitestRed(cwd)]);
    return { exitCode: 1, output: "" };
  });
  const out = outputOf(result);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(JSON.parse(read(CONTRACT)).files.map((f) => f.path).toSorted()).toEqual([RED_JS, SCENARIO_X]);
  expect(out).toContain("x.scenario.js");
  expect(out).toMatch(/not run|did not run/i);
  expect(out).toMatch(REASON_RE);
});

it("does not verify red when all vitest files are unrun and says no test ran and why for each file", async () => {
  const result = await runCard({ [SCENARIO_X]: BODY_SCENARIO, [SCENARIO_Y]: BODY_SCENARIO }, ({ args }) => {
    writeVitestReport(args, []);
    return { exitCode: 1, output: "" };
  });
  const out = outputOf(result);
  expect(result.red).not.toBe("verified");
  if (existsSync(join(repo, CONTRACT))) expect(JSON.parse(read(CONTRACT)).red).not.toBe("verified");
  expect(out).toMatch(/no test ran|did not run|not run/i);
  expect(out).toContain("x.scenario.js");
  expect(out).toContain("y.scenario.js");
  expect(out).toMatch(REASON_RE);
});

it("does not verify red when pytest collects no tests (exit 5) and says no test ran and why for each file", async () => {
  setupFiles({ "package.json": null, "pyproject.toml": '[project]\ndependencies = ["pytest"]\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n' });
  const result = await runCard({ "extra/test_a.py": "def test_a():\n    assert 1 == 2\n", "extra/test_b.py": "def test_b():\n    assert 1 == 2\n" }, ({ args }) => {
    writeFileSync(args.find((a) => a.startsWith("--junitxml=")).slice(11), '<testsuite tests="0"/>');
    return { exitCode: 5, output: "" };
  });
  const out = outputOf(result);
  expect(result.red).not.toBe("verified");
  if (existsSync(join(repo, CONTRACT))) expect(JSON.parse(read(CONTRACT)).red).not.toBe("verified");
  expect(out).toMatch(/no test ran|no tests collected|did not run|not run/i);
  expect(out).toContain("extra/test_a.py");
  expect(out).toContain("extra/test_b.py");
  expect(out).toMatch(REASON_RE);
});

it.each([
  ["a syntax error", "tests/broken.test.js", BODY_SYNTAX, "SyntaxError: Unexpected token"],
  ["an unresolvable non-card import", "tests/missing-pkg.test.js", "import x from 'nonexistent-pkg-hu6250';\n", "Cannot find module 'nonexistent-pkg-hu6250' imported from tests/missing-pkg.test.js"],
])("still refuses when a collected vitest file breaks with %s", async (_label, brokenFile, body, message) => {
  const result = await runCard({ [RED_JS]: BODY_RED, [brokenFile]: body }, ({ args, cwd }) => {
    writeVitestReport(args, [vitestRed(cwd), vitestEntry(cwd, brokenFile, [], { status: "failed", message })]);
    return { exitCode: 1, output: "" };
  });
  expect(result.ok).toBe(false);
  expect(process.exitCode).toBe(1);
  expect(existsSync(join(repo, CONTRACT))).toBe(false);
  expect(existsSync(join(repo, brokenFile))).toBe(false);
});

it("still refuses when a collected pytest file fails with a syntax error", async () => {
  setupFiles({ "package.json": null, "requirements.txt": "pytest\n" });
  const result = await runCard({ "tests/test_a.py": "def test_a():\n    assert 1 == 2\n", "tests/test_broken.py": "def broken(:\n" }, ({ args }) => {
    writeFileSync(args.find((a) => a.startsWith("--junitxml=")).slice(11), '<testsuite><testcase classname="tests.test_a" name="test_a" file="tests/test_a.py"><failure message="x">tests/test_a.py:2: AssertionError</failure></testcase><testcase classname="" name="tests.test_broken" file="tests/test_broken.py"><error message="collection failure">E SyntaxError: invalid syntax</error></testcase></testsuite>');
    return { exitCode: 2, output: "" };
  });
  expect(result.ok).toBe(false);
  expect(process.exitCode).toBe(1);
  expect(existsSync(join(repo, CONTRACT))).toBe(false);
});

it("in Go, records red and names a test-looking file with no Test function or ignored by go, while a build failure before any test runs refuses verified red", async () => {
  setupFiles({ "package.json": null, "go.mod": "module example.com/go1\n" });
  const red = "calc/red_test.go", bench = "calc/bench_test.go", ignored = "calc/_ignored_test.go";
  const rBench = await runCard({ [red]: "package calc\nfunc TestRed(t *testing.T) {}\n", [bench]: "package calc\nfunc BenchmarkAdd(b *testing.B) {}\n" }, goFail);
  expect(rBench).toMatchObject({ ok: true, red: "verified" });
  expect(outputOf(rBench)).toContain(bench);
  expect(outputOf(rBench)).toMatch(/not run|did not run/i);

  resetRound();
  const rIgnored = await runCard({ [red]: "package calc\nfunc TestRed(t *testing.T) {}\n", [ignored]: "package calc\nfunc TestIgnored(t *testing.T) {}\n" }, goFail);
  expect(rIgnored).toMatchObject({ ok: true, red: "verified" });
  expect(outputOf(rIgnored)).toContain(ignored);
  expect(outputOf(rIgnored)).toMatch(/not run|did not run/i);

  resetRound();
  const rBuildFail = await runCard({ [red]: "package calc\nfunc TestRed(t *testing.T) {}\n" }, () => ({
    exitCode: 1, output: `${JSON.stringify({ Action: "output", Package: "example.com/go1/calc", Output: "FAIL\texample.com/go1/calc [build failed]\n" })}\n${JSON.stringify({ Action: "fail", Package: "example.com/go1/calc" })}\n`,
  }));
  expect(rBuildFail.red).not.toBe("verified");
});

it.each([
  ["maven", { "package.json": null, "pom.xml": "<project/>\n" }, "target/surefire-reports/TEST-com.ex.ATest.xml"],
  ["gradle", { "package.json": null, "build.gradle.kts": "plugins { java }\n" }, "build/test-results/test/TEST-com.ex.ATest.xml"],
])("in %s, records red and names a test-looking file outside src/*/java, while a build failure before any test runs refuses verified red", async (_tool, setup, reportPath) => {
  setupFiles(setup);
  const [red, body] = JAVA_RED, outside = "tests/ExtraTest.java";
  const rOk = await runCard({ [red]: body, [outside]: "class ExtraTest { @Test void extra() {} }\n" }, () => { put(reportPath, JUNIT_FAIL); return { exitCode: 1, output: "" }; });
  expect(rOk).toMatchObject({ ok: true, red: "verified" });
  expect(outputOf(rOk)).toContain(outside);
  expect(outputOf(rOk)).toMatch(/not run|did not run/i);

  resetRound();
  const rFail = await runCard({ [red]: body }, () => ({ exitCode: 1, output: "COMPILATION ERROR" }));
  expect(rFail.red).not.toBe("verified");
});

it("applies the same unrun-file rules in kj test --retry (dirty coder tree included)", async () => {
  const { before, findings } = setupRetry();

  const retryRed = await runCard({ [SCENARIO_X]: BODY_SCENARIO }, ({ args, cwd }) => {
    writeVitestReport(args, [vitestRed(cwd)]);
    return { exitCode: 1, output: "" };
  }, findings);
  expect(retryRed).toMatchObject({ ok: true, red: "verified" });
  expect(outputOf(retryRed)).toContain("x.scenario.js");
  expect(outputOf(retryRed)).toMatch(/not run|did not run/i);

  resetRetry(before, SCENARIO_X);
  const retryAllUnrun = await runCard({ [SCENARIO_Y]: BODY_SCENARIO }, ({ args }) => {
    writeVitestReport(args, []);
    return { exitCode: 1, output: "" };
  }, findings);
  expect(retryAllUnrun.red).not.toBe("verified");
  expect(outputOf(retryAllUnrun)).toContain("y.scenario.js");
  expect(outputOf(retryAllUnrun)).toMatch(/no test ran|did not run|not run/i);

  resetRetry(before, SCENARIO_Y);
  const retryBroken = await runCard({ "tests/broken.test.js": BODY_SYNTAX }, ({ args, cwd }) => {
    writeVitestReport(args, [vitestRed(cwd), vitestEntry(cwd, "tests/broken.test.js", [], { status: "failed", message: "SyntaxError: Unexpected token" })]);
    return { exitCode: 1, output: "" };
  }, findings);
  expect(retryBroken.ok).toBe(false);
  expect(process.exitCode).toBe(1);
  expect(read(CONTRACT)).toBe(before);
});

it("does not verify a Gradle retry when the new module fails to compile beside a recorded red test", async () => {
  setupFiles({ "package.json": null, "build.gradle.kts": "plugins { java }\n" });
  const a = `a/${JAVA_RED[0]}`, b = `b/${JAVA_UNRUN[0]}`;
  put(a, JAVA_RED[1]); git("add", a); git("commit", "-qm", "initial test");
  const before = JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: a, sha256: sha(JAVA_RED[1]) }] });
  put(CONTRACT, before);
  put("src/app.js", "// MARKER_CODER_DIRTY\n");
  put(".karajan/findings.md", "MARKER_FINDING\n");
  const deps = runnerArgs({ [b]: JAVA_UNRUN[1] }, () => {
    put("a/build/test-results/test/TEST-com.ex.ATest.xml", JUNIT_FAIL);
    return { exitCode: 1, output: "Execution failed for task ':b:compileTestJava'" };
  });
  const result = await testAuthorCommand({
    config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } },
    logger, flags: { card: CARD, retry: true, taskFile: join(repo, ".karajan/findings.md") }, deps,
  });
  expect(result.red).not.toBe("verified");
  expect(read(CONTRACT) === before || JSON.parse(read(CONTRACT)).red !== "verified").toBe(true);
  expect(deps.runTestFiles).toHaveBeenCalledTimes(1);
});

it("does not verify a Gradle retry when the new module's test JVM fails beside a recorded red test", async () => {
  setupFiles({ "package.json": null, "build.gradle.kts": "plugins { java }\n" });
  const a = `a/${JAVA_RED[0]}`, b = `b/${JAVA_UNRUN[0]}`;
  put(a, JAVA_RED[1]); git("add", a); git("commit", "-qm", "initial test");
  const before = JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: a, sha256: sha(JAVA_RED[1]) }] });
  put(CONTRACT, before);
  put("src/app.js", "// MARKER_CODER_DIRTY\n");
  put(".karajan/findings.md", "MARKER_FINDING\n");
  const deps = runnerArgs({ [b]: JAVA_UNRUN[1] }, () => {
    put("a/build/test-results/test/TEST-com.ex.ATest.xml", JUNIT_FAIL);
    return { exitCode: 1, output: "Execution failed for task ':b:test'.\n> Process 'Gradle Test Executor 1' finished with non-zero exit value 1" };
  });
  const result = await testAuthorCommand({
    config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } },
    logger, flags: { card: CARD, retry: true, taskFile: join(repo, ".karajan/findings.md") }, deps,
  });
  expect(result.red).not.toBe("verified");
  expect(read(CONTRACT) === before || JSON.parse(read(CONTRACT)).red !== "verified").toBe(true);
  expect(deps.runTestFiles).toHaveBeenCalledTimes(1);
});

it("in kj test --retry, keeps the first run's result when the contract's other tests pass unchanged", async () => {
  const { before, findings } = setupRetry();
  const passedOther = await runCard({ [SCENARIO_X]: BODY_SCENARIO }, ({ args, cwd }) => {
    if (args.includes(SCENARIO_X)) { writeVitestReport(args, []); return { exitCode: 1, output: "" }; }
    writeVitestReport(args, [vitestEntry(cwd, RED_JS, [{ status: "passed" }])]);
    return { exitCode: 0, output: "" };
  }, findings);
  expect(passedOther).toMatchObject({ ok: false, error: expect.stringContaining("x.scenario.js") });
  expect(passedOther.error).not.toMatch(/already pass|changed files/i);
  expect(process.exitCode).toBe(1);
  expect(read(CONTRACT)).toBe(before);
});

it.each([
  ["the second run (passing)", ({ args, cwd }) => {
    if (args.includes(SCENARIO_X)) { writeVitestReport(args, []); return { exitCode: 1, output: "" }; }
    writeFileSync(join(cwd, "src/app.js"), "// MARKER_MUTATED_BY_TEST\n");
    writeVitestReport(args, [vitestEntry(cwd, RED_JS, [{ status: "passed" }])]);
    return { exitCode: 0, output: "" };
  }],
  ["the first run", ({ args, cwd }) => {
    if (args.includes(SCENARIO_X)) { writeFileSync(join(cwd, "src/app.js"), "// MARKER_MUTATED_IN_FIRST\n"); writeVitestReport(args, []); return { exitCode: 1, output: "" }; }
    writeVitestReport(args, [vitestRed(cwd)]);
    return { exitCode: 1, output: "" };
  }],
  ["the second run (refused by the runner)", ({ args, cwd }) => {
    if (args.includes(SCENARIO_X)) { writeVitestReport(args, []); return { exitCode: 1, output: "" }; }
    writeFileSync(join(cwd, "src/app.js"), "// MARKER_MUTATED_IN_SECOND_REFUSED\n");
    writeVitestReport(args, [vitestEntry(cwd, RED_JS, [], { status: "failed", message: "SyntaxError: Unexpected token" })]);
    return { exitCode: 1, output: "" };
  }],
])("in kj test --retry, refuses when %s changes a file and records nothing", async (_label, runner) => {
  const { before, findings } = setupRetry();
  const result = await runCard({ [SCENARIO_X]: BODY_SCENARIO }, runner, findings);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("the tests changed files while running") });
  expect(process.exitCode).toBe(1);
  expect(read(CONTRACT)).toBe(before);
  expect(read("src/app.js")).toBe("// MARKER_CODER_DIRTY\n");
});

it("applies the same unrun-file rules when recorded tests are run again", async () => {
  put(RED_JS, BODY_RED); put(SCENARIO_X, BODY_SCENARIO); put(SCENARIO_Y, BODY_SCENARIO);
  const actual = await vi.importActual("node:child_process");
  let mode = "red_and_unrun";
  vi.mocked(spawnSync).mockImplementation((command, args, options) => {
    if (command !== "npx") return actual.spawnSync(command, args, options);
    if (mode === "red_and_unrun") writeVitestReport(args, [vitestRed(options.cwd)]);
    else if (mode === "pass_and_unrun") writeVitestReport(args, [vitestEntry(options.cwd, RED_JS, [{ status: "passed" }])]);
    else if (mode === "all_unrun") writeVitestReport(args, []);
    else writeVitestReport(args, [vitestRed(options.cwd), vitestEntry(options.cwd, "tests/broken.test.js", [], { status: "failed", message: "SyntaxError: Unexpected token" })]);
    return { status: mode === "pass_and_unrun" ? 0 : 1, stdout: "", stderr: "" };
  });
  try {
    const rRed = await runRecordedTests({ projectDir: repo, paths: [RED_JS, SCENARIO_X], logger });
    expect(rRed).toEqual({ status: "verified" });
    expect(outputOf(rRed)).toContain("x.scenario.js");
    expect(outputOf(rRed)).toMatch(/not run|did not run/i);

    mode = "pass_and_unrun"; resetRetry();
    const rPass = await runRecordedTests({ projectDir: repo, paths: [RED_JS, SCENARIO_X], logger });
    expect(rPass.status).toBe("unverified");
    expect(outputOf(rPass)).toContain("x.scenario.js");

    mode = "all_unrun"; resetRetry();
    const rNone = await runRecordedTests({ projectDir: repo, paths: [SCENARIO_X, SCENARIO_Y], logger });
    expect(["verified", "green"]).not.toContain(rNone.status);
    expect(outputOf(rNone)).toContain("x.scenario.js");
    expect(outputOf(rNone)).toContain("y.scenario.js");

    mode = "broken"; put("tests/broken.test.js", BODY_SYNTAX); resetRetry();
    const rBroken = await runRecordedTests({ projectDir: repo, paths: [RED_JS, "tests/broken.test.js"], logger });
    expect(rBroken.error).toEqual(expect.stringMatching(/do not run|SyntaxError/i));
  } finally {
    vi.mocked(spawnSync).mockImplementation(actual.spawnSync);
  }
});

const workspaceSetup = () => setupFiles({ "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }), "packages/a/package.json": JSON.stringify({ devDependencies: { vitest: "^4" } }), "packages/b/package.json": JSON.stringify({ devDependencies: { vitest: "^4" } }) });
const WORKSPACE_UNRUN = "packages/a/tests/x.scenario.js", WORKSPACE_TEST = "packages/b/tests/b.test.js";
const workspaceRunner = (mode, calls) => ({ args, cwd }) => {
  calls.push(cwd);
  const isA = cwd === join(repo, "packages/a");
  const entries = isA || mode === "none" ? [] : mode === "broken"
    ? [vitestEntry(cwd, "tests/b.test.js", [], { status: "failed", message: "SyntaxError: Unexpected token" })]
    : [vitestRed(cwd, "tests/b.test.js")];
  writeVitestReport(args, entries);
  return { exitCode: 1, output: "" };
};

it("refuses a workspace round when an empty vitest package has an unhandled setup error beside a red package", async () => {
  workspaceSetup();
  const calls = [];
  const result = await runCard({ [WORKSPACE_UNRUN]: BODY_SCENARIO, [WORKSPACE_TEST]: BODY_RED }, ({ args, cwd }) => {
    calls.push(cwd);
    const isA = cwd === join(repo, "packages/a");
    writeVitestReport(args, isA ? [] : [vitestRed(cwd, "tests/b.test.js")]);
    return { exitCode: 1, output: isA ? "──── Unhandled Error ────\nError: global setup failed" : "" };
  });
  expect(calls).toContain(join(repo, "packages/a"));
  expect(result.ok).toBe(false);
  expect(result.red).not.toBe("verified");
  if (existsSync(join(repo, CONTRACT))) expect(JSON.parse(read(CONTRACT)).red).not.toBe("verified");
});

it.each(["broken", "red", "none"])("runs both workspace vitest packages when the first is uncollected (%s)", async (mode) => {
  workspaceSetup();
  const calls = [];
  const result = await runCard({ [WORKSPACE_UNRUN]: BODY_SCENARIO, [WORKSPACE_TEST]: mode === "broken" ? BODY_SYNTAX : BODY_RED }, workspaceRunner(mode, calls));
  expect(calls).toContain(join(repo, "packages/a"));
  expect(calls).toContain(join(repo, "packages/b"));
  if (mode === "broken") {
    expect(result.ok).toBe(false);
    expect(existsSync(join(repo, CONTRACT))).toBe(false);
  } else if (mode === "red") {
    expect(result).toMatchObject({ ok: true, red: "verified" });
    expect(outputOf(result)).toContain("x.scenario.js");
    expect(outputOf(result)).toMatch(/not run|did not run/i);
    expect(outputOf(result)).toMatch(REASON_RE);
  } else {
    expect(result.red).not.toBe("verified");
    expect(outputOf(result)).toMatch(/no test ran|no tests ran/i);
    expect(outputOf(result)).toContain("x.scenario.js");
    expect(outputOf(result)).toContain("b.test.js");
    expect(outputOf(result)).toMatch(REASON_RE);
  }
});

it("refuses a workspace retry when the second package has a syntax error and preserves the recorded contract", async () => {
  workspaceSetup();
  put(WORKSPACE_UNRUN, BODY_SCENARIO); git("add", WORKSPACE_UNRUN); git("commit", "-qm", "initial test");
  const before = JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: WORKSPACE_UNRUN, sha256: sha(BODY_SCENARIO) }] });
  put(CONTRACT, before); put(".karajan/findings.md", "MARKER_FINDING\n");
  const calls = [];
  const result = await runCard({ [WORKSPACE_TEST]: BODY_SYNTAX }, workspaceRunner("broken", calls), { retry: true, taskFile: join(repo, ".karajan/findings.md") });
  expect(calls).toContain(join(repo, "packages/b"));
  expect(result.ok).toBe(false);
  expect(read(CONTRACT)).toBe(before);
});

it.each([
  ["start hook failure", "hook", "red", "unverified"],
  ["start red and today passes", "red", "pass", "verified"],
  ["start red and today does not collect the drifted test", "red", "none", "verified"],
  ["today syntax failure", "none", "syntax", "refused"],
  ["today hook failure", "none", "hook", "unverified"],
  ["today changed tests red", "none", "changed-red", "verified"],
  ["only recorded test red", "none", "red", "verified"],
])("retry committed code: %s", async (_label, start, today, expected) => {
  const a = "tests/changed.test.js", recorded = RED_JS;
  const original = BODY_RED.replace("MARKER_RED", "MARKER_ORIGINAL");
  const changed = BODY_RED.replace("MARKER_RED", "MARKER_CHANGED");
  put(a, original); put(recorded, BODY_RED); git("add", a, recorded); git("commit", "-qm", "record tests");
  git("branch", "-f", "main", "HEAD"); git("checkout", "-qb", "card-hu6250");
  put("src/app.js", "// MARKER_COMMITTED_CODE\n"); git("add", "src/app.js"); git("commit", "-qm", "card code");
  put(a, changed);
  const before = JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: a, sha256: sha(original) }, { path: recorded, sha256: sha(BODY_RED) }] });
  put(CONTRACT, before); put(".karajan/findings.md", "MARKER_FINDING\n");
  const calls = [];
  const result = await runCard({ [SCENARIO_X]: BODY_SCENARIO }, ({ args, cwd }) => {
    calls.push({ args, cwd });
    const first = cwd !== repo && !readFileSync(join(cwd, "src/app.js"), "utf8").includes("MARKER_COMMITTED_CODE");
    const mode = first ? start : today;
    let entries = [];
    if (mode === "red") entries = [vitestRed(cwd, first ? a : recorded)];
    if (mode === "hook") entries = [vitestEntry(cwd, first ? a : SCENARIO_X, [{ status: "failed", failureMessages: ["Error: beforeAll hook failed"] }])];
    if (mode === "syntax") entries = [vitestEntry(cwd, SCENARIO_X, [], { status: "failed", message: "SyntaxError: Unexpected token" }), vitestRed(cwd, recorded)];
    if (mode === "pass") entries = [vitestEntry(cwd, a, [{ status: "passed" }])];
    if (mode === "changed-red") entries = [vitestRed(cwd, a), vitestRed(cwd, SCENARIO_X), vitestEntry(cwd, recorded, [{ status: "passed" }])];
    entries = entries.filter((entry) => args.some((arg) => join(cwd, arg) === entry.name));
    writeVitestReport(args, entries);
    return { exitCode: mode === "pass" && entries.length ? 0 : 1, output: "" };
  }, { retry: true, taskFile: join(repo, ".karajan/findings.md") });
  expect(calls.some((call) => call.cwd !== repo)).toBe(true);
  expect(calls.some((call) => call.cwd === repo)).toBe(true);
  if (expected === "refused") {
    expect(result.ok).toBe(false);
    expect(read(CONTRACT)).toBe(before);
  } else {
    expect(result.red).toBe(expected);
    expect(JSON.parse(read(CONTRACT)).red).toBe(expected);
  }
  if (start === "red" && today === "pass") {
    expect(outputOf(result)).toContain("x.scenario.js");
    expect(outputOf(result)).toMatch(/not run|did not run/i);
    expect(outputOf(result)).not.toMatch(/no test ran/i);
  }
  if (start === "red" && today === "none") {
    expect(result.ok).toBe(true);
    expect(JSON.parse(read(CONTRACT)).passesNow).toBe("unjudged");
  }
});
