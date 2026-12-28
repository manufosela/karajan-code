// HU-6041: a retry verifies the new work without demanding red from committed contract tests.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, exitBefore;
const OLD = "tests/old.test.js", NEW = "tests/new.test.js", SOURCE = "src/app.js";
const CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const PASS = "// MARKER_PASS\n", PASS_SKIP = "// MARKER_PASS\nit.skip('skipped', () => {});\n", CHANGED = "// MARKER_CHANGED\n", FAIL = "// MARKER_FAIL\n";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path, root = repo) => readFileSync(join(root, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const contract = (files) => put(CONTRACT, JSON.stringify({ card: "HU-7", files: files.map(([path, text]) => ({ path, sha256: sha(text) })), red: "unverified" }));
const run = (writes, retry = true) => {
  const observations = [];
  const deps = {
    resolveCardContext: async () => ({ huId: "HU-7", title: "retry", acceptanceTests: [{ content: "Then red" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
    createAgent: () => ({ runTask: async () => { for (const [path, text] of writes) put(path, text); return { ok: true, provider: "agy" }; } }),
    runTestFiles: ({ args, cwd }) => {
      const files = args.filter((arg) => arg.endsWith(".test.js"));
      observations.push({ cwd, source: read(SOURCE, cwd), files });
      const results = files.map((path) => {
        const failed = read(path, cwd).includes("MARKER_FAIL");
        const skipped = !failed && read(path, cwd).includes("it.skip");
        const assertionResults = failed
          ? [{ status: "failed", failureMessages: ["AssertionError: red"] }]
          : skipped ? [{ status: "passed" }, { status: "skipped" }] : [{ status: "passed" }];
        return { name: join(cwd, path), status: failed ? "failed" : "passed", assertionResults };
      });
      writeFileSync(args.find((arg) => arg.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: results }));
      return { exitCode: results.some((result) => result.status === "failed") ? 1 : 0, output: "" };
    },
  };
  return testAuthorCommand({ config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } }, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, flags: { card: "HU-7", ...(retry ? { retry: true, taskFile: join(repo, ".karajan/findings.md") } : {}) }, deps }).then((result) => ({ result, observations }));
};
beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-retry-committed-red-"));
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SOURCE, "// MARKER_BASE\n"); put(OLD, PASS);
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "work");
  put(".karajan/findings.md", "MARKER_FINDING\n"); contract([[OLD, PASS]]);
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

it("records a new failing file alongside the passing committed contract file", async () => {
  const { result } = await run([[NEW, FAIL]]);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "verified", files: expect.arrayContaining([{ path: OLD, sha256: sha(PASS) }, { path: NEW, sha256: sha(FAIL) }]) });
  expect(JSON.parse(read(CONTRACT)).files).toHaveLength(2);
});
it("records the new hash when the tester also changes the passing committed file", async () => {
  const { result } = await run([[OLD, CHANGED], [NEW, FAIL]]);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(JSON.parse(read(CONTRACT)).files).toEqual(expect.arrayContaining([{ path: OLD, sha256: sha(CHANGED) }, { path: NEW, sha256: sha(FAIL) }]));
  expect(JSON.parse(read(CONTRACT)).files).toHaveLength(2);
});
it("refuses a new passing file and preserves the contract bytes", async () => {
  const before = read(CONTRACT), { result } = await run([[NEW, PASS]]);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining(NEW) });
  expect(read(CONTRACT)).toBe(before);
});
it("refuses a changed committed file that still passes and preserves the contract bytes", async () => {
  const before = read(CONTRACT), { result } = await run([[OLD, CHANGED]]);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining(OLD) });
  expect(read(CONTRACT)).toBe(before);
});
it("verifies a changed committed file that now fails", async () => {
  const { result } = await run([[OLD, FAIL]]);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "verified", files: [{ path: OLD, sha256: sha(FAIL) }] });
});
it("still refuses a passing contract file when neither test file is committed", async () => {
  git("rm", "-q", OLD); git("commit", "-qm", "remove test");
  put(OLD, PASS); contract([[OLD, PASS]]);
  const before = read(CONTRACT), { result } = await run([[NEW, FAIL]]);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining(OLD) });
  expect(read(CONTRACT)).toBe(before);
});
it("still refuses a passing file on the first run", async () => {
  rmSync(join(repo, CONTRACT));
  const { result } = await run([[NEW, PASS_SKIP]], false);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("already pass") });
  expect(existsSync(join(repo, CONTRACT))).toBe(false);
});
it("checks red in a copy of the commit when source is dirty", async () => {
  put(SOURCE, "// MARKER_DIRTY\n");
  const { result, observations } = await run([[NEW, FAIL]]);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(JSON.parse(read(CONTRACT)).files).toEqual(expect.arrayContaining([{ path: OLD, sha256: sha(PASS) }, { path: NEW, sha256: sha(FAIL) }]));
  expect(observations[0]).toMatchObject({ cwd: expect.not.stringMatching(`^${repo}$`), source: "// MARKER_BASE\n" });
  expect(read(SOURCE)).toBe("// MARKER_DIRTY\n");
});
