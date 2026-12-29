// HU-5329: kj test --card has the tester (never the coder) write the card's failing tests; kj records only what it wrote.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { MAX_CHAIN_LINKS } from "../../src/brain/role-fallback-chain.js";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { expectFailure, lines, loaded } from "../test/_dart-events.js";
import { XCTEST } from "../test/_swift-output.js";
import { GO } from "../test/_go-events.js";
import { trx } from "../test/_trx.js";

let repo, logger;
const TEST = "import { it } from 'vitest';\n";
const card = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } });
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const agentDoing = (act, provider) => ({ runTask: vi.fn(async () => { act(); return { ok: true, output: "done", exitCode: 0, provider }; }) });
const writer = (files, provider) => agentDoing(() => Object.entries(files).forEach(([p, t]) => put(p, t)), provider);
const MANIFEST = () => join(repo, ".karajan/harness/test-contract/HU-7.json");
const deps = (agent, cardValue = card) => ({ resolveCardContext: vi.fn(async () => cardValue), assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => agent), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn(), takeCard: vi.fn() });
const run = (d, cfg = config()) => testAuthorCommand({ config: cfg, logger, flags: { card: "HU-7" }, deps: d });
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const commit = () => { git("add", "-A"); git("commit", "-qm", "c"); };
const reportedTo = (args, report) => { const file = args.find((a) => a.startsWith("--outputFile=")).slice(13); writeFileSync(file, JSON.stringify(report)); return file; };
const failing = () => ({ testResults: [{ name: join(repo, "tests/s.test.js"), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: x"] }] }] });

beforeEach(() => {
  [repo, logger] = [mkdtempSync(join(tmpdir(), "kj-test-author-")), createNoopLoggerWithContext()];
  git("init", "-q"); put("src/a.js", "a\n"); put("src/b.js", "b\n"); put(".gitignore", ".karajan/\n"); commit();
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); });

describe("kj test --card", () => {
  it("has Solomon's agent write the tests and records them unverified", async () => {
    const d = deps(writer({ "tests/slugify.test.js": TEST }));
    const r = await run(d);
    // KJC-TSK-1880 (ADR 0073): the card is in progress before the tester works it.
    expect(d.takeCard.mock.calls[0][0]).toMatchObject({ card, config: { projectDir: repo } });
    expect(d.takeCard.mock.invocationCallOrder[0]).toBeLessThan(d.createAgent.mock.invocationCallOrder[0]);
    const tester = { provider: "agy", model: "gemini-3-pro", source: "solomon" };
    const files = [{ path: "tests/slugify.test.js", sha256: createHash("sha256").update(TEST).digest("hex") }];
    const head = git("rev-parse", "HEAD").toString("utf8").trim();
    expect(r).toEqual({ ok: true, card: "HU-7", tester, ranBy: "agy", files, red: "unverified", head, at: expect.any(String) });
    expect(JSON.parse(readFileSync(MANIFEST(), "utf8"))).toEqual({ card: "HU-7", tester, ranBy: "agy", files, red: "unverified", head, at: expect.any(String) });
    expect(logger.info.mock.calls.flat().join("\n")).toContain("not yet checked that they fail: run them before kj code");
  });
  it("refuses a card without criteria or a dirty tree before running any agent", async () => {
    const [d, e] = [deps(writer({}), { ...card, acceptanceTests: null }), deps(writer({}))];
    expect((await run(d)).error).toMatch(/the card has no acceptance criteria: write them first/);
    expect([d].flatMap((f) => f.createAgent.mock.calls)).toEqual([]);
    expect([d].flatMap((f) => f.takeCard.mock.calls)).toEqual([]); // KJC-TSK-1884: a refusal leaves the card as it was
    const unavailable = deps(writer({}));
    unavailable.assertAgentsAvailable.mockRejectedValueOnce(new Error("agy is out of quota"));
    await expect(run(unavailable)).rejects.toThrow(/out of quota/);
    expect(unavailable.takeCard).not.toHaveBeenCalled();
    const dirtyRun = async () => { const f = deps(writer({ "tests/x.test.js": TEST })); return [(await run(f)).error, process.exitCode, f.createAgent.mock.calls]; };
    const REFUSED = ["kj test needs a clean tree: commit or set aside your changes first", 1, []];
    put(MANIFEST().slice(repo.length + 1), "{}\n"); put("src/b.js", "wip\n"); expect(await dirtyRun()).toEqual(REFUSED); // unstaged
    git("add", "src/b.js"); expect(await dirtyRun()).toEqual(REFUSED); // staged
    commit(); put("tests/wip.test.js", TEST); expect(await dirtyRun()).toEqual(REFUSED); // untracked
    expect(readFileSync(MANIFEST(), "utf8")).toBe("{}\n"); // a refusal before the tester runs keeps the old manifest
  });
  it("runs the tester once with no fallback, fails when it fails or ran as the coder; records who actually ran", async () => {
    const d = deps({ runTask: vi.fn(async () => ({ ok: false, exitCode: 2, provider: "agy" })) });
    put(MANIFEST().slice(repo.length + 1), "{}\n"); expect((await run(d)).error).toMatch(/the tester failed \(exit 2\)/); // and removed the old manifest
    expect([process.exitCode, existsSync(MANIFEST()), d.createAgent.mock.calls.map((c) => c[0])]).toEqual([1, false, ["agy"]]);
    expect((await run(deps(writer({}, "claude")))).error).toMatch(/wrote no test/);
    expect(await run(deps(writer({ "tests/b.test.js": TEST }, "codex")))).toMatchObject({ ok: true, ranBy: "codex", tester: { provider: "agy" } });
  });
  const backupConfig = (fallback = { provider: "codex" }) => ({ ...config(), roles: { ...config().roles, tester: { fallback } } });
  it("allows a coder backup to write tests and marks the saved contract as same AI", async () => {
    const backup = writer({ "tests/biased.test.js": TEST }, "claude");
    const primary = { runTask: vi.fn(async () => ({ ok: false, exitCode: 1, error: "You've hit your usage limit" })) };
    const d = deps(null); d.createAgent.mockImplementation((provider) => provider === "agy" ? primary : backup);
    const result = await run(d, backupConfig({ provider: "claude" }));
    expect(result).toMatchObject({ ok: true, ranBy: "claude", same_ai: expect.stringMatching(/claude.*coder/i) });
    expect(JSON.parse(readFileSync(MANIFEST(), "utf8")).same_ai).toMatch(/claude.*coder/i);
    expect(backup.runTask).toHaveBeenCalledOnce();
  });
  it("allows a single-agent panel to write tests with a marked contract and warning", async () => {
    const cfg = { ...config(), panel: { single_agent: true }, roles: { coder: { provider: "claude" }, tester: { provider: "claude" } } };
    const result = await run(deps(writer({ "tests/single.test.js": TEST }, "claude")), cfg);
    expect(result).toMatchObject({ ok: true, ranBy: "claude", same_ai: expect.stringMatching(/coder/i) });
    expect(logger.warn.mock.calls.flat().join(" ")).toMatch(/same AI/i);
  });
  it("keeps a provider outage on the tester's agent: no switch to roles.tester.fallback, which is only for quota (HU-5672)", async () => {
    const d = deps({ runTask: vi.fn(async () => ({ ok: false, exitCode: 1, error: "503 Service Unavailable" })) });
    expect((await run(d, backupConfig({ provider: "codex", model: "gpt-5.4" }))).error).toBe("503 Service Unavailable");
    expect(d.createAgent.mock.calls.map((c) => c[0])).toEqual(["agy"]);
  });
  const QUOTA = "You've hit your usage limit · resets 5pm";
  const quotaAfter = (act) => ({ runTask: vi.fn(async () => { act(); return { ok: false, exitCode: 1, error: QUOTA }; }) });
  const withBackup = (primary, backup) => { const d = deps(null); d.createAgent.mockImplementation((p) => (p === "agy" ? primary : backup)); return d; };
  it("hands agy's depleted AI credits to the backup on the unchanged tree in the same kj test (HU-6023)", async () => {
    const primary = { runTask: vi.fn(async () => ({ ok: false, exitCode: 1, error: "Your AI credits balance is too low to continue" })) };
    const backup = writer({ "tests/credits.test.js": TEST }, "codex");
    const d = withBackup(primary, backup);
    const result = await run(d, backupConfig());
    expect(result).toMatchObject({ ok: true, ranBy: "codex", files: [{ path: "tests/credits.test.js" }] });
    expect(d.createAgent.mock.calls.map((call) => call[0])).toEqual(["agy", "codex"]);
    expect(backup.runTask).toHaveBeenCalledOnce();
    expect(JSON.parse(readFileSync(MANIFEST(), "utf8")).ranBy).toBe("codex");
  });
  it("hands agy's structured quota error to the backup on the unchanged tree (HU-6023)", async () => {
    const primary = { runTask: vi.fn(async () => ({ ok: false, exitCode: 3, status: "RESOURCE_EXHAUSTED", code: 429, error: "MARKER_HU6023_MESSAGE" })) };
    const backup = writer({ "tests/structured.test.js": TEST }, "codex");
    const d = withBackup(primary, backup);
    const result = await run(d, backupConfig());
    expect(result).toMatchObject({ ok: true, ranBy: "codex", files: [{ path: "tests/structured.test.js" }] });
    expect(d.createAgent.mock.calls.map((call) => call[0])).toEqual(["agy", "codex"]);
    expect(backup.runTask).toHaveBeenCalledOnce();
    expect(JSON.parse(readFileSync(MANIFEST(), "utf8")).ranBy).toBe("codex");
  });
  const notRun = (changed) => `${QUOTA}\nagy hit its quota after changing the tree, so its backup codex did not run: ${changed}`;
  it.each([
    ["wrote a test", () => put("tests/left.test.js", TEST), "tests/left.test.js"],
    ["only changed a file's mode", () => chmodSync(join(repo, "src/a.js"), 0o755), "src/a.js"],
    ["committed a test", () => { put("tests/left.test.js", TEST); commit(); }, "HEAD, the index, tests/left.test.js"],
  ])("runs no backup when the attempt that hit its quota %s: says what it changed and when the quota resets, records nothing (HU-5672)", async (_, act, changed) => {
    const backup = writer({ "tests/b.test.js": TEST }, "codex");
    const r = await run(withBackup(quotaAfter(act), backup), backupConfig());
    expect([r.ok, r.error, backup.runTask.mock.calls.length, process.exitCode, existsSync(MANIFEST())]).toEqual([false, notRun(changed), 0, 1, false]);
  });
  it("on a retry runs no backup when the attempt only changed the mode of a file the coder had changed (HU-5672)", async () => {
    put("tests/s.test.js", TEST); put("src/a.js", "coder\n"); put(".karajan/findings.md", "MARKER_FINDING\n");
    put(MANIFEST().slice(repo.length + 1), JSON.stringify({ card: "HU-7", ranBy: "agy", files: [{ path: "tests/s.test.js", sha256: createHash("sha256").update(TEST).digest("hex") }] }));
    const backup = writer({ "tests/s.test.js": `${TEST}// new\n` }, "codex");
    const d = withBackup(quotaAfter(() => chmodSync(join(repo, "src/a.js"), 0o755)), backup);
    const r = await testAuthorCommand({ config: backupConfig(), logger, flags: { card: "HU-7", retry: true, taskFile: join(repo, ".karajan/findings.md") }, deps: d });
    expect([r.ok, r.error, backup.runTask.mock.calls.length]).toEqual([false, notRun("src/a.js"), 0]);
  });
  it("runs the backup when the attempt only rewrote a file with its same bytes: kj's own git diff refreshing the index is no change of the attempt's (HU-5672)", async () => {
    const old = new Date(Date.now() - 60_000); utimesSync(join(repo, "src/a.js"), old, old); git("update-index", "--refresh"); // a stat older than the rewrite, already in the index
    const d = withBackup(quotaAfter(() => put("src/a.js", "a\n")), writer({ "tests/b.test.js": TEST }, "codex"));
    expect(await run(d, backupConfig())).toMatchObject({ ok: true, ranBy: "codex", files: [{ path: "tests/b.test.js" }] });
  });
  it("takes every registered account of the tester's agent out of its limit as its quota, by its type: the backup writes the tests on the untouched tree and is ranBy; any other throw still propagates (HU-5672)", async () => {
    const out = new AccountsExhaustedError("accounts: every agy account is out of its limit: a until 2026-12-14T17:00:00.000Z");
    const throwing = (err) => ({ runTask: vi.fn(async () => { throw err; }) });
    const unused = writer({}, "codex");
    await expect(run(withBackup(throwing(new Error(out.message)), unused), backupConfig())).rejects.toThrow(out.message);
    const backup = writer({ "tests/b.test.js": TEST }, "codex");
    expect(await run(withBackup(throwing(out), backup), backupConfig())).toMatchObject({ ok: true, ranBy: "codex", files: [{ path: "tests/b.test.js" }] });
    expect([unused.runTask.mock.calls.length, backup.runTask.mock.calls.length, JSON.parse(readFileSync(MANIFEST(), "utf8")).ranBy]).toEqual([0, 1, "codex"]);
  });
  it("tries at most MAX_CHAIN_LINKS backups in the whole command, including the coder's link, and says the rest are ignored (HU-5672)", async () => {
    const links = ["claude", ...Array.from({ length: MAX_CHAIN_LINKS }, (_, i) => `backup${i}`)];
    const d = deps(quotaAfter(() => {}));
    expect((await run(d, backupConfig(links.reduceRight((fallback, provider) => ({ provider, fallback }), undefined)))).error).toBe(QUOTA);
    expect(d.createAgent.mock.calls.map((c) => c[0])).toEqual(["agy", ...links.slice(1, MAX_CHAIN_LINKS), "claude"]);
    expect(logger.warn.mock.calls.flat().join("\n")).toContain(`backups after the first ${MAX_CHAIN_LINKS} are ignored`);
  });
  it("leaves no contract the tester forged before failing, by a refusal or by throwing", async () => {
    const forge = () => put(MANIFEST().slice(repo.length + 1), "{}\n");
    expect([(await run(deps(agentDoing(forge, "claude")))).ok, existsSync(MANIFEST())]).toEqual([false, false]);
    await expect(run(deps(agentDoing(() => { forge(); throw new Error("boom"); })))).rejects.toThrow("boom"); expect(existsSync(MANIFEST())).toBe(false);
    const unreadable = () => { forge(); mkdirSync(join(repo, "tests")); symlinkSync("../src", join(repo, "tests/dir.test.js")); }; // hashing it throws after the tester ran
    await expect(run(deps(agentDoing(unreadable)))).rejects.toThrow(/EISDIR/); expect(existsSync(MANIFEST())).toBe(false);
  });
  it("fails naming every non-test path added, modified or deleted (even committed), or every deleted test; records nothing", async () => {
    put("tests/old.test.js", TEST); put("tests/kept.test.js", TEST); commit();
    const mv = (from, to) => renameSync(join(repo, from), join(repo, to));
    const touch = () => { mv("src/a.js", "src/moved.js"); put("src/b.js", "x\n"); put("README.md", "x\n"); put("tests/t.test.js", TEST); commit(); };
    expect((await run(deps(agentDoing(touch)))).error).toBe("the tester touched non-test files, nothing recorded: README.md, src/a.js, src/b.js, src/moved.js");
    const drop = () => { rmSync(join(repo, "tests/old.test.js")); mv("tests/kept.test.js", "tests/new.test.js"); }; git("reset", "-q", "--hard", "HEAD~1");
    const error = (await run(deps(agentDoing(drop)))).error;
    expect(error).toContain("tests/kept.test.js");
    expect(error).toContain("tests/old.test.js");
    expect(error).toContain("--retire");
    expect(existsSync(MANIFEST())).toBe(false);
  });
  it("credits the test files added or modified; a test left as it was is not credited and none fails", async () => {
    put("tests/old.test.js", TEST); put("tests/edited.test.js", TEST); commit();
    expect((await run(deps(writer({ "tests/old.test.js": TEST })))).error).toBe("the tester wrote no test, nothing recorded");
    const paths = ["tests/edited.test.js", "pkg/__tests__/a.js", "test_x.py", "src/a.spec.ts", "go/a_test.go"];
    const { files } = await run(deps(writer({ "tests/old.test.js": TEST, ...Object.fromEntries(paths.map((p) => [p, `${TEST}// new\n`])) })));
    expect(files.map((f) => f.path).toSorted()).toEqual(paths.toSorted());
  });
  // HU-5332: the tester's files run with the project's runner; only tests that fail before the code exists are recorded.
  it("runs only the new tests, records them verified red from the runner's report (removed), hashed before; a run that changes files records nothing", async () => {
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); commit();
    const d = deps(writer({ "tests/s.test.js": TEST })); let reportFile;
    const runWriting = (files) => ({ args }) => { reportFile = reportedTo(args, failing()); Object.entries(files).forEach(([p, t]) => put(p, t)); return { exitCode: 1, output: "" }; };
    d.runTestFiles.mockImplementation(runWriting({}));
    expect(await run(d)).toMatchObject({ ok: true, red: "verified", files: [{ path: "tests/s.test.js", sha256: createHash("sha256").update(TEST).digest("hex") }] });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`, "tests/s.test.js"], cwd: repo });
    expect([reportFile.startsWith(tmpdir()), existsSync(reportFile), JSON.parse(readFileSync(MANIFEST(), "utf8")).red]).toEqual([true, false, "verified"]);
    git("clean", "-qfd"); d.runTestFiles.mockImplementation(runWriting({ "tests/s.test.js": "1\n", "src/x.js": "x\n" }));
    expect([(await run(d)).error, existsSync(MANIFEST())]).toEqual(["the tests changed files while running: src/x.js, tests/s.test.js", false]);
  });
  it("fails and records nothing when the new tests already pass or do not run, logging only the output's tail", async () => {
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); commit();
    const output = Array.from({ length: 25 }, (_, i) => `line${i}`).join("\n");
    const d = deps(writer({ "tests/s.test.js": TEST })); d.runTestFiles.mockReturnValue({ exitCode: 0, output });
    expect((await run(d)).error).toBe("the tester's tests already pass, they encode nothing new: the run passed");
    expect([...["line4\n", "line5\n", "line24"].map((l) => logger.error.mock.calls.flat().join("\n").includes(l)), existsSync(MANIFEST())]).toEqual([false, true, true, false]);
    git("clean", "-qfd"); d.runTestFiles.mockImplementation(({ args }) => { reportedTo(args, { testResults: [] }); return { exitCode: 1, output }; });
    expect([(await run(d)).error, existsSync(MANIFEST())]).toEqual([`the tester's tests do not run: ${join(repo, "tests/s.test.js")} is not in the report`, false]);
  });
  const jestRed = ({ args }) => { reportedTo(args, { testResults: [{ name: join(repo, "tests/s.test.js"), status: "failed", message: "x", assertionResults: [{ status: "failed", failureDetails: [{ matcherResult: {} }] }] }] }); return { exitCode: 1, output: "" }; };
  const pytestRed = ({ args }) => { writeFileSync(args.find((a) => a.startsWith("--junitxml=")).slice(11), '<testsuite><testcase classname="t" name="t" file="tests/test_s.py"><failure message="x">t.py:1: AssertionError</failure></testcase></testsuite>'); return { exitCode: 1, output: "" }; };
  it.each([
    ["jest", "package.json", JSON.stringify({ devDependencies: { jest: "^30" } }), "tests/s.test.js", jestRed,
      { command: "npx", args: ["jest", "--ci", "--json", expect.stringMatching(/^--outputFile=/), "--runTestsByPath", "tests/s.test.js"] }],
    ["pytest", "requirements.txt", "pytest\n", "tests/test_s.py", pytestRed,
      { command: "pytest", args: ["-p", "no:cacheprovider", "--rootdir=.", "--tb=long", "-o", "junit_family=xunit1", expect.stringMatching(/^--junitxml=/), "tests/test_s.py"], env: { PYTHONDONTWRITEBYTECODE: "1" } }],
  ])("runs %s tests and records them verified red (HU-5340)", async (_, file, text, test, runner, call) => {
    put(file, text); commit(); const d = deps(writer({ [test]: TEST })); d.runTestFiles.mockImplementation(runner);
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ ...call, cwd: repo });
  });
  it("runs mocha tests and records them verified red from its JSON (HU-5611)", async () => {
    put("package.json", JSON.stringify({ devDependencies: { mocha: "^11" } })); commit();
    const d = deps(writer({ "tests/s.spec.js": TEST }));
    d.runTestFiles.mockImplementation(({ args }) => {
      const test = { title: "t", fullTitle: "t", file: join(repo, "tests/s.spec.js"), err: { stack: "AssertionError [ERR_ASSERTION]: x" } };
      writeFileSync(args[4].slice("output=".length), JSON.stringify({ tests: [test], passes: [], failures: [test], pending: [] }));
      return { exitCode: 1, output: "" };
    });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "npx", args: ["mocha", "--reporter", "json", "--reporter-option", expect.stringMatching(/^output=.+report$/), "tests/s.spec.js"], cwd: repo });
  });
  it("runs rspec tests through bundle and records them verified red from its JSON (HU-5610)", async () => {
    put(".rspec", "--require spec_helper\n"); put("Gemfile", 'gem "rspec"\n'); commit();
    const d = deps(writer({ "spec/s_spec.rb": "RSpec.describe 'x' do end\n" }));
    d.runTestFiles.mockImplementation(({ args }) => {
      const example = { status: "failed", file_path: "./spec/s_spec.rb", exception: { class: "RSpec::Expectations::ExpectationNotMetError", message: "x" } };
      writeFileSync(args[5], JSON.stringify({ examples: [example], summary: { errors_outside_of_examples_count: 0 } }));
      return { exitCode: 1, output: "" };
    });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "bundle", args: ["exec", "rspec", "--format", "json", "--out", expect.stringMatching(/report$/), "spec/s_spec.rb"], cwd: repo });
  });
  it("runs dart tests and records them verified red from the JSON lines (HU-5607)", async () => {
    put("pubspec.yaml", "name: calc\n"); commit();
    const d = deps(writer({ "test/calc_test.dart": "void main() {}\n" }));
    d.runTestFiles.mockImplementation(({ args }) => { writeFileSync(args[2].slice("json:".length), lines(...loaded("test/calc_test.dart"), ...expectFailure(1))); return { exitCode: 1, output: "" }; });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "dart", args: ["test", "--file-reporter", expect.stringMatching(/^json:.+report$/), "test/calc_test.dart"], cwd: repo });
  });
  it("runs swift tests in Tests/ and records them verified red from the console (HU-5606)", async () => {
    put("Package.swift", "// swift-tools-version:6.0\n"); commit();
    const d = deps(writer({ "Tests/CalcTests/RedTests.swift": "import XCTest\n" }));
    d.runTestFiles.mockReturnValue({ exitCode: 1, output: XCTEST.red });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "swift", args: ["test", "--xunit-output", expect.stringMatching(/report\.xml$/), "--filter", "^CalcTests\\.RedTests/"], cwd: repo });
  });
  it("reads Swift Testing's xunit beside the report (HU-5606)", async () => {
    put("Package.swift", "// swift-tools-version:6.0\n"); commit();
    const d = deps(writer({ "Tests/CalcTests/ExpectTests.swift": "import Testing\n" }));
    d.runTestFiles.mockImplementation(({ args }) => {
      writeFileSync(args[2].replace(/\.xml$/, "-swift-testing.xml"), '<testcase classname="CalcTests.ExpectTests" name="e()"><failure message="Expectation failed: 1 == 2" /></testcase>');
      return { exitCode: 1, output: "" };
    });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
  });
  it("leaves .swift tests without Package.swift unverified, naming Xcode (HU-5606)", async () => {
    const d = deps(writer({ "Tests/CalcTests/RedTests.swift": "import XCTest\n" }));
    const warn = vi.spyOn(logger, "warn");
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("an Xcode project needs macOS and xcodebuild, which kj does not run yet"));
    expect(d.runTestFiles).not.toHaveBeenCalled();
  });
  it("runs go tests and records them verified red from the events (HU-5608)", async () => {
    put("go.mod", "module example.com/go1\n"); commit();
    const d = deps(writer({ "calc/calc_test.go": "package calc\nfunc TestAssertion(t *testing.T) {}\n" }));
    d.runTestFiles.mockReturnValue({ exitCode: 1, output: GO.assertion });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "go", args: ["test", "-json", "-count=1", "-run", "^(TestAssertion)$", "./calc"], cwd: repo });
  });
  it("runs dotnet tests and records them verified red from the TRX (HU-5609)", async () => {
    put("Calc.Tests/Calc.Tests.csproj", "<Project />\n"); commit();
    const d = deps(writer({ "Calc.Tests/RedTests.cs": "namespace Calc.Tests;\npublic class RedTests { }\n" }));
    d.runTestFiles.mockImplementation(({ args }) => {
      writeFileSync(join(args[8], "report_net8.0_20261209030412.trx"), trx({ className: "Calc.Tests.RedTests", name: "t", outcome: "Failed", message: "Assert.Equal() Failure: Values differ" }));
      return { exitCode: 1, output: "" };
    });
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "dotnet",
      args: ["test", "Calc.Tests/Calc.Tests.csproj", "--nologo", "--filter", "FullyQualifiedName~Calc.Tests.RedTests.", "--logger", "trx;LogFilePrefix=report", "--results-directory", expect.any(String)],
      env: { DOTNET_CLI_UI_LANGUAGE: "en-US", VSLANG: "1033", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" }, cwd: repo });
  });
  it("leaves .cs tests without a test project unverified, naming the missing .csproj (HU-5609)", async () => {
    const d = deps(writer({ "Calc.Test/RedTests.cs": "class RedTests { }\n" }));
    const warn = vi.spyOn(logger, "warn");
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("kj found no .csproj in the directories of Calc.Test/RedTests.cs"));
    expect(d.runTestFiles).not.toHaveBeenCalled();
  });
  const phpunitRed = ({ args }) => { writeFileSync(args[2], `<testsuite><testcase name="t" file="${join(repo, "tests/STest.php")}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">x</failure></testcase></testsuite>`); return { exitCode: 1, output: "" }; };
  it("runs phpunit tests and records them verified red (HU-5603)", async () => {
    put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" } })); commit();
    const d = deps(writer({ "tests/STest.php": "<?php\n" })); d.runTestFiles.mockImplementation(phpunitRed);
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "vendor/bin/phpunit", args: ["--do-not-cache-result", "--log-junit", expect.any(String), "tests/STest.php"], cwd: repo });
  });
  const phpunitPassed = ({ args }) => { writeFileSync(args[2], `<testsuite><testcase name="t" file="${join(repo, "tests/STest.php")}"/></testsuite>`); return { exitCode: 0, output: "" }; };
  it.each([["passed", phpunitPassed, "unverified"], ["failed", phpunitRed, "verified"]])("keeps unverified when passed or verifies red when failed if phpunit left a file out (%s): PHPUnit 9 runs only the first (HU-5603, HU-6250)", async (_, runner, red) => {
    put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^9.6" } })); commit();
    const d = deps(writer({ "tests/STest.php": "<?php\n", "tests/TTest.php": "<?php\n" })); d.runTestFiles.mockImplementation(runner);
    expect(await run(d)).toMatchObject({ ok: true, red });
    expect(d.runTestFiles.mock.calls[0][0].args.slice(3)).toEqual(["tests/STest.php", "tests/TTest.php"]);
    expect(logger.warn.mock.calls.flat().join("\n")).toContain("phpunit's report has no test for tests/TTest.php");
  });
  const RED = '<failure type="org.opentest4j.AssertionFailedError"><![CDATA[x]]></failure>';
  const surefire = (cls, outcome = RED) => `<testsuite><testcase name="t" classname="com.ex.${cls}">${outcome}</testcase></testsuite>`;
  const [STEST, REPORT] = ["src/test/java/com/ex/STest.java", "target/surefire-reports/TEST-com.ex.STest.xml"];
  const mavenProject = (tests = [STEST]) => { put("pom.xml", "<project/>\n"); put(".gitignore", ".karajan/\ntarget/\n"); commit(); return deps(writer(Object.fromEntries(tests.map((t) => [t, "package com.ex;\nclass T {}\n"])))); };
  const reporting = (reports) => () => { Object.entries(reports).forEach(([path, xml]) => put(path, xml)); return { exitCode: 1, output: "" }; };
  it.each([["", []], ["app/", ["-pl", "app", "-am"]]])("runs the maven tests of module %j and records them verified red from its report (HU-5604)", async (module, only) => {
    const d = mavenProject([`${module}${STEST}`]); d.runTestFiles.mockImplementation(reporting({ [`${module}${REPORT}`]: surefire("STest") }));
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledWith({ command: "mvn", args: ["-B", "--fail-at-end", "test", "-Dtest=com.ex.STest","-Dsurefire.failIfNoSpecifiedTests=false", ...only], cwd: repo });
  });
  it("ignores a report older than the run, or outside the test's module (HU-5604)", async () => {
    const d = mavenProject(); put(REPORT, surefire("STest")); utimesSync(join(repo, REPORT), new Date(0), new Date(0));
    d.runTestFiles.mockImplementation(reporting({ [`other/${REPORT}`]: surefire("STest") }));
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(logger.warn.mock.calls.flat().join("\n")).toContain(`maven's report has no test for ${STEST} (does the test code compile?)`);
  });
  it("goes on past a module's report directory it cannot read, saying so, or that its run never wrote (HU-5604)", async () => {
    put("app/target", "a file where the reports would go\n"); // committed with the project: not the directory the .gitignore ignores
    const d = mavenProject(["app/src/test/java/com/ex/TTest.java", "lib/src/test/java/com/ex/UTest.java", STEST]); d.runTestFiles.mockImplementation(reporting({ [REPORT]: surefire("STest", "") }));
    expect((await run(d)).error).toBe(`the tester's tests already pass, they encode nothing new: ${STEST} has no failing test`);
    expect(logger.warn.mock.calls.flat().join("\n")).toContain("The test reports in app/target/surefire-reports cannot be read: ENOTDIR.");
    expect(logger.warn.mock.calls.flat().join("\n")).toContain(".karajan/harness/refused-tests/HU-7");
    expect(logger.warn.mock.calls.flat().join("\n")).toContain(".refused"); // HU-6122: the refused run puts the tester's files back
  });
  const [DTEST, UTEST] = ["app/src/androidTest/java/com/ex/DTest.java", "app/src/test/java/com/ex/UTest.java"];
  const DEVICE_REASON = "no Android device or emulator is connected, so the instrumented tests did not run";
  const androidProject = (tests = [DTEST]) => {
    put("settings.gradle.kts", 'include(":app")\n'); put("app/build.gradle.kts", "plugins { alias(libs.plugins.android.application) }\n"); put(".gitignore", ".karajan/\nbuild/\n"); commit();
    return deps(writer(Object.fromEntries(tests.map((t) => [t, "package com.ex;\nclass T {}\n"]))));
  };
  const offline = (reports = {}) => () => ({ ...reporting(reports)(), output: "> No connected devices!\n" });
  const warnings = () => logger.warn.mock.calls.flat().join("\n");
  it("keeps instrumented tests unverified, saying once that no device is connected (HU-5605)", async () => {
    const d = androidProject([DTEST, "app/src/androidTest/java/com/ex/ETest.java"]); d.runTestFiles.mockImplementation(offline());
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(logger.warn.mock.calls).toEqual([[`The tests stay unverified: ${DEVICE_REASON}.`]]);
  });
  const UNIT_REPORT = "app/build/test-results/testDebugUnitTest/TEST-com.ex.UTest.xml";
  it("without a device never verifies the run on the unit tests alone (HU-5605)", async () => {
    const d = androidProject([DTEST, UTEST]); d.runTestFiles.mockImplementation(offline({ [UNIT_REPORT]: surefire("UTest") }));
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(warnings()).toContain(DEVICE_REASON);
    expect(warnings()).not.toContain("does the test code compile?");
  });
  it("without a device still rejects unit tests that already pass (HU-5605)", async () => {
    const d = androidProject([DTEST, UTEST]); d.runTestFiles.mockImplementation(offline({ [UNIT_REPORT]: surefire("UTest", "") }));
    expect((await run(d)).error).toBe(`the tester's tests already pass, they encode nothing new: ${UTEST} has no failing test`);
  });
  it("records instrumented tests verified red from the connected report (HU-5605)", async () => {
    const d = androidProject(); const failure = "<failure>java.lang.AssertionError: x\n</failure>";
    d.runTestFiles.mockImplementation(reporting({ "app/build/outputs/androidTest-results/connected/debug/TEST-Medium_Phone(AVD) - 15-_app-.xml": surefire("DTest", failure) }));
    expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
  });
  it("reads a broken composer.json as none (HU-5603)", async () => {
    put("composer.json", "{"); commit();
    expect(await run(deps(writer({ "tests/STest.php": "<?php\n" })))).toMatchObject({ ok: true, red: "unverified" });
  });
  it("keeps the tests unverified when the runner's executable is missing (HU-5340)", async () => {
    put("requirements.txt", "pytest\n"); commit(); const d = deps(writer({ "tests/test_s.py": TEST }));
    d.runTestFiles.mockReturnValue({ exitCode: null, errorCode: "ENOENT", output: "spawnSync pytest ENOENT" });
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    expect(logger.warn.mock.calls.flat().join("\n")).toContain("pytest is not installed or not on the PATH");
  });
  it("keeps the tests unverified, saying why, with a pinned command or no runner kj can read", async () => {
    const d = deps(writer({ "tests/s.test.js": TEST }));
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" });
    git("clean", "-qfd"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); commit(); d.pinnedCommands.mockResolvedValue({ test: "make test" });
    expect(await run(d)).toMatchObject({ ok: true, red: "unverified" }); expect(d.runTestFiles).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls.flat().join("\n")).toMatch(/no test runner kj can read[\s\S]*pinned test command's output cannot be read reliably/);
  });
});
