import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, exitBefore;
const CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const OLD = "tests/old.test.js";
const NEW = "tests/replacement.test.js";
const OLD_BODY = "import { it, expect } from 'vitest';\nit('old', () => expect(1).toBe(2));\n";
const NEW_BODY = "import { it, expect } from 'vitest';\nit('replacement', () => expect(1).toBe(2)); // MARKER_REPLACEMENT\n";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path) => readFileSync(join(repo, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const taskFile = () => { put(".karajan/task.md", "MARKER_NEW_TARGET: test the replacement behavior\n"); return join(repo, ".karajan/task.md"); };
const deps = (act, prompts = []) => ({
  resolveCardContext: vi.fn(async () => ({ huId: "HU-7", title: "test", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then red" }] })),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); act(); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
  resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const paths = args.filter((arg) => arg.endsWith(".test.js"));
    writeFileSync(args.find((arg) => arg.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: paths.map((path) => ({ name: join(cwd, path), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) }));
    return { exitCode: 1, output: "" };
  }),
});
const retry = (d, flags = {}) => testAuthorCommand({ config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7", retry: true, ...flags }, deps: d });

beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-replace-contract-"));
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", "export const a = 1;\n");
  put(".gitignore", ".karajan/\n");
  git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  put("src/a.js", "export const a = 2;\n");
  put(OLD, OLD_BODY);
  put(CONTRACT, JSON.stringify({ card: "HU-7", tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: OLD, sha256: sha(OLD_BODY) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

it("replaces the whole contract and red-checks the new test", async () => {
  const prompts = [];
  const d = deps(() => { rmSync(join(repo, OLD)); put(NEW, NEW_BODY); }, prompts);
  const result = await retry(d, { drop: OLD, taskFile: taskFile() });
  expect(result).toMatchObject({ ok: true, red: "verified", files: [{ path: NEW, sha256: sha(NEW_BODY) }] });
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: NEW, sha256: sha(NEW_BODY) }]);
  expect(prompts[0]).toContain(OLD);
  expect(prompts[0]).toMatch(/\b(delete|remove)\b/i);
  expect(prompts[0]).toContain("MARKER_NEW_TARGET: test the replacement behavior");
  expect(d.runTestFiles).toHaveBeenCalledOnce();
  expect(d.runTestFiles.mock.calls[0][0].args).toContain(NEW);
  expect(d.runTestFiles.mock.calls[0][0].args).not.toContain(OLD);
});

it("keeps the previous contract when the tester leaves no replacement", async () => {
  const before = read(CONTRACT);
  const d = deps(() => rmSync(join(repo, OLD)));
  const result = await retry(d, { drop: OLD, taskFile: taskFile() });
  expect(d.createAgent).toHaveBeenCalledOnce();
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/nothing to record/i);
  expect(d.runTestFiles).not.toHaveBeenCalled();
  expect(read(CONTRACT)).toBe(before);
});

it("requires a task file before creating an agent when the whole contract is dropped without guidance", async () => {
  const before = read(CONTRACT);
  const d = deps(() => {});
  const result = await retry(d, { drop: OLD });
  expect(result.ok).toBe(false);
  expect(result.error).toContain("--task-file");
  expect(d.createAgent).not.toHaveBeenCalled();
  expect(read(CONTRACT)).toBe(before);
});

it("treats a duplicated drop as one file when another contract file stays", async () => {
  const stay = "tests/stay.test.js";
  put(stay, OLD_BODY);
  const contract = JSON.parse(read(CONTRACT));
  contract.files.push({ path: stay, sha256: sha(OLD_BODY) });
  put(CONTRACT, JSON.stringify(contract));
  const prompts = [];
  const d = deps(() => rmSync(join(repo, OLD)), prompts);
  const result = await retry(d, { drop: [OLD, OLD] });
  expect(result.ok).toBe(true);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: stay, sha256: sha(OLD_BODY) }]);
  expect(prompts[0]).not.toMatch(/write the new test files that replace/i);
});

it("names an unapproved deleted contract file and tells the user to pass it with --drop", async () => {
  const before = read(CONTRACT);
  const d = deps(() => rmSync(join(repo, OLD)));
  const result = await retry(d, { taskFile: taskFile() });
  expect(result.ok).toBe(false);
  expect(result.error).toContain(OLD);
  expect(result.error).toContain("--drop");
  expect(read(CONTRACT)).toBe(before);
});

it("reports a touched non-test file without suggesting --drop", async () => {
  const d = deps(() => put("src/a.js", "export const a = 3;\n"));
  const result = await retry(d, { taskFile: taskFile() });
  expect(result.ok).toBe(false);
  expect(result.error).toContain("src/a.js");
  expect(result.error).not.toContain("--drop");
});
