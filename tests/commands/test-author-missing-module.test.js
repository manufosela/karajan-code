// HU-5571: kj test (and --retry) accepts a static relative import of a module the card creates, refuses other load failures, and records no special contract metadata.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { contractDrift, readContract } from "../../src/test/contract.js";

const VITEST_BIN = resolve("node_modules/.bin/vitest");
const [CARD_ID, TEST_PATH, CONTRACT_REL] = ["HU-5571", "tests/new-feature.test.js", ".karajan/harness/test-contract/HU-5571.json"];
const TEST_V1 = 'import { expect, it } from "vitest"; import { greet } from "../src/new-feature.js"; it("greets", () => { expect(greet("world")).toBe("MARKER_HELLO_WORLD"); });\n';
const TEST_V2 = 'import { expect, it } from "vitest"; import { greet } from "../src/new-feature.js"; it("greets", () => { expect(greet("world")).toBe("MARKER_HELLO_WORLD"); expect(greet("")).toBe("MARKER_HELLO_"); });\n';
const [CODER_WRONG, CODER_RIGHT] = ['export const greet = () => "MARKER_WRONG";\n', 'export const greet = (who) => `MARKER_HELLO_${who.toUpperCase()}`;\n'];
const card = { huId: CARD_ID, title: "new feature", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then greet returns MARKER_HELLO_WORLD" }] };

let repo, extraDir, logger, exitBefore, runSeq = 0;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (p, t) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), t); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const realVitest = ({ args, cwd }) => { const r = spawnSync(VITEST_BIN, args.slice(1), { cwd, encoding: "utf8" }); return { exitCode: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
const runVitestFile = (file) => {
  const out = join(extraDir, `run-${++runSeq}.json`);
  const r = spawnSync(VITEST_BIN, ["run", "--reporter=json", `--outputFile=${out}`, file], { cwd: repo, encoding: "utf8" });
  return { exitCode: r.status, report: JSON.parse(readFileSync(out, "utf8")) };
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
  [repo, extraDir, logger] = [realpathSync(mkdtempSync(join(tmpdir(), "kj-test-missing-"))), realpathSync(mkdtempSync(join(tmpdir(), "kj-test-missing-ext-"))), createNoopLoggerWithContext()];
  git("init", "-q"); put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } })); put(".gitignore", "node_modules/\n.karajan/\n"); put("src/throws.js", 'throw new Error("MARKER_IMPORT_BOOM");\n'); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("kj test with missing relative project module (HU-5571)", () => {
  it("records a normal verified contract for a static import of a missing module, and the same test runs normally once the coder writes it", async () => {
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_V1 }));
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    const raw = JSON.parse(readFileSync(join(repo, CONTRACT_REL), "utf8"));
    expect(Object.keys(raw).toSorted()).toEqual(["at", "card", "files", "head", "ranBy", "red", "tester"]);
    expect([raw.red, raw.files, raw.head]).toEqual(["verified", [{ path: TEST_PATH, sha256: sha(TEST_V1) }], git("rev-parse", "HEAD").trim()]);
    put("src/new-feature.js", CODER_WRONG);
    const wrongRun = runVitestFile(TEST_PATH);
    expect([wrongRun.exitCode, wrongRun.report.testResults[0].assertionResults[0].status]).toEqual([1, "failed"]);
    put("src/new-feature.js", CODER_RIGHT);
    const rightRun = runVitestFile(TEST_PATH);
    expect([rightRun.exitCode, rightRun.report.testResults[0].assertionResults[0].status]).toEqual([0, "passed"]);
    expect(contractDrift(repo, readContract(repo, CARD_ID))).toEqual([]);
  });

  it("allows kj test --retry to fix a test that statically imports a module absent from HEAD while keeping the coder's new module", async () => {
    put(TEST_PATH, TEST_V1); put("src/new-feature.js", CODER_RIGHT);
    put(CONTRACT_REL, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: TEST_PATH, sha256: sha(TEST_V1) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
    const taskFile = join(extraDir, "findings.md"); writeFileSync(taskFile, "MARKER_RETRY_FINDING: also cover empty input\n");
    const res = await runKjTest(makeDeps({ [TEST_PATH]: TEST_V2 }), { retry: true, taskFile });
    expect(res).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(readContract(repo, CARD_ID).files).toEqual([{ path: TEST_PATH, sha256: sha(TEST_V2) }]);
    expect(readFileSync(join(repo, "src/new-feature.js"), "utf8")).toBe(CODER_RIGHT);
  });

  it.each([
    ["syntax error", 'import { expect, it } from "vitest"; const broken = (((;\n'],
    ["missing node_modules package", 'import { expect, it } from "vitest"; import pkg from "nonexistent-pkg-hu5571"; it("x", () => expect(pkg).toBeDefined());\n'],
    ["relative import outside the project", 'import { expect, it } from "vitest"; import { out } from "../../outside-hu5571.js"; it("x", () => expect(out).toBeDefined());\n'],
    ["existing module that throws on import", 'import { expect, it } from "vitest"; import "../src/throws.js"; it("x", () => expect(1).toBe(1));\n'],
  ])("refuses with tests do not run and records no contract when a test fails to load due to %s", async (_label, source) => {
    const res = await runKjTest(makeDeps({ [TEST_PATH]: source }));
    expect([res.ok, process.exitCode, existsSync(join(repo, CONTRACT_REL))]).toEqual([false, 1, false]);
    expect(res.error).toMatch(/^the tester's tests do not run:/);
  });
});
