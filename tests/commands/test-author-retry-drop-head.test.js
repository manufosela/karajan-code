// HU-5916: kj test --retry --drop red-checks in a copy without the dropped file, also when the commit the tester started
// from has it (the copy is that commit: it must match the tree); a dropped path outside the project is refused up front.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, logger, exitBefore;
const CARD = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const [CONTRACT, KEEP, MOVE, OUTSIDE] = [".karajan/harness/test-contract/HU-7.json", "tests/keep.test.js", "tests/move.test.js", "../outside.test.js"];
const BODY = { [KEEP]: "import { it, expect } from 'vitest';\nit('keeps', () => { expect(1).toBe(2); });\n", [MOVE]: "export const fixture = 1; // MARKER_MOVE\n", [OUTSIDE]: "x\n" };
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } });
const putContract = (paths) => put(CONTRACT, JSON.stringify({ card: "HU-7", tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: paths.map((path) => ({ path, sha256: sha(BODY[path]) })), red: "verified", at: "2026-01-01T00:00:00.000Z" }));
const failReport = (paths, cwd) => JSON.stringify({ testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) });
const makeDeps = (seen) => ({ // the tester deletes the dropped file; the red check fails every test file it runs and says what its copy holds
  resolveCardContext: vi.fn(async () => CARD),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { rmSync(join(repo, MOVE)); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const tests = args.filter((a) => a.endsWith(".test.js"));
    seen.push({ cwd, tests, hasKeep: existsSync(join(cwd, KEEP)), hasMove: existsSync(join(cwd, MOVE)) });
    writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), failReport(tests, cwd));
    return { exitCode: 1, output: "" };
  }),
  takeCard: vi.fn(),
});
const retry = (deps, drop) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, drop }, deps });

beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-drop-head-"));
  logger = createNoopLoggerWithContext();
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", "export const a = 1;\n");
  put(".gitignore", ".karajan/\n");
  for (const path of [KEEP, MOVE]) put(path, BODY[path]); // both tester files committed: the commit the tester starts from has the dropped one
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  put("src/a.js", "export const a = 2;\n"); // the coder's change: the card's code is written, so a retry is legal
});

afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

describe("kj test --retry --drop of a file the commit has (HU-5916)", () => {
  it("red-checks the remaining files in a copy that no longer has the dropped file, and records the contract without it", async () => {
    putContract([KEEP, MOVE]);
    const seen = [];

    const result = await retry(makeDeps(seen), MOVE);

    expect(result).toMatchObject({ ok: true, red: "verified", files: [{ path: KEEP, sha256: sha(BODY[KEEP]) }] });
    expect(seen).toEqual([{ cwd: expect.not.stringContaining(repo), tests: [KEEP], hasKeep: true, hasMove: false }]); // the copy, as the tree: no dropped file
    expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: KEEP, sha256: sha(BODY[KEEP]) }]);
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1); // the copy is gone, its deleted file too
  });

  it("refuses before the tester runs, and keeps the contract, a --drop of a contract path outside the project", async () => {
    putContract([KEEP, OUTSIDE]);
    const [before, d] = [read(CONTRACT), makeDeps([])];

    const result = await retry(d, OUTSIDE);

    expect(result).toMatchObject({ ok: false, error: `--drop names paths outside the project: ${OUTSIDE}` });
    expect(process.exitCode).toBe(1);
    expect(d.createAgent).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(before);
  });
});
