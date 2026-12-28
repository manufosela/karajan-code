// HU-6024: retry checks red in place only while the tree contains tests alone.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { assertStep } from "../../src/hu/step-gate.js";

let repo, exitBefore;
const TEST = "tests/keep.test.js", DROP = "tests/drop.test.js", CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const OLD = "// MARKER_OLD\n", NEW = "// MARKER_NEW\n", SOURCE = "src/app.js";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path, root = repo) => readFileSync(join(root, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const config = () => ({ projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } });
const retry = (deps, flags = {}) => testAuthorCommand({ config: config(), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, flags: { card: "HU-7", retry: true, taskFile: join(repo, ".karajan/findings.md"), ...flags }, deps });
const deps = ({ drop = false, mutate = false } = {}) => ({
  resolveCardContext: async () => ({ huId: "HU-7", title: "retry", acceptanceTests: [{ content: "Then red" }] }),
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
  createAgent: () => ({ runTask: async () => { put(TEST, NEW); if (drop) rmSync(join(repo, DROP)); return { ok: true, provider: "agy" }; } }),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const observed = { cwd, source: read(SOURCE, cwd), dropped: existsSync(join(cwd, DROP)) };
    if (mutate) writeFileSync(join(cwd, TEST), "// MARKER_MUTATED\n");
    writeFileSync(args.find((arg) => arg.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: args.filter((arg) => arg.endsWith(".test.js")).map((path) => ({ name: join(cwd, path), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) }));
    return Object.assign({ exitCode: 1, output: "" }, { observed });
  }),
});

beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-retry-in-place-"));
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("package.json", JSON.stringify({ workspaces: ["packages/*"], devDependencies: { vitest: "^4" } }));
  put("packages/tool/package.json", JSON.stringify({ name: "tool", bin: { tool: "cli.js" } }));
  put("packages/tool/cli.js", "// MARKER_EXECUTABLE\n");
  put(SOURCE, "// MARKER_BASE\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  symlinkSync("../packages/tool", join(repo, "node_modules/tool"));
  put(TEST, OLD); put(DROP, OLD); put(".karajan/findings.md", "MARKER_FINDING\n");
  put(CONTRACT, JSON.stringify({ card: "HU-7", files: [TEST, DROP].map((path) => ({ path, sha256: sha(OLD) })), red: "unverified" }));
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

it("verifies assertion red in the original monorepo and makes code legal when only tests changed", async () => {
  const d = deps();
  const result = await retry(d);
  const gate = await assertStep({ projectDir: repo, cardId: "HU-7", step: "code", config: config() });
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0]?.[0].cwd).toBe(repo);
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "verified", files: expect.arrayContaining([{ path: TEST, sha256: sha(NEW) }]) });
  expect(gate.legal).toBe(true);
});

it("checks a copy of the commit when a non-test file has changed", async () => {
  // Remove the executable declaration so the copy can run, and commit that fixture change first.
  put("packages/tool/package.json", JSON.stringify({ name: "tool" })); git("add", "packages/tool/package.json"); git("commit", "-qm", "no executable");
  put(SOURCE, "// MARKER_CODER\n");
  const d = deps();
  const result = await retry(d);
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(d.runTestFiles.mock.calls[0]?.[0].cwd).not.toBe(repo);
  expect(d.runTestFiles.mock.results[0].value.observed.source).toBe("// MARKER_BASE\n");
  expect(read(SOURCE)).toBe("// MARKER_CODER\n");
});

it("keeps the existing contract when the in-place test run changes a file", async () => {
  const before = read(CONTRACT), d = deps({ mutate: true });
  const result = await retry(d);
  expect(d.runTestFiles.mock.calls[0]?.[0].cwd).toBe(repo);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("tests changed files while running") });
  expect(read(CONTRACT)).toBe(before);
});

it("checks red in place with --drop and excludes the deleted test", async () => {
  const d = deps({ drop: true });
  const result = await retry(d, { drop: DROP });
  expect(result).toMatchObject({ ok: true, red: "verified", files: [{ path: TEST, sha256: sha(NEW) }] });
  expect(d.runTestFiles.mock.calls[0]?.[0].cwd).toBe(repo);
  expect(d.runTestFiles.mock.results[0].value.observed.dropped).toBe(false);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: TEST, sha256: sha(NEW) }]);
});
