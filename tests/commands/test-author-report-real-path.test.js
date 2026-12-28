// HU-6122: kj test (and --retry) matches vitest report entries and missing-module importers by real path and handles vitest 3's quoted importer wording.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { readContract } from "../../src/test/contract.js";

const VITEST_BIN = resolve("node_modules/.bin/vitest");
const [CARD_ID, TEST_PATH, CONTRACT_REL] = ["HU-6122", "tests/feature.test.js", ".karajan/harness/test-contract/HU-6122.json"];
const TEST_MISSING = 'import { expect, it } from "vitest"; import { greet } from "../src/missing.js"; it("greets", () => { expect(greet()).toBe("MARKER_HI"); });\n';
const TEST_BASE = 'import { expect, it } from "vitest"; import { greet } from "../src/feature.js"; it("greets", () => { expect(greet()).toBe("MARKER_V1"); });\n';
const TEST_RETRY = 'import { expect, it } from "vitest"; import { greet } from "../src/feature.js"; it("greets", () => { expect(greet()).toBe("MARKER_CODER"); });\n';
const [CODER_BASE, CODER_NEXT] = ['export const greet = () => "MARKER_BASE";\n', 'export const greet = () => "MARKER_CODER";\n'];
const card = { huId: CARD_ID, title: "real path report", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then greet returns MARKER_CODER" }] };

let repo, extraDir, logger, exitBefore, origTmpdir;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (p, t, dir = repo) => { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), t); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const realVitest = ({ args, cwd }) => { const r = spawnSync(VITEST_BIN, args.slice(1), { cwd, encoding: "utf8" }); return { exitCode: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
const writeJsonReport = (report) => ({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
  writeFileSync(out, JSON.stringify(typeof report === "function" ? report(cwd) : report));
  return { exitCode: 1, output: "" };
};
const makeDeps = (files, runTestFiles = realVitest) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), runTestFiles: vi.fn(runTestFiles),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { Object.entries(files).forEach(([p, t]) => put(p, t)); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
});
const runKjTest = (deps, flags = {}, projectDir = repo) => testAuthorCommand({
  config: { projectDir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } },
  logger, flags: { card: CARD_ID, ...flags }, deps,
});

beforeEach(() => {
  exitBefore = process.exitCode;
  origTmpdir = process.env.TMPDIR;
  [repo, extraDir, logger] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-test-real-"))), realpathSync(mkdtempSync(join(tmpdir(), "kj-test-real-ext-"))), createNoopLoggerWithContext()];
  git("init", "-q");
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
  put(".gitignore", "node_modules/\n.karajan/\n");
  put("src/feature.js", CODER_BASE);
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});

afterEach(() => {
  process.exitCode = exitBefore;
  if (origTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = origTmpdir;
  rmSync(repo, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
});

describe("kj test report real-path matching and vitest 3 wording (HU-6122)", () => {
  it("records verified on kj test --retry when TMPDIR is a symbolic link and the red check runs in a copy of HEAD", async () => {
    const [realTmp, linkTmp] = [join(extraDir, "real-tmp"), join(extraDir, "link-tmp")];
    mkdirSync(realTmp, { recursive: true });
    symlinkSync(realTmp, linkTmp, "dir");
    put(TEST_PATH, TEST_BASE);
    put("src/feature.js", CODER_NEXT);
    put(CONTRACT_REL, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: TEST_PATH, sha256: sha(TEST_BASE) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
    const taskFile = join(extraDir, "findings.md");
    writeFileSync(taskFile, "MARKER_RETRY_FINDING: assert coder output\n");
    process.env.TMPDIR = linkTmp;
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_RETRY }), { retry: true, taskFile });
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_RETRY) }]);
    expect(readFileSync(join(repo, "src/feature.js"), "utf8")).toBe(CODER_NEXT);
  });

  it("records verified on kj test when projectDir itself is a symbolic link to the repo", async () => {
    const linkRepo = join(extraDir, "link-repo");
    symlinkSync(repo, linkRepo, "dir");
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_BASE }), {}, linkRepo);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_BASE) }]);
  });

  it("records verified for a missing relative module import when projectDir is a symbolic link", async () => {
    const linkRepo = join(extraDir, "link-repo");
    symlinkSync(repo, linkRepo, "dir");
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_MISSING }), {}, linkRepo);
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_MISSING) }]);
  });

  it("records verified for vitest 3's quoted missing-module message naming the test file", async () => {
    const runner = writeJsonReport((cwd) => ({
      testResults: [{
        name: join(cwd, TEST_PATH),
        status: "failed",
        message: `Cannot find module '../src/missing.js' imported from '${join(cwd, TEST_PATH)}'`,
        assertionResults: [],
      }],
    }));
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_MISSING }, runner));
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_MISSING) }]);
  });

  it("refuses vitest 3's quoted missing-module message when it names another importer instead of the test file", async () => {
    const runner = writeJsonReport((cwd) => ({
      testResults: [{
        name: join(cwd, TEST_PATH),
        status: "failed",
        message: `Cannot find module '../src/missing.js' imported from '${join(cwd, "tests/helper.js")}'`,
        assertionResults: [],
      }],
    }));
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_MISSING }, runner));
    expect([res.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(res.error).toMatch(/^the tester's tests do not run:/);
  });

  it("still refuses with 'is not in the report' when the test file is absent from the report", async () => {
    const runner = writeJsonReport({ testResults: [] });
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_BASE }, runner));
    expect([res.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(res.error).toContain("is not in the report");
  });
});
