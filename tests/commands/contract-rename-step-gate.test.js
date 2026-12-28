// HU-5985: follow the contract before deciding which step is legal.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
let repo, exitBefore, logger, runTask;
const put = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path) => readFileSync(join(repo, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const output = () => [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls, ...console.log.mock.calls].flat().join("\n");
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" } });
const run = (command, retry = true) => command === "code"
  ? codeCommand({ task: "retry", config: config(), logger, flags: { card: "HU-7", retry, agentNote: "MARKER_FINDING" } })
  : testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry, taskFile: join(repo, ".karajan/findings.md") }, deps: {
    resolveCardContext: async () => ({ huId: "HU-7", title: "rename", acceptanceTests: [{ content: "Then retry" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
    createAgent: () => ({ runTask: async (...args) => { put("tests/extra.test.js", "// MARKER_EXTRA\n"); return { ...await runTask(...args), provider: "agy" }; } }), runTestFiles: vi.fn(),
  } });

beforeEach(() => {
  exitBefore = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-contract-step-gate-"));
  put(".gitignore", ".karajan/\n"); put(OLD, BASE); put("src/app.js", "// MARKER_BASE_CODE\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "work");
  put(".karajan/findings.md", "MARKER_FINDING\n");
  put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "codex", red: "verified", files: [{ path: OLD, sha256: sha(CONTENT) }] }, null, 2));
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } };
  runTask = vi.fn(async () => ({ ok: true, provider: "claude", output: "done", exitCode: 0 }));
  createAgent.mockReturnValue({ runTask: (...args) => { put("src/coder-output.js", `export const out = ${runTask.mock.calls.length + 1};\n`); return runTask(...args); } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it("code without retry follows the rename before the step gate and starts the coder", async () => {
  put(NEW, CONTENT);
  const result = await run("code", false);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: NEW, sha256: sha(CONTENT) }]);
  expect(read(OLD)).toBe(BASE);
  expect(output()).toContain(OLD);
  expect(output()).toContain(NEW);
});

it.each(["test", "code"])("%s retry follows the rename and is refused at red_checked", async (command) => {
  put(NEW, CONTENT);
  const result = await run(command);
  expect(result.ok).toBe(false);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: NEW, sha256: sha(CONTENT) }]);
  expect(read(OLD)).toBe(BASE);
  expect(runTask).not.toHaveBeenCalled();
  expect(output()).toContain("kj code --card HU-7");
});

it.each(["code", "test"])("%s retry follows the rename and starts in code_written", async (command) => {
  put(NEW, CONTENT); put("src/app.js", "// MARKER_CODE_HU7\n");
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: NEW, sha256: sha(CONTENT) });
  expect(JSON.parse(read(CONTRACT)).files.map((file) => file.path)).not.toContain(OLD);
  expect(read(OLD)).toBe(BASE);
  expect(runTask).toHaveBeenCalled();
});

it("code without retry refuses an unresolved contract without changing it", async () => {
  const before = read(CONTRACT);
  const result = await run("code", false);
  expect(result.ok).toBe(false);
  expect(runTask).not.toHaveBeenCalled();
  expect(read(CONTRACT)).toBe(before);
});
