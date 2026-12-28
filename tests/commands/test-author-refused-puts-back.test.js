// HU-6122: a refused kj test or kj test --retry restores the tree, keeps a copy under .karajan/harness/refused-tests/<cardId>/, and warns instead of reverting when HEAD or the index changed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { readContract } from "../../src/test/contract.js";
import { changedFrom, putBackRefused, stateOf } from "../../src/test/refused-run.js";

const [CARD_ID, CONTRACT_REL, REFUSED_REL] = ["HU-6122", ".karajan/harness/test-contract/HU-6122.json", ".karajan/harness/refused-tests/HU-6122"];
const [APP_HEAD, APP_BAD] = ['export const app = () => "MARKER_HEAD";\n', 'export const app = () => "MARKER_BAD_APP";\n'];
const [CODER_MOD, CODER_NEW] = ['export const coder = "MARKER_CODER_MOD";\n', 'export const coderNew = "MARKER_CODER_NEW";\n'];
const [OLD_A, NEW_A, GOOD_A, OLD_GONE, CREATED, BAD_1, BAD_2] = ["// MARKER_OLD_A\n", "// MARKER_NEW_A\n", "// MARKER_GOOD_A\n", "// MARKER_OLD_GONE\n", "// MARKER_CREATED\n", "// MARKER_BAD_1\n", "// MARKER_BAD_2\n"];
const TEST_BASE = 'import { expect, it } from "vitest"; it("fails", () => { expect(1).toBe(2); }); // MARKER_BASE_TEST\n';
const TEST_PASS_SKIP = 'import { expect, it } from "vitest"; it("passes", () => { expect(1).toBe(1); }); it.skip("skipped", () => {}); // MARKER_PASS_SKIP\n';
const card = { huId: CARD_ID, title: "refused puts back", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then tree is restored" }] };

let repo, extraDir, logger, exitBefore;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (p, text) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), text); };
const read = (p) => readFileSync(join(repo, p), "utf8");
const existsRefused = (p) => existsSync(join(repo, p));
const linkExists = (p) => lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const warns = () => logger.warn.mock.calls.flat().join("\n");

const reportRunner = (status) => ({ args, cwd }) => {
  const idx = args.findIndex((a) => a.startsWith("--outputFile="));
  const out = args[idx].slice(13);
  if (status === "missing") { writeFileSync(out, JSON.stringify({ testResults: [] })); return { exitCode: 1, output: "" }; }
  const passed = status === "pass" || status === "pass-skipped";
  const assertions = status === "pass-skipped"
    ? [{ status: "passed" }, { status: "skipped" }]
    : [{ status: passed ? "passed" : "failed", ...(passed ? {} : { failureMessages: ["AssertionError: red"] }) }];
  const testResults = args.slice(idx + 1).map((p) => ({
    name: join(cwd, p),
    status: passed ? "passed" : "failed",
    assertionResults: assertions,
  }));
  writeFileSync(out, JSON.stringify({ testResults }));
  return { exitCode: passed ? 0 : 1, output: "" };
};

const makeDeps = (runTask, runTestFiles = reportRunner("fail")) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), runTestFiles: vi.fn(runTestFiles),
  createAgent: vi.fn(() => ({ runTask: vi.fn(runTask) })),
});

const runKjTest = (deps, flags = {}) => testAuthorCommand({
  config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } },
  logger, flags: { card: CARD_ID, ...flags }, deps,
});

const setupDirtyRetry = (files) => {
  for (const [p, text] of Object.entries(files)) put(p, text);
  put("src/app.js", CODER_MOD);
  put("src/coder-new.js", CODER_NEW);
  put(CONTRACT_REL, JSON.stringify({
    card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy",
    files: Object.entries(files).map(([path, text]) => ({ path, sha256: sha(text) })), red: "verified", at: "2026-01-01T00:00:00.000Z",
  }));
  const taskFile = join(extraDir, "findings.md");
  writeFileSync(taskFile, "MARKER_FINDING\n");
  return taskFile;
};

beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, extraDir, logger] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-refused-back-"))), realpathSync(mkdtempSync(join(tmpdir(), "kj-refused-ext-"))), createNoopLoggerWithContext()];
  git("init", "-q");
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
  put(".gitignore", "node_modules/\n.karajan/\n");
  put("src/app.js", APP_HEAD);
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});

afterEach(() => {
  process.exitCode = exitBefore;
  rmSync(repo, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
});

describe("kj test and kj test --retry refused run cleanup (HU-6122)", () => {
  it("puts back changed, created, and deleted files on a refused retry while keeping coder work and contract, so a second --retry succeeds", async () => {
    const taskFile = setupDirtyRetry({ "tests/a.test.js": OLD_A, "tests/gone.test.js": OLD_GONE });
    const contractBefore = read(CONTRACT_REL);
    const badDeps = makeDeps(async () => {
      put("tests/a.test.js", NEW_A);
      put("tests/created.test.js", CREATED);
      rmSync(join(repo, "tests/gone.test.js"));
      return { ok: true, provider: "agy" };
    }, reportRunner("pass"));

    const res1 = await runKjTest(badDeps, { retry: true, drop: ["tests/gone.test.js"], taskFile });
    expect(res1.ok).toBe(false);
    expect(res1.error).toBe("the tester's tests already pass, they encode nothing new: the run passed (tests/a.test.js, tests/created.test.js)");
    expect(read("tests/a.test.js")).toBe(OLD_A);
    expect(existsSync(join(repo, "tests/created.test.js"))).toBe(false);
    expect(read("tests/gone.test.js")).toBe(OLD_GONE);
    expect([read("src/app.js"), read("src/coder-new.js"), read(CONTRACT_REL)]).toEqual([CODER_MOD, CODER_NEW, contractBefore]);
    expect(existsRefused(`${REFUSED_REL}/tests/a.test.js.refused`)).toBe(true);
    expect(existsRefused(`${REFUSED_REL}/tests/created.test.js.refused`)).toBe(true);
    expect([read(`${REFUSED_REL}/tests/a.test.js.refused`), read(`${REFUSED_REL}/tests/created.test.js.refused`)]).toEqual([NEW_A, CREATED]);
    expect(warns()).toContain(REFUSED_REL);

    const goodDeps = makeDeps(async () => { put("tests/a.test.js", GOOD_A); return { ok: true, provider: "agy" }; }, reportRunner("fail"));
    const res2 = await runKjTest(goodDeps, { retry: true, taskFile });
    expect(res2).toMatchObject({ ok: true, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: "tests/a.test.js", sha256: sha(GOOD_A) }, { path: "tests/gone.test.js", sha256: sha(OLD_GONE) }]);
  });

  it("replaces the previous refused-tests copy on a later refused retry when the report lacks a file", async () => {
    const taskFile = setupDirtyRetry({ "tests/a.test.js": OLD_A });
    const d1 = makeDeps(async () => { put("tests/a.test.js", BAD_1); put("tests/first-bad.test.js", CREATED); return { ok: true, provider: "agy" }; }, reportRunner("missing"));
    const res1 = await runKjTest(d1, { retry: true, taskFile });
    expect(res1.ok).toBe(false);
    expect(res1.error).toMatch(/^the tester's tests do not run: .*tests\/a\.test\.js is not in the report$/);
    expect(existsRefused(`${REFUSED_REL}/tests/first-bad.test.js.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/tests/first-bad.test.js.refused`)).toBe(CREATED);

    const d2 = makeDeps(async () => { put("tests/a.test.js", BAD_2); put("tests/second-bad.test.js", CREATED); return { ok: true, provider: "agy" }; }, reportRunner("missing"));
    const res2 = await runKjTest(d2, { retry: true, taskFile });
    expect(res2.ok).toBe(false);
    expect(res2.error).toMatch(/^the tester's tests do not run: .*tests\/a\.test\.js is not in the report$/);
    expect([read("tests/a.test.js"), existsSync(join(repo, "tests/second-bad.test.js")), read("src/app.js")]).toEqual([OLD_A, false, CODER_MOD]);
    expect(existsSync(join(repo, REFUSED_REL, "tests/first-bad.test.js.refused"))).toBe(false);
    expect(existsRefused(`${REFUSED_REL}/tests/second-bad.test.js.refused`)).toBe(true);
    expect(existsRefused(`${REFUSED_REL}/tests/a.test.js.refused`)).toBe(true);
    expect([read(`${REFUSED_REL}/tests/second-bad.test.js.refused`), read(`${REFUSED_REL}/tests/a.test.js.refused`)]).toEqual([CREATED, BAD_2]);
  });

  it("restores a clean tree and allows a second kj test after a refused first run (touched source or missing report)", async () => {
    const resSrc = await runKjTest(makeDeps(async () => { put("tests/s.test.js", TEST_BASE); put("src/app.js", APP_BAD); return { ok: true, provider: "agy" }; }));
    expect([resSrc.ok, resSrc.error]).toEqual([false, "the tester touched non-test files, nothing recorded: src/app.js"]);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect([read("src/app.js"), existsSync(join(repo, CONTRACT_REL))]).toEqual([APP_HEAD, false]);
    expect(existsRefused(`${REFUSED_REL}/tests/s.test.js.refused`)).toBe(true);
    expect(existsRefused(`${REFUSED_REL}/src/app.js.refused`)).toBe(true);
    expect([read(`${REFUSED_REL}/tests/s.test.js.refused`), read(`${REFUSED_REL}/src/app.js.refused`)]).toEqual([TEST_BASE, APP_BAD]);
    expect(warns()).toContain(REFUSED_REL);

    const resMiss = await runKjTest(makeDeps(async () => { put("tests/s.test.js", TEST_BASE); return { ok: true, provider: "agy" }; }, reportRunner("missing")));
    expect([resMiss.ok, resMiss.error]).toEqual([false, `the tester's tests do not run: ${join(repo, "tests/s.test.js")} is not in the report`]);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(join(repo, CONTRACT_REL))).toBe(false);

    const resGood = await runKjTest(makeDeps(async () => { put("tests/s.test.js", TEST_BASE); return { ok: true, provider: "agy" }; }, reportRunner("fail")));
    expect(resGood).toMatchObject({ ok: true, red: "verified" });
  });

  it("puts back files written before the tester agent answers ok:false and keeps a copy", async () => {
    const res = await runKjTest(makeDeps(async () => {
      put("tests/s.test.js", TEST_BASE);
      put("src/app.js", APP_BAD);
      return { ok: false, error: "MARKER_AGENT_FAIL", provider: "agy" };
    }));
    expect([res.ok, res.error]).toEqual([false, "MARKER_AGENT_FAIL"]);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(read("src/app.js")).toBe(APP_HEAD);
    expect(existsRefused(`${REFUSED_REL}/tests/s.test.js.refused`)).toBe(true);
    expect(existsRefused(`${REFUSED_REL}/src/app.js.refused`)).toBe(true);
    expect([read(`${REFUSED_REL}/tests/s.test.js.refused`), read(`${REFUSED_REL}/src/app.js.refused`)]).toEqual([TEST_BASE, APP_BAD]);
    expect(warns()).toContain(REFUSED_REL);
  });

  it("makes no copy and no refused-tests warning when a refused run changed nothing or when a run succeeds", async () => {
    const resEmpty = await runKjTest(makeDeps(async () => ({ ok: true, provider: "agy" })));
    expect([resEmpty.ok, resEmpty.error]).toEqual([false, "the tester wrote no test, nothing recorded"]);
    expect(existsSync(join(repo, REFUSED_REL))).toBe(false);
    expect(warns()).not.toContain("refused-tests");

    const resOk = await runKjTest(makeDeps(async () => { put("tests/s.test.js", TEST_BASE); return { ok: true, provider: "agy" }; }, reportRunner("fail")));
    expect(resOk).toMatchObject({ ok: true, red: "verified" });
    expect([read("tests/s.test.js"), existsSync(join(repo, REFUSED_REL))]).toEqual([TEST_BASE, false]);
    expect(warns()).not.toContain("refused-tests");
  });

  it("puts nothing back and makes no copy when the tester committed, warning about HEAD", async () => {
    const res = await runKjTest(makeDeps(async () => {
      put("tests/s.test.js", TEST_BASE);
      git("add", "-A");
      git("commit", "-qm", "tester");
      return { ok: false, error: "MARKER_HEAD_FAIL", provider: "agy" };
    }));
    expect([res.ok, res.error, read("tests/s.test.js"), existsSync(join(repo, REFUSED_REL))]).toEqual([false, "MARKER_HEAD_FAIL", TEST_BASE, false]);
    expect(warns()).toContain("HEAD");
  });

  it("puts nothing back and makes no copy when the tester staged files, warning about the index", async () => {
    const res = await runKjTest(makeDeps(async () => {
      put("tests/s.test.js", TEST_PASS_SKIP);
      git("add", "tests/s.test.js");
      return { ok: true, provider: "agy" };
    }, reportRunner("pass-skipped")));
    expect([res.ok, res.error, read("tests/s.test.js")]).toEqual([false, "the tester's tests already pass, they encode nothing new: the run passed", TEST_PASS_SKIP]);
    expect([git("diff", "--cached", "--name-only").trim(), existsSync(join(repo, REFUSED_REL))]).toEqual(["tests/s.test.js", false]);
    expect(warns()).toMatch(/index/i);
  });

  it("puts back a committed directory replaced by a symlink to an outside folder without touching the outside file", async () => {
    const outsideSrc = join(extraDir, "src");
    mkdirSync(outsideSrc, { recursive: true });
    writeFileSync(join(outsideSrc, "app.js"), APP_BAD);
    const res = await runKjTest(makeDeps(async () => {
      rmSync(join(repo, "src"), { recursive: true, force: true });
      symlinkSync(outsideSrc, join(repo, "src"));
      return { ok: false, error: "MARKER_DIR_LINK_FAIL", provider: "agy" };
    }));
    expect([res.ok, res.error]).toEqual([false, "MARKER_DIR_LINK_FAIL"]);
    expect(readFileSync(join(outsideSrc, "app.js"), "utf8")).toBe(APP_BAD);
    expect(lstatSync(join(repo, "src")).isDirectory()).toBe(true);
    expect(read("src/app.js")).toBe(APP_HEAD);
    expect(linkExists(join(repo, REFUSED_REL, "src.refused"))).toBe(true);
    expect(readlinkSync(join(repo, REFUSED_REL, "src.refused"))).toBe(outsideSrc);
  });

  it("restores an uncommitted executable file's mode and an uncommitted file replaced by a symlink on a refused retry", async () => {
    const taskFile = setupDirtyRetry({ "tests/a.test.js": OLD_A });
    chmodSync(join(repo, "src/coder-new.js"), 0o755);
    const linkTarget = join(extraDir, "linked.js");
    writeFileSync(linkTarget, APP_BAD);
    const res = await runKjTest(makeDeps(async () => {
      chmodSync(join(repo, "src/coder-new.js"), 0o644);
      rmSync(join(repo, "src/app.js"));
      symlinkSync(linkTarget, join(repo, "src/app.js"));
      return { ok: true, provider: "agy" };
    }, reportRunner("pass")), { retry: true, taskFile });
    expect(res.ok).toBe(false);
    expect([lstatSync(join(repo, "src/coder-new.js")).mode & 0o777, read("src/coder-new.js")]).toEqual([0o755, CODER_NEW]);
    expect([lstatSync(join(repo, "src/app.js")).isFile(), read("src/app.js")]).toEqual([true, CODER_MOD]);
    expect(linkExists(join(repo, REFUSED_REL, "src/app.js.refused"))).toBe(true);
    expect(linkExists(join(repo, REFUSED_REL, "src/app.js.refused"))).toBe(true);
    expect([lstatSync(join(repo, REFUSED_REL, "src/app.js.refused")).isSymbolicLink(), readlinkSync(join(repo, REFUSED_REL, "src/app.js.refused"))]).toEqual([true, linkTarget]);
  });

  it("puts back written files and rethrows the same error when the tester throws", async () => {
    const boom = new Error("MARKER_TESTER_THROW");
    const throwingDeps = makeDeps(async () => {
      put("tests/s.test.js", TEST_BASE);
      put("src/app.js", APP_BAD);
      throw boom;
    });
    await expect(runKjTest(throwingDeps)).rejects.toBe(boom);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsRefused(`${REFUSED_REL}/tests/s.test.js.refused`)).toBe(true);
    expect([read("src/app.js"), read(`${REFUSED_REL}/tests/s.test.js.refused`)]).toEqual([APP_HEAD, TEST_BASE]);
  });

  it("changedFrom reports changed paths and index moves, and putBackRefused restores the tree directly", () => {
    const base = git("rev-parse", "HEAD").trim();
    const before = stateOf(repo, base);
    put("src/app.js", APP_BAD);
    put("tests/x.test.js", TEST_BASE);
    expect(changedFrom(repo, base, before)).toEqual(["src/app.js", "tests/x.test.js"]);
    putBackRefused({ projectDir: repo, found: { base, ...before }, cardId: CARD_ID, logger });
    expect([git("status", "--porcelain", "--untracked-files=all"), read("src/app.js")]).toEqual(["", APP_HEAD]);
    expect(warns()).toContain(REFUSED_REL);
    put("tests/x.test.js", TEST_BASE);
    git("add", "tests/x.test.js");
    expect(changedFrom(repo, base, before)).toEqual(["the index", "tests/x.test.js"]);
  });

  it("puts back a committed file replaced by a directory with nested files and keeps the nested copy", async () => {
    put("tests/fixtures/input", OLD_A);
    git("add", "tests/fixtures/input");
    git("commit", "-qm", "fixture"); git("branch", "-f", "main", "HEAD");
    const res = await runKjTest(makeDeps(async () => {
      rmSync(join(repo, "tests/fixtures/input"));
      put("tests/fixtures/input/nested/deep/data", NEW_A);
      return { ok: false, error: "MARKER_NESTED_FAIL", provider: "agy" };
    }));
    expect([res.ok, res.error]).toEqual([false, "MARKER_NESTED_FAIL"]);
    expect([read("tests/fixtures/input"), git("status", "--porcelain", "--untracked-files=all")]).toEqual([OLD_A, ""]);
    expect(existsRefused(`${REFUSED_REL}/tests/fixtures/input/nested/deep/data.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/tests/fixtures/input/nested/deep/data.refused`)).toBe(NEW_A);
  });

  it("leaves an uncommitted file as the tester left it when its replacement directory also holds a gitignored file", async () => {
    put(".gitignore", "node_modules/\n.karajan/\n*.ignored\n");
    git("add", ".gitignore");
    git("commit", "-qm", "ignore"); git("branch", "-f", "main", "HEAD");
    const taskFile = setupDirtyRetry({ "tests/a.test.js": OLD_A });
    const res = await runKjTest(makeDeps(async () => {
      rmSync(join(repo, "src/coder-new.js"));
      put("src/coder-new.js/nested/deep/data", NEW_A);
      put("src/coder-new.js/skip.ignored", CREATED);
      return { ok: true, provider: "agy" };
    }, reportRunner("pass")), { retry: true, taskFile });
    expect(res.ok).toBe(false);
    expect([read("src/coder-new.js/skip.ignored"), lstatSync(join(repo, "src/coder-new.js")).isDirectory()]).toEqual([CREATED, true]);
    expect(existsRefused(`${REFUSED_REL}/src/coder-new.js/nested/deep/data.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/src/coder-new.js/nested/deep/data.refused`)).toBe(NEW_A);
    expect(logger.warn.mock.calls.flat().some((line) => line.includes("src/coder-new.js"))).toBe(true);
  });
});
