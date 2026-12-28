// HU-5916: kj test --retry --drop <file> lets the tester drop one contract file when a card is split,
// refuses invalid drops or --drop without --retry, and keeps refusing any other deleted or changed tester file.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent: mockCodeAgent } = await import("../../src/agents/index.js");
const { resolveCardContext: mockCodeCard } = await import("../../src/prompts/card-context.js");
const { registerPipeline } = await import("../../src/cli/register-pipeline.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const { codeCommand } = await import("../../src/commands/code.js");

let repo, extraDir, logger, exitBefore;
const CARD = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const HEAD_A = "export const a = 1;\n";
const CODER_A = "export const a = 2; // MARKER_CODER_A\n";
const KEEP_TEST = "import { it, expect } from 'vitest';\nit('keeps', () => { expect(1).toBe(2); }); // MARKER_KEEP\n";
const UPDATED_KEEP_TEST = "import { it, expect } from 'vitest';\nit('keeps', () => { expect(1).toBe(3); }); // MARKER_KEEP_UPDATED\n";
const MOVE_TEST = "import { it, expect } from 'vitest';\nit('moves', () => { expect(1).toBe(2); }); // MARKER_MOVE\n";
const OTHER_TEST = "import { it, expect } from 'vitest';\nit('other', () => { expect(1).toBe(2); }); // MARKER_OTHER\n";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const manifest = () => (existsSync(join(repo, CONTRACT)) ? JSON.parse(read(CONTRACT)) : null);
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } });

const writeFailReport = (args, cwd, paths) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
  writeFileSync(out, JSON.stringify({ testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) }));
};

const makeDeps = (act, prompts = []) => ({
  resolveCardContext: vi.fn(async () => CARD),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({
    runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); act(); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }),
  })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(({ args, cwd }) => {
    if (args.some((a) => a.startsWith("--outputFile="))) writeFailReport(args, cwd, args.filter((a) => a.endsWith(".test.js")));
    return { exitCode: 1, output: "" };
  }),
  takeCard: vi.fn(),
});

const setupContract = (entries = [["tests/keep.test.js", KEEP_TEST], ["tests/move.test.js", MOVE_TEST]]) => {
  put("src/a.js", CODER_A);
  for (const [path, body] of entries) put(path, body);
  put(CONTRACT, JSON.stringify({
    card: "HU-7",
    tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
    ranBy: "agy",
    files: entries.map(([path, body]) => ({ path, sha256: sha(body) })),
    red: "verified",
    at: "2026-01-01T00:00:00.000Z",
  }));
};

const makeTaskFile = (body = "MARKER_SPLIT_FINDING: drop moved test\n") => {
  const file = join(extraDir, "findings.md");
  writeFileSync(file, body);
  return file;
};

const retry = (deps, extra = {}) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, ...extra }, deps });

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-drop-"));
  extraDir = mkdtempSync(join(tmpdir(), "kj-test-retry-drop-tf-"));
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", HEAD_A);
  put(".gitignore", ".karajan/\n");
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
});

describe("kj test --retry --drop (HU-5916)", () => {
  it("registers --drop <path> on kj test", () => {
    const program = new Command();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const dropOpt = program.commands.find((c) => c.name() === "test").options.find((o) => o.long === "--drop");
    expect(dropOpt).toBeDefined();
    expect(dropOpt.required).toBe(true);
  });

  it("tells the tester to delete the dropped contract file, red-checks only the remaining files, and records the contract without it", async () => {
    setupContract();
    const prompts = [];
    const d = makeDeps(() => rmSync(join(repo, "tests/move.test.js")), prompts);
    let seen;
    d.runTestFiles.mockImplementation(({ args, cwd }) => {
      seen = { args, hasKeep: existsSync(join(cwd, "tests/keep.test.js")), hasMove: existsSync(join(cwd, "tests/move.test.js")) };
      writeFailReport(args, cwd, ["tests/keep.test.js"]);
      return { exitCode: 1, output: "" };
    });

    const result = await retry(d, { drop: "tests/move.test.js" });

    expect(result).toMatchObject({ ok: true, card: "HU-7", red: "verified", files: [{ path: "tests/keep.test.js", sha256: sha(KEEP_TEST) }] });
    expect(process.exitCode).toBeUndefined();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("tests/move.test.js");
    expect(prompts[0]).toMatch(/\b(delete|remove)\b/i);
    expect(existsSync(join(repo, "tests/move.test.js"))).toBe(false);
    expect(existsSync(join(repo, "tests/keep.test.js"))).toBe(true);
    expect(seen.args).toContain("tests/keep.test.js");
    expect(seen.args).not.toContain("tests/move.test.js");
    expect(seen.hasKeep).toBe(true);
    expect(seen.hasMove).toBe(false);
    expect(manifest().files).toEqual([{ path: "tests/keep.test.js", sha256: sha(KEEP_TEST) }]);
    expect(logger.error).not.toHaveBeenCalled();
    expect(read("src/a.js")).toBe(CODER_A);
  });

  it("lets the tester drop the file and also update a remaining contract file when --task-file is passed", async () => {
    setupContract();
    const taskFile = makeTaskFile("MARKER_SPLIT_UPDATE: tighten kept test\n");
    const prompts = [];
    const d = makeDeps(() => { rmSync(join(repo, "tests/move.test.js")); put("tests/keep.test.js", UPDATED_KEEP_TEST); }, prompts);
    d.runTestFiles.mockImplementation(({ args, cwd }) => { writeFailReport(args, cwd, ["tests/keep.test.js"]); return { exitCode: 1, output: "" }; });

    const result = await retry(d, { drop: "tests/move.test.js", taskFile });

    expect(result).toMatchObject({ ok: true, red: "verified" });
    expect(prompts[0]).toContain("tests/move.test.js");
    expect(prompts[0]).toContain("MARKER_SPLIT_UPDATE: tighten kept test");
    expect(manifest().files).toEqual([{ path: "tests/keep.test.js", sha256: sha(UPDATED_KEEP_TEST) }]);
  });

  it.each(["tests/other.test.js", "src/a.js"])("refuses before running the tester and records nothing when --drop names %s outside the recorded contract", async (outsidePath) => {
    setupContract();
    put("tests/other.test.js", OTHER_TEST);
    const beforeContract = read(CONTRACT);
    const d = makeDeps(() => put("tests/keep.test.js", UPDATED_KEEP_TEST));

    const result = await retry(d, { drop: outsidePath, taskFile: makeTaskFile() });

    expect(result.ok).toBe(false);
    expect(result.error).toContain(outsidePath);
    expect(process.exitCode).toBe(1);
    expect(d.takeCard).not.toHaveBeenCalled();
    expect(d.createAgent).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(beforeContract);
    expect(existsSync(join(repo, outsidePath))).toBe(true);
  });

  it("refuses and records nothing when the tester leaves the dropped file on disk", async () => {
    setupContract();
    const beforeContract = read(CONTRACT);
    const d = makeDeps(() => put("tests/keep.test.js", UPDATED_KEEP_TEST));
    d.runTestFiles.mockImplementation(({ args, cwd }) => { writeFailReport(args, cwd, ["tests/keep.test.js", "tests/move.test.js"]); return { exitCode: 1, output: "" }; });

    const result = await retry(d, { drop: "tests/move.test.js", taskFile: makeTaskFile() });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("tests/move.test.js");
    expect(process.exitCode).toBe(1);
    expect(d.runTestFiles).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(beforeContract);
    expect(existsSync(join(repo, "tests/move.test.js"))).toBe(true);
  });

  it("replaces a fully dropped contract with a new red test", async () => {
    setupContract([["tests/move.test.js", MOVE_TEST]]);
    const d = makeDeps(() => { rmSync(join(repo, "tests/move.test.js")); put("tests/other.test.js", OTHER_TEST); });
    const result = await retry(d, { drop: "tests/move.test.js", taskFile: makeTaskFile() });
    expect(result).toMatchObject({ ok: true, red: "verified", files: [{ path: "tests/other.test.js", sha256: sha(OTHER_TEST) }] });
    expect(manifest().files).toEqual([{ path: "tests/other.test.js", sha256: sha(OTHER_TEST) }]);
  });

  it("refuses kj test --drop without --retry", async () => {
    const d = makeDeps(() => put("tests/keep.test.js", KEEP_TEST));

    const result = await testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", drop: "tests/move.test.js" }, deps: d });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/--retry/i);
    expect(process.exitCode).toBe(1);
    expect(d.takeCard).not.toHaveBeenCalled();
    expect(d.createAgent).not.toHaveBeenCalled();
    expect(existsSync(join(repo, CONTRACT))).toBe(false);
  });

  it("refuses when the tester deletes another contract file alongside the dropped one", async () => {
    setupContract([["tests/keep.test.js", KEEP_TEST], ["tests/other.test.js", OTHER_TEST], ["tests/move.test.js", MOVE_TEST]]);
    const beforeContract = read(CONTRACT);
    const d = makeDeps(() => { rmSync(join(repo, "tests/move.test.js")); rmSync(join(repo, "tests/other.test.js")); });

    const result = await retry(d, { drop: "tests/move.test.js" });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("tests/other.test.js");
    expect(process.exitCode).toBe(1);
    expect(d.runTestFiles).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(beforeContract);
  });

  it("runs the tester naming the drifted file when another contract file was already changed on disk and fails without the card code, recording only after", async () => {
    setupContract(); put("tests/keep.test.js", UPDATED_KEEP_TEST);
    const beforeContract = read(CONTRACT), prompts = [];
    let contractDuringRun;
    const d = makeDeps(() => { contractDuringRun = read(CONTRACT); rmSync(join(repo, "tests/move.test.js")); }, prompts);
    d.runTestFiles.mockImplementation(({ args, cwd }) => { writeFailReport(args, cwd, ["tests/keep.test.js"]); return { exitCode: 1, output: "" }; });
    const result = await retry(d, { drop: "tests/move.test.js" });
    expect([result, prompts[0], contractDuringRun, manifest().files]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: "tests/keep.test.js", sha256: sha(UPDATED_KEEP_TEST) }] }),
      expect.stringContaining("tests/keep.test.js"), beforeContract, [{ path: "tests/keep.test.js", sha256: sha(UPDATED_KEEP_TEST) }],
    ]);
    expect(prompts[0]).toMatch(/no copy/i);
  });

  it("refuses at the red check and records nothing when another contract file was already changed on disk so it passes without the card code", async () => {
    setupContract(); put("tests/keep.test.js", "import { it, expect } from 'vitest';\nit('keeps', () => { expect(1).toBe(1); }); // MARKER_PASS\n");
    const beforeContract = read(CONTRACT), prompts = [];
    const d = makeDeps(() => rmSync(join(repo, "tests/move.test.js")), prompts);
    d.runTestFiles.mockImplementation(({ args, cwd }) => {
      writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, "tests/keep.test.js"), status: "passed", assertionResults: [{ status: "passed" }] }] }));
      return { exitCode: 0, output: "" };
    });
    const result = await retry(d, { drop: "tests/move.test.js" });
    expect([result.ok, result.error, process.exitCode, prompts[0], read(CONTRACT)]).toEqual([
      false, expect.stringMatching(/already pass/i), 1, expect.stringContaining("tests/keep.test.js"), beforeContract,
    ]);
  });

  it("runs the tester naming the missing file when another contract file was already deleted on disk and refuses recording if it stays missing", async () => {
    setupContract(); rmSync(join(repo, "tests/keep.test.js"));
    const beforeContract = read(CONTRACT), prompts = [];
    const result = await retry(makeDeps(() => rmSync(join(repo, "tests/move.test.js")), prompts), { drop: "tests/move.test.js" });
    expect([result.ok, result.error, process.exitCode, prompts[0], read(CONTRACT)]).toEqual([
      false, expect.stringContaining("tests/keep.test.js"), 1, expect.stringContaining("tests/keep.test.js"), beforeContract,
    ]);
    expect(prompts[0]).toMatch(/no copy/i);
  });

  it("still refuses a deleted contract file during kj test --retry without --drop", async () => {
    setupContract();
    const beforeContract = read(CONTRACT);
    const d = makeDeps(() => rmSync(join(repo, "tests/move.test.js")));

    const result = await retry(d, { taskFile: makeTaskFile() });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("tests/move.test.js");
    expect(process.exitCode).toBe(1);
    expect(d.runTestFiles).not.toHaveBeenCalled();
    expect(read(CONTRACT)).toBe(beforeContract);
  });

  it("after dropping one file, kj code accepts the remaining contract intact and refuses any change or deletion of it", async () => {
    setupContract();
    const d = makeDeps(() => rmSync(join(repo, "tests/move.test.js")));
    d.runTestFiles.mockImplementation(({ args, cwd }) => { writeFailReport(args, cwd, ["tests/keep.test.js"]); return { exitCode: 1, output: "" }; });
    const dropped = await retry(d, { drop: "tests/move.test.js" });
    expect(dropped.ok).toBe(true);

    // Clean code change so the card is red_checked and legal for kj code.
    put("src/a.js", HEAD_A);
    mockCodeCard.mockResolvedValue({ huId: "HU-7", title: "slugify" });

    mockCodeAgent.mockReturnValue({ runTask: vi.fn(async () => { put("src/a.js", CODER_A); return { ok: true, output: "done", exitCode: 0 }; }) });
    const okRun = await codeCommand({ task: "slugify", config: config(), logger, flags: { card: "HU-7" } });
    expect(okRun.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();

    put("src/a.js", HEAD_A);
    mockCodeAgent.mockReturnValue({ runTask: vi.fn(async () => { put("tests/keep.test.js", UPDATED_KEEP_TEST); return { ok: true, output: "done", exitCode: 0 }; }) });
    const editedRun = await codeCommand({ task: "slugify", config: config(), logger, flags: { card: "HU-7" } });
    expect(editedRun).toEqual(expect.objectContaining({ ok: false, contractDrift: ["tests/keep.test.js"] }));
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    put("tests/keep.test.js", KEEP_TEST);
    mockCodeAgent.mockReturnValue({ runTask: vi.fn(async () => { rmSync(join(repo, "tests/keep.test.js")); return { ok: true, output: "done", exitCode: 0 }; }) });
    const deletedRun = await codeCommand({ task: "slugify", config: config(), logger, flags: { card: "HU-7" } });
    expect(deletedRun).toEqual(expect.objectContaining({ ok: false, contractDrift: ["tests/keep.test.js"] }));
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    const coderRunTask = vi.fn(async () => ({ ok: true, output: "done", exitCode: 0 }));
    mockCodeAgent.mockReturnValue({ runTask: coderRunTask });
    const preDeletedRun = await codeCommand({ task: "slugify", config: config(), logger, flags: { card: "HU-7" } });
    expect(preDeletedRun.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(coderRunTask).not.toHaveBeenCalled();
  });
});
