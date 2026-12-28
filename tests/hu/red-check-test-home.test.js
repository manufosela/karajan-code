// HU-5620: a tester file under a workspace package with its own vitest runs from that package; any other file keeps the root runner.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { testHome, vitestRunner } from "../../src/test/red-check.js";

const tree = (pkgs, files = []) => ({ pkgAt: (dir) => pkgs[dir] ?? null, has: (path) => files.includes(path) });

describe("testHome (HU-5620)", () => {
  it("is the nearest package directory when that package has a vitest dependency", () => {
    expect(testHome("packages/a/tests/x.test.js", tree({ "packages/a": { devDependencies: { vitest: "^4" } } }))).toBe("packages/a");
  });

  it("keeps the root when the package's only vitest is in its test script, with no vitest dependency or config", () => {
    const home = (test) => testHome("packages/a/tests/x.test.js", tree({ "packages/a": { scripts: { test } } }));
    expect(["vitest run", "npx vitest run", 'echo "example; vitest run" && jest'].map(home)).toEqual(["", "", ""]);
  });

  it("is the nearest package directory when it has its own vitest config", () => {
    expect(testHome("packages/a/tests/x.test.mjs", tree({ "packages/a": {} }, ["packages/a/vitest.config.mts"]))).toBe("packages/a");
  });

  it("keeps the root when the nearest package has no vitest of its own, even if an outer one does", () => {
    const pkgs = { "packages/a": { devDependencies: { vitest: "^4" } }, "packages/a/sub": { scripts: { test: "jest" } } };
    expect(testHome("packages/a/sub/tests/x.test.js", tree(pkgs))).toBe("");
  });

  it("keeps the root for a file at the root, with no package between it and the root, or that vitest does not run", () => {
    const pkgs = { "packages/a": { devDependencies: { vitest: "^4" } } };
    expect([testHome("tests/x.test.js", tree(pkgs)), testHome("lib/tests/x.test.js", tree(pkgs)), testHome("packages/a/tests/test_x.py", tree(pkgs))]).toEqual(["", "", ""]);
  });
});

describe("vitestRunner (HU-5620)", () => {
  it("runs only the given files with the JSON report", () => {
    expect(vitestRunner(["tests/x.test.js", "-y.test.js"], "/tmp/r")).toEqual({ name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/r", "tests/x.test.js", "./-y.test.js"] });
  });
});

describe("kj test red check of a workspace package test that imports a module the card creates (HU-5620)", () => {
  const [VITEST_BIN, CARD_ID, TEST] = [resolve("node_modules/.bin/vitest"), "HU-5620", "packages/a/tests/feature.test.js"];
  const importing = (specifier) => `import { expect, it } from "vitest"; import { feature } from "${specifier}"; it("x", () => expect(feature()).toBe("MARKER_FEATURE"));\n`;
  let repo, exitBefore;
  const put = (p, t) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), t); };
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const runTestFiles = vi.fn(({ args, cwd }) => { const r = spawnSync(VITEST_BIN, args.slice(1), { cwd, encoding: "utf8" }); return { exitCode: r.status, output: `${r.stdout}${r.stderr}` }; });
  const kjTest = (source, flags = {}) => testAuthorCommand({
    config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } },
    logger: createNoopLoggerWithContext(), flags: { card: CARD_ID, ...flags },
    deps: {
      resolveCardContext: async () => ({ huId: CARD_ID, title: "a feature", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then the feature works" }] }),
      assertAgentsAvailable: () => {}, resolveRagContext: async () => null, pinnedCommands: async () => ({}), takeCard: () => {}, runTestFiles,
      createAgent: () => ({ runTask: async () => { put(TEST, source); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; } }),
    },
  });
  beforeEach(() => {
    [repo, exitBefore] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-red-home-"))), process.exitCode];
    runTestFiles.mockClear();
    git("init", "-q");
    put("package.json", JSON.stringify({ type: "module", workspaces: ["packages/*"], devDependencies: { vitest: "^4" } }));
    put("vitest.config.js", 'export default { test: { exclude: ["packages/**"] } };\n');
    put(".gitignore", "node_modules/\n.karajan/\n");
    put("packages/a/package.json", JSON.stringify({ name: "a", type: "module" }));
    put("packages/a/vitest.config.js", "export default { test: {} };\n");
    put("packages/b/package.json", JSON.stringify({ name: "b", type: "module" }));
    git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  });
  afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

  it("is red, not a test that does not run, when it imports a sibling package's module not written yet", async () => {
    expect(await kjTest(importing("../../b/src/new-feature.js"))).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(runTestFiles.mock.calls.map(([run]) => run.cwd)).toEqual([join(repo, "packages/a")]);
  });

  it("is red on a retry too, run in the copy of HEAD, which lacks the module the coder already wrote", async () => {
    const first = importing("../../b/src/new-feature.js");
    put(TEST, first); put("packages/b/src/new-feature.js", 'export const feature = () => "MARKER_FEATURE";\n');
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, files: [{ path: TEST, sha256: createHash("sha256").update(first).digest("hex") }], red: "verified" }));
    put(".karajan/findings.md", "MARKER_FINDING: also cover the empty case\n");
    expect(await kjTest(`${first}// MARKER_RETRY\n`, { retry: true, taskFile: join(repo, ".karajan/findings.md") })).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(runTestFiles.mock.calls.map(([run]) => [run.cwd.startsWith(repo), run.cwd.endsWith("/packages/a")])).toEqual([[false, true]]);
  });

  it("still refuses it as tests that do not run when the missing module is outside the repository", async () => {
    const res = await kjTest(importing("../../../../outside-hu5620.js"));
    expect([res.ok, process.exitCode]).toEqual([false, 1]);
    expect(res.error).toMatch(/^the tester's tests do not run:.*failed to run:/);
  });
});
