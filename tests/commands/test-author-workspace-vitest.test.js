// HU-5620: kj test red check runs a workspace package test under packages/<name>/ with that package's own vitest from the package directory, while root tests keep running with the root runner.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const VITEST_BIN = resolve("node_modules/.bin/vitest");
const CARD_ID = "HU-5617";
const PKG_DIR = "packages/board-linear";
const PKG_TEST = `${PKG_DIR}/tests/credentials.test.js`;
const ROOT_TEST = "tests/root-feature.test.js";
const CONTRACT_REL = `.karajan/harness/test-contract/${CARD_ID}.json`;

const ROOT_CONFIG = 'export default { test: { exclude: ["packages/**"], env: { MARKER_SUITE_ORIGIN: "MARKER_ROOT_CONFIG" } } };\n';
const PKG_CONFIG = 'export default { test: { include: ["tests/**/*.test.js"], environment: "node", env: { MARKER_SUITE_ORIGIN: "MARKER_PKG_CONFIG" } } };\n';

const FAILING_ASSERT = 'import { expect, it } from "vitest"; it("fails", () => { expect("MARKER_ACTUAL").toBe("MARKER_EXPECTED"); });\n';
const PASSING_PKG_CFG = 'import { expect, it } from "vitest"; it("uses pkg config", () => { expect(process.env.MARKER_SUITE_ORIGIN).toBe("MARKER_PKG_CONFIG"); });\n';
const PASSING_ROOT_CFG = 'import { expect, it } from "vitest"; it("uses root config", () => { expect(process.env.MARKER_SUITE_ORIGIN).toBe("MARKER_ROOT_CONFIG"); });\n';
const MISSING_REL_MOD = 'import { expect, it } from "vitest"; import { readCredentials } from "../src/credentials.js"; it("reads", () => { expect(readCredentials()).toBe("MARKER_CREDS"); });\n';
const HOOK_ERROR_TEST = 'import { beforeEach, expect, it } from "vitest"; beforeEach(() => { throw new Error("MARKER_HOOK_BOOM"); }); it("x", () => { expect(1).toBe(1); });\n';
const SYNTAX_ERROR_TEST = 'import { expect, it } from "vitest"; const broken = (((;\n';
const THROWING_IMPORT_TEST = 'import { expect, it } from "vitest"; import "../src/throws.js"; it("x", () => { expect(1).toBe(1); });\n';

const card = { huId: CARD_ID, title: "workspace package vitest", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then workspace package tests run with the package vitest" }] };

let repo, extraDir, logger, exitBefore;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (p, t) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), t); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const realVitest = ({ command, args, cwd, env }) => {
  const isNpxVitest = command === "npx" && args[0] === "vitest";
  const run = isNpxVitest
    ? spawnSync(VITEST_BIN, args.slice(1), { cwd, env: { ...process.env, ...env }, encoding: "utf8" })
    : basename(command) === "vitest"
      ? spawnSync(VITEST_BIN, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" })
      : spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
  return { exitCode: run.status, errorCode: run.error?.code, output: `${run.stdout ?? ""}${run.stderr ?? ""}` };
};
const makeDeps = (files) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), runTestFiles: vi.fn(realVitest),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { Object.entries(files).forEach(([p, t]) => put(p, t)); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
});
const runKjTest = (deps, flags = {}) => testAuthorCommand({
  config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } },
  logger, flags: { card: CARD_ID, ...flags }, deps,
});

beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, extraDir, logger] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-test-ws-vitest-"))), realpathSync(mkdtempSync(join(tmpdir(), "kj-test-ws-vitest-ext-"))), createNoopLoggerWithContext()];
  git("init", "-q");
  put("package.json", JSON.stringify({ type: "module", workspaces: ["packages/*"], devDependencies: { vitest: "^4" } }));
  put("vitest.config.js", ROOT_CONFIG);
  put(".gitignore", "node_modules/\n.karajan/\n");
  put(`${PKG_DIR}/package.json`, JSON.stringify({ name: "@karajan-family/board-linear", type: "module", scripts: { test: "vitest run" } }));
  put(`${PKG_DIR}/vitest.config.js`, PKG_CONFIG);
  put(`${PKG_DIR}/src/throws.js`, 'throw new Error("MARKER_PKG_IMPORT_BOOM");\n');
  git("add", "-A");
  git("commit", "-qm", "init monorepo"); git("checkout", "-qb", "work");
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("kj test red check in workspace packages with own vitest (HU-5620)", () => {
  it("runs packages/board-linear/tests/credentials.test.js from the package directory with its own vitest even when root excludes packages/**", async () => {
    const d = makeDeps({ [PKG_TEST]: FAILING_ASSERT });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledTimes(1);
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, PKG_DIR));
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8"))).toMatchObject({
      card: CARD_ID, red: "verified", files: [{ path: PKG_TEST, sha256: sha(FAILING_ASSERT) }],
    });
  });

  it("verifies red when a workspace package test statically imports a relative module not written yet", async () => {
    const d = makeDeps({ [PKG_TEST]: MISSING_REL_MOD });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, PKG_DIR));
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files).toEqual([{ path: PKG_TEST, sha256: sha(MISSING_REL_MOD) }]);
  });

  it("runs a workspace package that declares its own vitest.config.js without a package test script or local vitest dep", async () => {
    put("packages/atril/package.json", JSON.stringify({ name: "@karajan-family/atril", type: "module" }));
    put("packages/atril/vitest.config.js", PKG_CONFIG);
    git("add", "-A"); git("commit", "-qm", "add atril"); git("branch", "-f", "main", "HEAD");
    const testPath = "packages/atril/tests/catalog.test.js";
    const d = makeDeps({ [testPath]: FAILING_ASSERT });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, "packages/atril"));
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files).toEqual([{ path: testPath, sha256: sha(FAILING_ASSERT) }]);
  });

  it("judges a passing workspace package test (proving its own vitest.config.js ran) as green and refuses it", async () => {
    const d = makeDeps({ [PKG_TEST]: `${PASSING_PKG_CFG}it.skip("skipped", () => {});\n` });
    const res = await runKjTest(d);
    expect([res.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(res.error).toMatch(/already pass/);
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, PKG_DIR));
  });

  it.each([
    ["syntax error", SYNTAX_ERROR_TEST],
    ["existing package module that throws on import", THROWING_IMPORT_TEST],
  ])("refuses a broken workspace package test (%s) as tests do not run and records no contract", async (_label, source) => {
    const d = makeDeps({ [PKG_TEST]: source });
    const res = await runKjTest(d);
    expect([res.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(res.error).toMatch(/^the tester's tests do not run:.*failed to run:/);
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, PKG_DIR));
  });

  it("leaves a workspace package test that only throws in a hook unverified, just as today", async () => {
    const d = makeDeps({ [PKG_TEST]: HOOK_ERROR_TEST });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "unverified" });
    expect(d.runTestFiles.mock.calls[0][0].cwd).toBe(join(repo, PKG_DIR));
  });

  it("keeps running a tester file at the root with the root runner and root vitest.config.js", async () => {
    const dFail = makeDeps({ [ROOT_TEST]: FAILING_ASSERT });
    const red = await runKjTest(dFail);
    expect(red).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(dFail.runTestFiles.mock.calls[0][0].cwd).toBe(repo);
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files).toEqual([{ path: ROOT_TEST, sha256: sha(FAILING_ASSERT) }]);

    git("clean", "-qfd");
    rmSync(join(repo, CONTRACT_REL), { force: true });
    const dPass = makeDeps({ [ROOT_TEST]: `${PASSING_ROOT_CFG}it.skip("skipped", () => {});\n` });
    const green = await runKjTest(dPass);
    expect([green.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(green.error).toMatch(/already pass/);
    expect(dPass.runTestFiles.mock.calls[0][0].cwd).toBe(repo);
  });

  it("runs root and workspace package files from their respective directories when a card writes both, and refuses if either passes", async () => {
    const dBothRed = makeDeps({ [ROOT_TEST]: FAILING_ASSERT, [PKG_TEST]: FAILING_ASSERT });
    const red = await runKjTest(dBothRed);
    expect(red).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(dBothRed.runTestFiles.mock.calls.map(([c]) => c.cwd).toSorted()).toEqual([repo, join(repo, PKG_DIR)].toSorted());
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files.map((f) => f.path).toSorted()).toEqual([PKG_TEST, ROOT_TEST].toSorted());

    git("clean", "-qfd");
    rmSync(join(repo, CONTRACT_REL), { force: true });
    const dMixedGreen = makeDeps({ [ROOT_TEST]: FAILING_ASSERT, [PKG_TEST]: PASSING_PKG_CFG });
    const green = await runKjTest(dMixedGreen);
    expect([green.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(green.error).toMatch(/already pass/);
  });

  it("runs kj test --retry for a workspace package test from the temporary HEAD copy's package directory, not the coder's tree", async () => {
    put(`${PKG_DIR}/src/credentials.js`, 'export const readCredentials = () => "MARKER_HEAD_OLD";\n');
    git("add", "-A"); git("commit", "-qm", "head credentials"); git("branch", "-f", "main", "HEAD");
    const testV1 = 'import { expect, it } from "vitest"; import { readCredentials } from "../src/credentials.js"; it("reads", () => { expect(readCredentials()).toBe("MARKER_CODER_NEW"); });\n';
    const testV2 = 'import { expect, it } from "vitest"; import { readCredentials } from "../src/credentials.js"; it("reads v2", () => { expect(readCredentials()).toBe("MARKER_CODER_NEW"); });\n';
    put(`${PKG_DIR}/src/credentials.js`, 'export const readCredentials = () => "MARKER_CODER_NEW";\n');
    put(PKG_TEST, testV1);
    put(CONTRACT_REL, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: PKG_TEST, sha256: sha(testV1) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
    const taskFile = join(extraDir, "findings.md");
    writeFileSync(taskFile, "MARKER_RETRY_FINDING: refine assertion\n");

    const d = makeDeps({ [PKG_TEST]: testV2 });
    const res = await runKjTest(d, { retry: true, taskFile });
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    const ranCwd = d.runTestFiles.mock.calls[0]?.[0]?.cwd ?? "";
    expect(ranCwd.endsWith(`/${PKG_DIR}`)).toBe(true);
    expect(ranCwd.startsWith(repo)).toBe(false);
    expect(readFileSync(join(repo, `${PKG_DIR}/src/credentials.js`), "utf8")).toContain("MARKER_CODER_NEW");
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files).toEqual([{ path: PKG_TEST, sha256: sha(testV2) }]);
  });
});

const NODE_DIR = "packages/node-runner";
const NODE_TEST = `${NODE_DIR}/tests/feature.test.js`;
const FALLBACK_DIR = "packages/root-runner";
const FALLBACK_TEST = `${FALLBACK_DIR}/tests/feature.test.js`;
const NODE_FAILING = 'import { test } from "node:test"; import assert from "node:assert/strict"; test("fails", () => assert.equal("MARKER_ACTUAL", "MARKER_EXPECTED"));\n';

describe("kj test red check with workspace node:test (HU-6060)", () => {
  beforeEach(() => {
    put(`${NODE_DIR}/package.json`, JSON.stringify({ name: "node-runner", type: "module", scripts: { test: "node --test" } }));
    put(`${FALLBACK_DIR}/package.json`, JSON.stringify({ name: "root-runner", type: "module" }));
    git("add", "-A");
    git("commit", "-qm", "add workspace packages"); git("branch", "-f", "main", "HEAD");
  });

  it("runs a node:test package from its own directory even when the root uses vitest", async () => {
    const d = makeDeps({ [NODE_TEST]: NODE_FAILING });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledTimes(1);
    expect(d.runTestFiles.mock.calls[0][0]).toMatchObject({ command: "node", cwd: join(repo, NODE_DIR) });
    expect(d.runTestFiles.mock.calls[0][0].args).toContain("--test");
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files).toEqual([{ path: NODE_TEST, sha256: sha(NODE_FAILING) }]);
  });

  it("runs each package's files with its own runner in a mixed delivery", async () => {
    const d = makeDeps({ [NODE_TEST]: NODE_FAILING, [PKG_TEST]: FAILING_ASSERT });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledTimes(2);
    const runs = d.runTestFiles.mock.calls.map(([run]) => run);
    expect(runs.find((run) => run.cwd === join(repo, NODE_DIR))).toMatchObject({ command: "node" });
    expect(runs.find((run) => run.cwd === join(repo, PKG_DIR))).toMatchObject({ command: "npx", args: expect.arrayContaining(["vitest"]) });
    expect(JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8")).files.map((file) => file.path).toSorted()).toEqual([NODE_TEST, PKG_TEST].toSorted());
  });

  it("keeps the root runner for a package without its own runner", async () => {
    put("vitest.config.js", 'export default { test: { env: { MARKER_SUITE_ORIGIN: "MARKER_ROOT_CONFIG" } } };\n');
    git("add", "-A");
    git("commit", "-qm", "include fallback package in root config"); git("branch", "-f", "main", "HEAD");
    const d = makeDeps({ [FALLBACK_TEST]: FAILING_ASSERT });
    const res = await runKjTest(d);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledTimes(1);
    expect(d.runTestFiles.mock.calls[0][0]).toMatchObject({ command: "npx", cwd: repo, args: expect.arrayContaining(["vitest"]) });
  });
});
