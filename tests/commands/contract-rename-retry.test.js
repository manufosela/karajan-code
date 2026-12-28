// HU-5985: retries follow an unambiguous pre-existing rename, never a coder's rename.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => ({ huId: "HU-7", title: "rename" })) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const OLD = "tests/old.test.js", NEW = "tests/renamed.test.js", CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const CONTENT = "it('contract', () => { expect(1).toBe(1); }); // MARKER_CONTRACT\n";
const BASE = "it('base', () => { expect(2).toBe(2); }); // MARKER_BASE\n";
const sha = (s) => createHash("sha256").update(s).digest("hex");
let repo, exitBefore, logger, runTask, contractsBeforeTester;
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path) => readFileSync(join(repo, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" } });
const record = (files = [{ path: OLD, sha256: sha(CONTENT) }]) => put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "codex", red: "verified", files }, null, 2));
const run = (command, extraFlags = {}) => command === "code"
  ? codeCommand({ task: "retry", config: config(), logger, flags: { card: "HU-7", retry: true, agentNote: "MARKER_FINDING", ...extraFlags } })
  : testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, taskFile: join(repo, ".karajan/findings.md"), ...extraFlags }, deps: {
    resolveCardContext: async () => ({ huId: "HU-7", title: "rename", acceptanceTests: [{ content: "Then retry" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
    createAgent: () => ({ runTask: async (...args) => { contractsBeforeTester.push(read(CONTRACT)); put("tests/extra.test.js", "// MARKER_EXTRA\n"); return { ...await runTask(...args), provider: "agy" }; } }), runTestFiles: vi.fn(),
  } });

beforeEach(() => {
  exitBefore = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-contract-rename-"));
  put(".gitignore", ".karajan/\n"); put(OLD, BASE); git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "work");
  put(".karajan/findings.md", "MARKER_FINDING\n"); record(); contractsBeforeTester = [];
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } };
  runTask = vi.fn(async () => ({ ok: true, provider: "claude", output: "done", exitCode: 0 }));
  createAgent.mockReturnValue({ runTask: (...args) => { put("src/coder-output.js", `export const out = ${runTask.mock.calls.length + 1};\n`); return runTask(...args); } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it("code without retry follows the unique renamed test and preserves the base file", async () => {
  put(NEW, CONTENT);
  const result = await run("code", { retry: false });
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
  expect(read(OLD)).toBe(BASE);
});

it.each(["test", "code"])("%s retry follows the unique renamed test and preserves the base file", async (command) => {
  put(NEW, CONTENT);
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
  expect(read(OLD)).toBe(BASE);
  const output = [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].flat().join("\n");
  expect(output).toContain(OLD);
  expect(output).toContain(NEW);
});

it.each(["test", "code"]) ("%s retry follows a unique rename when the old path is missing", async (command) => {
  rmSync(join(repo, OLD)); put(NEW, CONTENT);
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
});

function setupRenameCandidate(scenario) {
  if (scenario === "ambiguous") { put(NEW, CONTENT); put("tests/second.test.js", CONTENT); }
  if (scenario === "non-test") put("src/copy.js", CONTENT);
  if (scenario === "already contracted") { put(NEW, CONTENT); record([{ path: OLD, sha256: sha(CONTENT) }, { path: NEW, sha256: sha(CONTENT) }]); }
}

it.each(["none", "ambiguous", "non-test", "already contracted"])("code retry refuses %s candidates without recording anything", async (scenario) => {
  setupRenameCandidate(scenario);
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false }), 0, before]);
});

it.each(["none", "ambiguous", "non-test", "already contracted"])("test retry does not follow %s rename by itself; runs the tester naming the drifted file", async (scenario) => {
  setupRenameCandidate(scenario);
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt, JSON.parse(read(CONTRACT)).files]).toEqual([
    true, [before], expect.stringContaining(OLD), expect.arrayContaining([{ path: OLD, sha256: sha(BASE) }]),
  ]);
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
  if (scenario !== "already contracted") expect(JSON.parse(read(CONTRACT)).files.map((f) => f.path)).not.toContain(NEW);
});

it("code retry refuses when only one of two drifted files has a copy", async () => {
  record([{ path: OLD, sha256: sha(CONTENT) }, { path: "tests/other.test.js", sha256: sha(BASE) }]);
  put(NEW, CONTENT);
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false }), 0, before]);
});

it("test retry does not follow rename when only one of two drifted files has a copy; runs the tester naming both", async () => {
  const second = "tests/other.test.js";
  record([{ path: OLD, sha256: sha(CONTENT) }, { path: second, sha256: sha(BASE) }]);
  put(NEW, CONTENT);
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt, read(CONTRACT)]).toEqual([false, [before], expect.stringContaining(OLD), before]);
  expect(runTask.mock.calls[0][0].prompt).toContain(second);
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
});

it("code retry refuses two drifted files competing for the same copy", async () => {
  record([{ path: OLD, sha256: sha(CONTENT) }, { path: "tests/other.test.js", sha256: sha(CONTENT) }]);
  put(NEW, CONTENT);
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false }), 0, before]);
});

it("test retry does not follow two drifted files competing for the same copy; runs the tester naming both", async () => {
  record([{ path: OLD, sha256: sha(CONTENT) }, { path: "tests/other.test.js", sha256: sha(CONTENT) }]);
  put(NEW, CONTENT);
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt, read(CONTRACT)]).toEqual([false, [before], expect.stringContaining(OLD), before]);
  expect(runTask.mock.calls[0][0].prompt).toContain("tests/other.test.js");
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
});

it("test retry drops one drifted file while following another rename", async () => {
  const dropped = "tests/dropped.test.js";
  put(dropped, BASE);
  record([{ path: OLD, sha256: sha(CONTENT) }, { path: dropped, sha256: sha(CONTENT + BASE) }]);
  put(NEW, CONTENT);
  runTask.mockImplementation(async () => { rmSync(join(repo, dropped)); return { ok: true, output: "done", exitCode: 0 }; });
  const result = await run("test", { drop: dropped });
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(dropped);
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
});

it.each(["test", "code"]) ("%s retry ignores a tracked symlink to a directory under tests", async (command) => {
  mkdirSync(join(repo, "fixtures"));
  symlinkSync("../fixtures", join(repo, "tests/linked"), "dir");
  git("add", "tests/linked");
  put(NEW, CONTENT);
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
});

it("code retry rejects a rename performed by the coder during its run", async () => {
  put(OLD, CONTENT);
  runTask.mockImplementation(async () => { renameSync(join(repo, OLD), join(repo, NEW)); return { ok: true, output: "done", exitCode: 0 }; });
  const before = read(CONTRACT);
  const result = await run("code");
  expect(runTask).toHaveBeenCalled();
  expect(result).toMatchObject({ ok: false, contractDrift: [OLD] });
  expect(read(CONTRACT)).toBe(before);
});
