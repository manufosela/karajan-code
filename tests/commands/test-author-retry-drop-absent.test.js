// HU-5916: a validated --drop is work enough for kj test --retry: the dropped file already gone (by hand, or by an earlier attempt
// whose red check failed) and the tester changing nothing, kj red-checks and records the rest; without --drop it is still refused.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, logger, exitBefore;
const CARD = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const [KEEP_TEST, MOVE_TEST] = ["keeps", "moves"].map((name) => `import { it, expect } from 'vitest';\nit('${name}', () => { expect(1).toBe(2); });\n`);
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } });
const failReport = (paths, cwd) => JSON.stringify({ testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) });
const testArgs = (args) => args.filter((a) => a.endsWith(".test.js"));
const makeDeps = () => ({ // a tester that changes nothing; the red check fails every test file it runs
  resolveCardContext: vi.fn(async () => CARD),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0, provider: "agy" })) })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(({ args, cwd }) => { writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), failReport(testArgs(args), cwd)); return { exitCode: 1, output: "" }; }),
  takeCard: vi.fn(),
});
const retry = (deps, extra = {}) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, ...extra }, deps });

beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-drop-absent-"));
  logger = createNoopLoggerWithContext();
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", "export const a = 1;\n");
  put(".gitignore", ".karajan/\n");
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  put("src/a.js", "export const a = 2;\n"); // the coder's change: the card's code is written, so a retry is legal
  const entries = [["tests/keep.test.js", KEEP_TEST], ["tests/move.test.js", MOVE_TEST]]; // both recorded, as the first kj test left them
  for (const [path, body] of entries) put(path, body);
  put(CONTRACT, JSON.stringify({ card: "HU-7", tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: entries.map(([path, body]) => ({ path, sha256: sha(body) })), red: "verified", at: "2026-01-01T00:00:00.000Z" }));
});

afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

describe("kj test --retry --drop when the dropped file is already gone (HU-5916)", () => {
  it("red-checks and records the remaining files although the tester changed no test", async () => {
    rmSync(join(repo, "tests/move.test.js"));
    const d = makeDeps();

    const result = await retry(d, { drop: "tests/move.test.js" });

    expect(result).toMatchObject({ ok: true, red: "verified", files: [{ path: "tests/keep.test.js", sha256: sha(KEEP_TEST) }] });
    expect(process.exitCode).toBeUndefined();
    expect(d.createAgent).toHaveBeenCalledOnce(); // the tester ran, and left the tree as it found it
    expect(d.runTestFiles.mock.calls.map(([run]) => testArgs(run.args))).toEqual([["tests/keep.test.js"]]); // one red check, of the kept file only
    expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: "tests/keep.test.js", sha256: sha(KEEP_TEST) }]);
  });

  it("still refuses a retry without --drop whose tester changed no test, and keeps the contract", async () => {
    put(".karajan/findings.md", "MARKER_FINDING: tighten the kept test\n");
    const before = read(CONTRACT);
    const d = makeDeps();

    const result = await retry(d, { taskFile: join(repo, ".karajan/findings.md") });

    expect(result).toMatchObject({ ok: false, error: "the tester changed no test, nothing recorded" });
    expect(process.exitCode).toBe(1);
    expect(d.runTestFiles).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(before);
  });
});
