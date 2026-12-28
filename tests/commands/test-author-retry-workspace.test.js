// HU-5481: in a monorepo, kj test --retry resolves workspace packages inside the temporary HEAD copy, never to the coder's working tree.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, extraDir, logger, exitBefore;
const [CARD_ID, TEST, CONTRACT] = ["HU-7", "packages/app/tests/app.test.js", ".karajan/harness/test-contract/HU-7.json"];
const [OLD_TEST, NEW_TEST] = ["// MARKER_OLD\n", "// MARKER_NEW\n"].map((m) => `import { it, expect } from 'vitest'; ${m}`);
const [HEAD_CORE, CODER_CORE] = ['module.exports = { value: "MARKER_HEAD_CORE" };\n', 'module.exports = { value: "MARKER_CODER_CORE" };\n'];
const [HEAD_UTIL, CODER_UTIL] = ['module.exports = { value: "MARKER_HEAD_UTIL" };\n', 'module.exports = { value: "MARKER_CODER_UTIL" };\n'];
const [EXT_SCOPED, EXT_TOP, CODER_DRAFT] = ['module.exports = { value: "MARKER_EXT_SCOPED" };\n', 'module.exports = { value: "MARKER_EXT_TOP" };\n', 'module.exports = { value: "MARKER_CODER_DRAFT" };\n'];
const card = { huId: CARD_ID, title: "workspace red check", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then workspace resolves to HEAD" }] };
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const pkg = (dir, name, body) => { put(`${dir}/package.json`, JSON.stringify({ name, main: "index.js" })); if (body) put(`${dir}/index.js`, body); };
const read = (path, dir = repo) => readFileSync(join(dir, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const worktrees = () => git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));
const failReport = (args, cwd) => writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red against HEAD"] }] }] }));
const makeDeps = (nextTest = NEW_TEST) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn(), takeCard: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, nextTest); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
});
const retry = (deps) => testAuthorCommand({ config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } }, logger, flags: { card: CARD_ID, retry: true, taskFile: join(extraDir, "findings.md") }, deps });

beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, extraDir, logger] = [mkdtempSync(join(tmpdir(), "kj-test-retry-ws-")), mkdtempSync(join(tmpdir(), "kj-test-retry-ws-ext-")), createNoopLoggerWithContext()];
  git("init", "-q"); put("package.json", JSON.stringify({ workspaces: ["packages/*"], devDependencies: { vitest: "^4" } })); put(".gitignore", "node_modules/\n.karajan/\n");
  pkg("packages/core", "@acme/core", HEAD_CORE); pkg("packages/util", "util-pkg", HEAD_UTIL); pkg("packages/app", "@acme/app");
  git("add", "-A"); git("commit", "-qm", "init monorepo"); git("checkout", "-qb", "work");
  pkg("node_modules/@acme/ext", "@acme/ext", EXT_SCOPED); pkg("node_modules/ext-dep", "ext-dep", EXT_TOP);
  mkdirSync(join(repo, "node_modules/.bin"), { recursive: true }); symlinkSync("../ext-dep/index.js", join(repo, "node_modules/.bin/vitest"));
  symlinkSync("../../packages/core", join(repo, "node_modules/@acme/core")); symlinkSync(join(repo, "packages/util"), join(repo, "node_modules/util-pkg"));
  symlinkSync("does-not-exist", join(repo, "node_modules/dangling")); symlinkSync(extraDir, join(repo, "node_modules/outside"));
  put("packages/core/index.js", CODER_CORE); git("add", "packages/core/index.js"); put("packages/util/index.js", CODER_UTIL);
  put(TEST, OLD_TEST); put(CONTRACT, JSON.stringify({ card: CARD_ID, files: [{ path: TEST, sha256: sha(OLD_TEST) }], red: "verified" }));
  writeFileSync(join(extraDir, "findings.md"), "MARKER_TEST_FINDING: tighten workspace test\n");
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("kj test --retry workspace resolution in HEAD copy (HU-5481)", () => {
  it("resolves scoped and unscoped workspace packages to HEAD when they have uncommitted changes, keeping third-party deps and coder edits intact", async () => {
    const coderTreeCore = createRequire(join(repo, TEST))("@acme/core").value;
    const d = makeDeps(); let seen = null;
    d.runTestFiles.mockImplementation(({ args, cwd }) => {
      const req = createRequire(join(cwd, TEST)); const coreVal = req("@acme/core").value;
      seen = { cwd, cwdReal: realpathSync(cwd), corePath: realpathSync(req.resolve("@acme/core")), utilPath: realpathSync(req.resolve("util-pkg")), coreVal, utilVal: req("util-pkg").value, extScoped: req("@acme/ext").value, extTop: req("ext-dep").value, hasBin: existsSync(join(cwd, "node_modules/.bin/vitest")) };
      if (coreVal === "MARKER_CODER_CORE") return { exitCode: 0, output: "falsely green against coder tree\n" };
      failReport(args, cwd); return { exitCode: 1, output: "" };
    });
    expect(coderTreeCore).toBe("MARKER_CODER_CORE");
    expect(await retry(d)).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(d.runTestFiles).toHaveBeenCalledTimes(1);
    expect([seen.corePath, seen.utilPath]).toEqual([join(seen.cwdReal, "packages", "core", "index.js"), join(seen.cwdReal, "packages", "util", "index.js")]);
    expect(seen.corePath.startsWith(realpathSync(repo))).toBe(false);
    expect([seen.coreVal, seen.utilVal, seen.extScoped, seen.extTop, seen.hasBin]).toEqual(["MARKER_HEAD_CORE", "MARKER_HEAD_UTIL", "MARKER_EXT_SCOPED", "MARKER_EXT_TOP", true]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect([existsSync(seen.cwd), worktrees().length]).toEqual([false, 1]);
    expect([read("packages/core/index.js"), read("packages/util/index.js")]).toEqual([CODER_CORE, CODER_UTIL]);
    expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: TEST, sha256: sha(NEW_TEST) }]);
  });

  it("never resolves an uncommitted workspace package absent from HEAD to the coder's working tree", async () => {
    pkg("packages/draft", "@acme/draft", CODER_DRAFT); symlinkSync("../../packages/draft", join(repo, "node_modules/@acme/draft"));
    const d = makeDeps(); let seen = null;
    d.runTestFiles.mockImplementation(({ args, cwd }) => {
      let draftResolved = null; let draftError = "";
      try { draftResolved = realpathSync(createRequire(join(cwd, "package.json")).resolve("@acme/draft")); } catch (err) { draftError = err.message; }
      seen = { draftExists: existsSync(join(cwd, "node_modules/@acme/draft")), draftResolved, draftError };
      failReport(args, cwd); return { exitCode: 1, output: "" };
    });
    expect(await retry(d)).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(seen).toMatchObject({ draftExists: false, draftResolved: null });
    expect(seen.draftError).toMatch(/Cannot find module|ENOENT/);
    expect(read("packages/draft/index.js")).toBe(CODER_DRAFT);
  });

  it("refuses green retried tests in a monorepo and catches writes through workspace links without touching the coder's tree", async () => {
    const d1 = makeDeps(); let greenCwd = null;
    d1.runTestFiles.mockImplementation(({ cwd }) => { greenCwd = cwd; return { exitCode: 0, output: "ok\n" }; });
    const r1 = await retry(d1);
    expect([r1.ok, process.exitCode]).toEqual([false, 1]); expect(r1.error).toMatch(/already pass/);
    expect([Boolean(greenCwd), existsSync(greenCwd), worktrees().length]).toEqual([true, false, 1]);
    expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: TEST, sha256: sha(OLD_TEST) }]);
    expect(read("packages/core/index.js")).toBe(CODER_CORE);

    put(TEST, OLD_TEST); const d2 = makeDeps("// MARKER_NEW_2\n");
    d2.runTestFiles.mockImplementation(({ args, cwd }) => { writeFileSync(join(cwd, "node_modules/@acme/core/index.js"), "// MARKER_MUTATED\n"); failReport(args, cwd); return { exitCode: 1, output: "" }; });
    const r2 = await retry(d2);
    expect(r2.ok).toBe(false); expect(r2.error).toContain("packages/core/index.js");
    expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: TEST, sha256: sha(OLD_TEST) }]);
    expect(read("packages/core/index.js")).toBe(CODER_CORE);
  });
});
