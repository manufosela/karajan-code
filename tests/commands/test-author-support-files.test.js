// HU-6249: support files belong to the contract but are never runner arguments.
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
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
import { createAgent } from "../../src/agents/index.js";
import { resolveCardContext } from "../../src/prompts/card-context.js";
import { codeCommand } from "../../src/commands/code.js";
import { testAuthorCommand, runRecordedTests } from "../../src/commands/test-author.js";
import { contractDrift } from "../../src/test/contract.js";

let repo, logger, oldExit;
const TEST = "tests/cart.test.js", SUPPORT = "tests/test/fixtures/report.xml";
const BODY = "import { it, expect } from 'vitest'; it('cart', () => expect(1).toBe(2));\n";
const DATA = "<report>MARKER_FIXTURE</report>\n", CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const hash = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const config = () => ({ projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } });
const manifest = () => JSON.parse(readFileSync(join(repo, CONTRACT), "utf8"));
const deps = (files, python = false) => ({
  resolveCardContext: async () => ({ huId: "HU-7", title: "cart", acceptanceTests: [{ content: "Then red" }] }),
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
  createAgent: () => ({ runTask: async () => { Object.entries(files).forEach(([p, t]) => put(p, t)); return { ok: true, provider: "agy" }; } }),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const test = python ? "tests/test_cart.py" : (args.includes("test/cart.js") ? "test/cart.js" : TEST);
    const report = args.find((a) => a.startsWith(python ? "--junitxml=" : "--outputFile="));
    const content = python ? `<testsuite><testcase classname="t" name="test_cart" file="${test}"><failure message="x">test_cart.py:1: AssertionError</failure></testcase></testsuite>` : JSON.stringify({ testResults: [{ name: join(cwd, test), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] });
    writeFileSync(report.slice(python ? 11 : 13), content);
    return { exitCode: 1, output: "", fixture: existsSync(join(cwd, SUPPORT)) ? readFileSync(join(cwd, SUPPORT), "utf8") : null };
  }),
});
const run = (d, flags = {}) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", ...flags }, deps: d });
beforeEach(() => {
  oldExit = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-support-")); logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  git("init", "-q"); put(".gitignore", ".karajan/\n"); put("src/app.js", "// MARKER_BASE\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); git("add", "-A"); git("commit", "-qm", "init");
});
afterEach(() => { process.exitCode = oldExit; rmSync(repo, { recursive: true, force: true }); });

it("runs only the vitest file, records the fixture and reports it without running it", async () => {
  const d = deps({ [TEST]: BODY, [SUPPORT]: DATA }); const result = await run(d);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0][0].args).toContain(TEST);
  expect(d.runTestFiles.mock.calls[0][0].args).not.toContain(SUPPORT);
  expect(manifest().files).toEqual(expect.arrayContaining([expect.objectContaining({ path: TEST, sha256: hash(BODY) }), expect.objectContaining({ path: SUPPORT, sha256: hash(DATA) })]));
  expect(logger.info.mock.calls.flat().join("\n")).toMatch(/2 file\(s\)/);
  expect(logger.info.mock.calls.flat().join("\n")).toContain(SUPPORT);
  put(SUPPORT, "MARKER_CHANGED\n"); expect(contractDrift(repo, manifest())).toContain(SUPPORT);
});

it("does not give pytest conftest, helper modules or data files", async () => {
  rmSync(join(repo, "package.json")); put("requirements.txt", "pytest\n"); git("add", "-A"); git("commit", "-qm", "pytest");
  const test = "tests/test_cart.py", helper = "tests/helpers.py", conftest = "tests/conftest.py", data = "tests/data.json";
  const d = deps({ [test]: "def test_cart():\n    assert False\n", [helper]: "def cart():\n    return 1\n", [conftest]: "import pytest\n", [data]: "{}\n" }, true);
  const result = await run(d); const args = d.runTestFiles.mock.calls[0][0].args;
  expect(result).toMatchObject({ ok: true, red: "verified" }); expect(args).toContain(test);
  expect(args).not.toEqual(expect.arrayContaining([helper, conftest, data]));
  expect([helper, conftest, data].every((p) => !args.includes(p))).toBe(true);
  expect(manifest().files.map((f) => f.path)).toEqual(expect.arrayContaining([test, helper, conftest, data]));
});

it("gives pytest both conventionally and unconventionally named test files", async () => {
  rmSync(join(repo, "package.json")); put("requirements.txt", "pytest\n"); git("add", "-A"); git("commit", "-qm", "pytest");
  const paths = ["tests/test_cart.py", "tests/tests.py"];
  const d = deps(Object.fromEntries(paths.map((path) => [path, "def test_cart():\n    assert False\n"])), true);
  d.runTestFiles.mockImplementation(({ args }) => {
    const report = args.find((arg) => arg.startsWith("--junitxml=")).slice(11);
    writeFileSync(report, `<testsuite>${paths.map((path) => `<testcase classname="t" name="test_cart" file="${path}"><failure message="x">${path}:1: AssertionError</failure></testcase>`).join("")}</testsuite>`);
    return { exitCode: 1, output: "" };
  });
  const result = await run(d);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0][0].args).toEqual(expect.arrayContaining(paths));
});

it("runs an arbitrarily named JavaScript file that declares a test", async () => {
  const path = "test/cart.js", d = deps({ [path]: "it('cart', () => { throw new Error('red'); });\n", [SUPPORT]: DATA });
  expect(await run(d)).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0][0].args).toContain(path);
  expect(d.runTestFiles.mock.calls[0][0].args).not.toContain(SUPPORT);
});

it.each([false, true])("retries a support-only edit %s in a copy while asking the recorded test red", async (copy) => {
  put(TEST, BODY); put(SUPPORT, DATA); put(".karajan/findings.md", "MARKER_FINDING\n");
  put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "agy", red: "verified", files: [{ path: TEST, sha256: hash(BODY) }, { path: SUPPORT, sha256: hash(DATA) }] }));
  if (copy) put("src/app.js", "// MARKER_CODER\n");
  const changed = "<report>MARKER_RETRY</report>\n", d = deps({ [SUPPORT]: changed });
  const result = await run(d, { retry: true, taskFile: join(repo, ".karajan/findings.md") });
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0][0].cwd === repo).toBe(!copy);
  expect(d.runTestFiles.mock.calls[0][0].args).toContain(TEST);
  expect(d.runTestFiles.mock.calls[0][0].args).not.toContain(SUPPORT);
  expect(d.runTestFiles.mock.results[0].value.fixture).toBe(changed);
  expect(manifest().files).toEqual(expect.arrayContaining([expect.objectContaining({ path: SUPPORT, sha256: hash(changed) })]));
});

it("refuses a round containing only support files and records nothing", async () => {
  const d = deps({ [SUPPORT]: DATA, "tests/helpers.js": "export const value = 1;\n" });
  const result = await run(d);
  expect(result.ok).toBe(false); expect(result.error).toMatch(/no test ran/i);
  expect(result.error).toMatch(/support/i); expect(result.error).toContain(SUPPORT);
  expect(result.error).toContain("tests/helpers.js"); expect(existsSync(join(repo, CONTRACT))).toBe(false);
  expect(d.runTestFiles).not.toHaveBeenCalled();
});

// An old contract has no support marker; recorded tests still separate its files.
it("runs a pre-support-file contract without giving the fixture to the runner", async () => {
  put(TEST, BODY); put(SUPPORT, DATA);
  const contract = { card: "HU-7", files: [{ path: TEST, sha256: hash(BODY) }, { path: SUPPORT, sha256: hash(DATA) }] };
  const actual = await vi.importActual("node:child_process"); let seen;
  vi.mocked(spawnSync).mockImplementation((command, args, options) => {
    if (command !== "npx") return actual.spawnSync(command, args, options);
    seen = args; const output = args.find((a) => a.startsWith("--outputFile=")).slice(13);
    writeFileSync(output, JSON.stringify({ testResults: [{ name: join(repo, TEST), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
    return { status: 1, stdout: "", stderr: "" };
  });
  try {
    expect(await runRecordedTests({ projectDir: repo, paths: contract.files.map((f) => f.path), logger })).toEqual({ status: "verified" });
    expect(seen).toContain(TEST); expect(seen).not.toContain(SUPPORT);
    put(SUPPORT, "MARKER_DRIFT\n"); expect(contractDrift(repo, contract)).toEqual([SUPPORT]);
  } finally { vi.mocked(spawnSync).mockImplementation(actual.spawnSync); }
});

it("refuses a coder that changes a recorded support file", async () => {
  put(TEST, BODY); put(SUPPORT, DATA); git("add", "-A"); git("commit", "-qm", "tests");
  git("checkout", "-qb", "work");
  put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "agy", red: "verified", files: [{ path: TEST, sha256: hash(BODY) }, { path: SUPPORT, sha256: hash(DATA) }] }));
  vi.mocked(resolveCardContext).mockResolvedValueOnce({ huId: "HU-7", title: "cart" });
  vi.mocked(createAgent).mockReturnValueOnce({ runTask: vi.fn(async () => { put(SUPPORT, "MARKER_CODER_CHANGE\n"); return { ok: true, output: "done", exitCode: 0 }; }) });
  const result = await codeCommand({ task: "cart", config: { ...config(), coder: "claude", development: { methodology: "tdd" } }, logger, flags: { card: "HU-7" } });
  expect(result).toEqual(expect.objectContaining({ ok: false, contractDrift: [SUPPORT] }));
});

it("retries a strengthened committed test with a new helper and runs only the test", async () => {
  put(TEST, BODY); git("add", "-A"); git("commit", "-qm", "tests"); git("checkout", "-qb", "work");
  put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "agy", red: "verified", files: [{ path: TEST, sha256: hash(BODY) }] }));
  put(".karajan/findings.md", "MARKER_FINDING\n");
  const strengthened = `${BODY}it('MARKER_EXTRA', () => expect(2).toBe(3));\n`;
  const helper = "tests/cart-helper.js", data = "export const MARKER_HELPER = 1;\n";
  const d = deps({ [TEST]: strengthened, [helper]: data });
  const result = await run(d, { retry: true, taskFile: join(repo, ".karajan/findings.md") });
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0][0].args).toContain(TEST);
  expect(d.runTestFiles.mock.calls[0][0].args).not.toContain(helper);
  expect(manifest().files).toEqual(expect.arrayContaining([expect.objectContaining({ path: TEST, sha256: hash(strengthened) }), expect.objectContaining({ path: helper, sha256: hash(data) })]));
});
