// HU-5466: kj test --card <id> --retry sends contract-file review findings back to the tester on a dirty tree and red-checks in a throwaway HEAD worktree.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

let repo, extraDir, logger;
const [HEAD_A, HEAD_B] = ["export const a = 1;\n", "export const b = 1;\n"];
const [CODER_A, CODER_B, CODER_NEW] = ["export const a = 2; // MARKER_CODER_A\n", "export const b = 2; // MARKER_CODER_B\n", "export const c = 3; // MARKER_CODER_NEW\n"];
const [OLD_TEST, KEPT_TEST, NEW_TEST, EXTRA_TEST] = ["// MARKER_OLD\n", "// MARKER_KEPT\n", "// MARKER_NEW\n", "// MARKER_EXTRA\n"].map((m) => `import { it, expect } from 'vitest'; ${m}`);
const card = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const sha = (t) => createHash("sha256").update(t).digest("hex");
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } });
const put = (p, t) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), t); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const worktrees = () => git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));
const manifest = () => { const f = join(repo, ".karajan/harness/test-contract/HU-7.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
const makeDeps = (agent) => ({ resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), createAgent: vi.fn(() => agent), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn(), takeCard: vi.fn() });
const writer = (files, prompts = []) => ({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); Object.entries(files).forEach(([p, t]) => put(p, t)); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) });
const failReport = (args, cwd, paths) => writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) }));
const dirtyTree = () => {
  put("tests/s.test.js", OLD_TEST); put("tests/kept.test.js", KEPT_TEST); put("src/a.js", CODER_A); put("src/coder.js", CODER_NEW);
  git("add", "tests/s.test.js", "tests/kept.test.js", "src/a.js", "src/coder.js"); put("src/b.js", CODER_B);
  put(".karajan/harness/test-contract/HU-7.json", JSON.stringify({ card: "HU-7", tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: "tests/s.test.js", sha256: sha(OLD_TEST) }, { path: "tests/kept.test.js", sha256: sha(KEPT_TEST) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
};
const rejectStaged = (issues) => saveVerdict(repo, git("diff", "--cached"), { verdict: "rejected", reviewer: "codex", issues, unanchored: [] });
const coderSnapshot = () => [readFileSync(join(repo, "src/a.js"), "utf8"), readFileSync(join(repo, "src/b.js"), "utf8"), readFileSync(join(repo, "src/coder.js"), "utf8")];
const retry = (d, extra = {}) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, ...extra }, deps: d });

beforeEach(() => {
  [repo, extraDir, logger] = [mkdtempSync(join(tmpdir(), "kj-test-retry-")), mkdtempSync(join(tmpdir(), "kj-test-retry-tf-")), createNoopLoggerWithContext()];
  git("init", "-q"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); put("src/a.js", HEAD_A); put("src/b.js", HEAD_B); put(".gitignore", ".karajan/\n"); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("kj test --retry (HU-5466)", () => {
  it("registers --retry and --task-file on kj test", () => {
    const program = new Command(); registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const opts = program.commands.find((c) => c.name() === "test").options.map((o) => o.long);
    expect(opts).toContain("--retry"); expect(opts).toContain("--task-file");
  });

  it("works on a dirty tree, sends only contract-file review findings, red-checks in a throwaway HEAD worktree, re-records the contract and cleans up", async () => {
    dirtyTree();
    await rejectStaged([
      { id: "R-1", severity: "high", file: "tests/s.test.js", line: 1, description: "MARKER_TEST_FINDING weak assert", suggested_fix: "assert value" },
      { id: "R-2", severity: "high", file: "src/a.js", line: 1, description: "MARKER_SOURCE_FINDING missing guard", suggested_fix: "check input" },
    ]);
    const prompts = []; const d = makeDeps(writer({ "tests/s.test.js": NEW_TEST, "tests/sub/extra.test.js": EXTRA_TEST }, prompts)); let seen;
    d.runTestFiles.mockImplementation(({ args, cwd }) => {
      seen = { cwd, real: realpathSync(cwd), hasGit: existsSync(join(cwd, ".git")), wt: worktrees().length, a: readFileSync(join(cwd, "src/a.js"), "utf8"), b: readFileSync(join(cwd, "src/b.js"), "utf8"), coderNew: existsSync(join(cwd, "src/coder.js")), s: readFileSync(join(cwd, "tests/s.test.js"), "utf8"), k: readFileSync(join(cwd, "tests/kept.test.js"), "utf8"), e: readFileSync(join(cwd, "tests/sub/extra.test.js"), "utf8") };
      failReport(args, cwd, ["tests/s.test.js", "tests/kept.test.js", "tests/sub/extra.test.js"]);
      return { exitCode: 1, output: "" };
    });
    expect(await retry(d)).toMatchObject({ ok: true, card: "HU-7", red: "verified" });
    expect(prompts[0]).toContain("MARKER_TEST_FINDING"); expect(prompts[0]).not.toContain("MARKER_SOURCE_FINDING");
    expect(seen.real).not.toBe(realpathSync(repo));
    expect([seen.hasGit, seen.wt, seen.a, seen.b, seen.coderNew, seen.s, seen.k, seen.e]).toEqual([true, 2, HEAD_A, HEAD_B, false, NEW_TEST, KEPT_TEST, EXTRA_TEST]);
    expect(manifest().files.toSorted((x, y) => x.path.localeCompare(y.path))).toEqual([{ path: "tests/kept.test.js", sha256: sha(KEPT_TEST) }, { path: "tests/s.test.js", sha256: sha(NEW_TEST) }, { path: "tests/sub/extra.test.js", sha256: sha(EXTRA_TEST) }]);
    expect([existsSync(seen.cwd), worktrees().length]).toEqual([false, 1]);
    expect(coderSnapshot()).toEqual([CODER_A, CODER_B, CODER_NEW]);
  });

  it("accepts --task-file with findings on a dirty tree without a staged review verdict", async () => {
    dirtyTree(); const taskFile = join(extraDir, "findings.md"); writeFileSync(taskFile, "MARKER_TASK_FINDING: tighten assertion\n");
    const prompts = []; const d = makeDeps(writer({ "tests/s.test.js": NEW_TEST }, prompts));
    d.runTestFiles.mockImplementation(({ args, cwd }) => { failReport(args, cwd, ["tests/s.test.js", "tests/kept.test.js"]); return { exitCode: 1, output: "" }; });
    expect(await retry(d, { taskFile })).toMatchObject({ ok: true, red: "verified" });
    expect(prompts[0]).toContain("MARKER_TASK_FINDING: tighten assertion");
    expect(manifest().files.find((f) => f.path === "tests/s.test.js")?.sha256).toBe(sha(NEW_TEST));
    expect(coderSnapshot()).toEqual([CODER_A, CODER_B, CODER_NEW]);
  });

  it("refuses retry without contract-file review findings or when the tester touches a non-test file", async () => {
    dirtyTree();
    const d1 = makeDeps(writer({ "tests/s.test.js": NEW_TEST }));
    const r1 = await retry(d1).catch((err) => ({ ok: false, error: err.message }));
    expect([r1.ok, d1.createAgent.mock.calls.length]).toEqual([false, 0]); expect(r1.error).not.toMatch(/clean tree/i);
    await rejectStaged([{ id: "R-2", severity: "high", file: "src/a.js", line: 1, description: "MARKER_SOURCE_ONLY", suggested_fix: "guard" }]);
    const d2 = makeDeps(writer({ "tests/s.test.js": NEW_TEST }));
    const r2 = await retry(d2).catch((err) => ({ ok: false, error: err.message }));
    expect([r2.ok, d2.createAgent.mock.calls.length]).toEqual([false, 0]); expect(r2.error).not.toMatch(/clean tree/i);
    await rejectStaged([{ id: "R-1", severity: "high", file: "tests/s.test.js", line: 1, description: "MARKER_TEST_FINDING", suggested_fix: "fix" }]);
    const d3 = makeDeps(writer({ "tests/s.test.js": NEW_TEST, "src/a.js": "export const a = 99;\n" }));
    const r3 = await retry(d3);
    expect([r3.ok, d3.runTestFiles.mock.calls.length]).toEqual([false, 0]); expect(r3.error).toContain("src/a.js");
    expect(manifest()?.files?.find((f) => f.path === "tests/s.test.js")?.sha256).not.toBe(sha(NEW_TEST));
  });

  it("refuses green retried tests in the HEAD copy and always removes the temporary worktree on failure or throw while keeping coder changes", async () => {
    dirtyTree(); await rejectStaged([{ id: "R-1", severity: "high", file: "tests/s.test.js", line: 1, description: "MARKER_TEST_FINDING", suggested_fix: "fix" }]);
    let greenCwd, boomCwd;
    const d1 = makeDeps(writer({ "tests/s.test.js": NEW_TEST })); d1.runTestFiles.mockImplementation(({ cwd }) => { greenCwd = cwd; return { exitCode: 0, output: "ok\n" }; });
    const r1 = await retry(d1);
    expect([r1.ok, process.exitCode]).toEqual([false, 1]); expect(r1.error).toMatch(/already pass/);
    expect([Boolean(greenCwd), existsSync(greenCwd), worktrees().length]).toEqual([true, false, 1]);
    expect(manifest()?.files?.find((f) => f.path === "tests/s.test.js")?.sha256).not.toBe(sha(NEW_TEST));
    expect(coderSnapshot()).toEqual([CODER_A, CODER_B, CODER_NEW]);
    dirtyTree(); await rejectStaged([{ id: "R-1", severity: "high", file: "tests/s.test.js", line: 1, description: "MARKER_TEST_FINDING", suggested_fix: "fix" }]);
    const d2 = makeDeps(writer({ "tests/s.test.js": NEW_TEST })); d2.runTestFiles.mockImplementation(({ cwd }) => { boomCwd = cwd; throw new Error("runner boom"); });
    await expect(retry(d2)).rejects.toThrow("runner boom");
    expect([Boolean(boomCwd), existsSync(boomCwd), worktrees().length]).toEqual([true, false, 1]);
    expect(coderSnapshot()).toEqual([CODER_A, CODER_B, CODER_NEW]);
  });
});
