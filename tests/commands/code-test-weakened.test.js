// HU-4872 (KJC-TSK-1762): kj code treats a coder that removes an assertion from an existing test as failed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
// HU-5768: the real diff, unless a test makes git fail once.
vi.mock("../../src/usage/tree-lines.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, treeDiff: vi.fn(actual.treeDiff) };
});

const { createAgent } = await import("../../src/agents/index.js");
const { treeDiff } = await import("../../src/usage/tree-lines.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");

let repo;
let exitBefore;
const logger = { ...createNoopLoggerWithContext(), error: vi.fn(), info: vi.fn() };
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, development: { methodology: "tdd" } });
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const coderWrites = (body) => createAgent.mockReturnValue({
  runTask: vi.fn(async () => { writeFileSync(join(repo, "tests/sum.test.js"), body); return { ok: true, output: "done", exitCode: 0 }; }),
});

beforeEach(() => {
  exitBefore = process.exitCode;
  repo = mkdtempSync(join(tmpdir(), "kj-code-weakened-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q");
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, "tests/sum.test.js"), "it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n  done();\n});\n");
  git("add", ".");
  git("commit", "-q", "-m", "init"); git("checkout", "-qb", "work");
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

describe("kj code and a weakened test (HU-4872)", () => {
  it.each([["kj code --retry", null], ["kj code --card HU-9 --retry", "HU-9"]])("fails the coder that removes an assertion and asks for: %s", async (retry, card) => {
    resolveCardContext.mockResolvedValueOnce(card ? { huId: card, title: "sum" } : null);
    coderWrites("it(\"adds\", () => {\n  done();\n});\n");
    const result = await codeCommand({ task: "t", config: config(), logger, flags: { card } });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js:2 removes the assertion expect(sum(1, 2)).toBe(3);"));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(`Restore the assertion and run: ${retry}`));
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
  });

  describe("and the tester's contract (HU-5339)", () => {
    const SUM = "it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n  done();\n});\n";
    const recordContract = (sha256, red = "verified") => {
      mkdirSync(join(repo, ".karajan/harness/test-contract"), { recursive: true });
      writeFileSync(join(repo, ".karajan/harness/test-contract/HU-9.json"), JSON.stringify({ card: "HU-9", ranBy: "codex", red, files: [{ path: "tests/sum.test.js", sha256 }] }));
    };
    const run = () => { resolveCardContext.mockResolvedValueOnce({ huId: "HU-9", title: "sum" }); return codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9" } }); };
    const keeps = () => { const runTask = vi.fn(async () => { mkdirSync(join(repo, "src"), { recursive: true }); writeFileSync(join(repo, "src/coder-output.js"), `export const out = ${runTask.mock.calls.length};\n`); return { ok: true, output: "done", exitCode: 0 }; }); createAgent.mockReturnValue({ runTask }); return runTask; };

    it("fails before the coder runs when a contract test changed since kj test", async () => {
      recordContract("stale");
      const runTask = keeps();
      expect((await run()).ok).toBe(false);
      expect(runTask).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("the tests of HU-9 changed since kj test wrote them: tests/sum.test.js"));
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("kj test --card HU-9 --retry"));
      expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("again"));
    });

    it("fails the coder that changes a contract test", async () => {
      recordContract(createHash("sha256").update(SUM).digest("hex"));
      coderWrites(`${SUM}// touched\n`);
      expect(await run()).toEqual(expect.objectContaining({ ok: false, contractDrift: ["tests/sum.test.js"] }));
      expect(process.exitCode).toBe(1);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("the coder changed the tester's tests: tests/sum.test.js"));
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("kj test --card HU-9 --retry"));
    });

    it("on --retry keeps refusing changes to the tester's files and points to kj test --card <id> --retry (HU-5466)", async () => {
      logger.error.mockClear(); logger.info.mockClear();
      recordContract(createHash("sha256").update(SUM).digest("hex"));
      writeFileSync(join(repo, "src.js"), "export const sum = (a, b) => a + b;\n"); git("add", "src.js");
      await saveVerdict(repo, git("diff", "--cached").toString("utf8"), { verdict: "rejected", reviewer: "codex", unanchored: [], issues: [{ id: "R-1", severity: "high", file: "tests/sum.test.js", line: 1, description: "MARKER_REVIEW_FINDING", suggested_fix: "update test" }] });
      coderWrites(`${SUM}// touched on retry\n`);
      resolveCardContext.mockResolvedValueOnce({ huId: "HU-9", title: "sum" });
      const result = await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9", retry: true } });
      expect(result).toEqual(expect.objectContaining({ ok: false, contractDrift: ["tests/sum.test.js"] }));
      expect(process.exitCode).toBe(1);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js"));
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("kj test --card HU-9 --retry"));
      expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it.each([["unverified", "red was not verified"], [null, "no tester contract for HU-9: run kj test --card HU-9 first to have another model write the tests"]])("lets a coder that keeps it through (red %s)", async (red, said) => {
      if (red) recordContract(createHash("sha256").update(SUM).digest("hex"), red);
      keeps();
      expect((await run()).ok).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(said));
    });

    describe("when contract files dropped assertions against HEAD (HU-5422)", () => {
      const DROPPED = "it(\"adds\", () => {\n  done();\n});\n";
      const EXTRA = "it(\"extra\", () => {\n  expect(extra()).toBe(1);\n  done();\n});\n";
      const EXTRA_DROPPED = "it(\"extra\", () => {\n  done();\n});\n";
      const sha = (body) => createHash("sha256").update(body).digest("hex");
      const recordFiles = (files, red = "verified") => {
        mkdirSync(join(repo, ".karajan/harness/test-contract"), { recursive: true });
        writeFileSync(join(repo, ".karajan/harness/test-contract/HU-9.json"), JSON.stringify({ card: "HU-9", ranBy: "codex", red, files }));
      };

      beforeEach(() => {
        logger.error.mockClear();
        logger.info.mockClear();
      });

      it("does not report as weakened the assertions intact contract files dropped against HEAD", async () => {
        mkdirSync(join(repo, "tests/sub"), { recursive: true });
        writeFileSync(join(repo, "tests/sub/more.test.js"), EXTRA);
        git("add", "tests/sub/more.test.js");
        git("commit", "-q", "-m", "add second test");
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        writeFileSync(join(repo, "tests/sub/more.test.js"), EXTRA_DROPPED);
        recordFiles([
          { path: "tests/sum.test.js", sha256: sha(DROPPED) },
          { path: "tests/sub/more.test.js", sha256: sha(EXTRA_DROPPED) },
        ]);
        keeps();
        const result = await run();
        expect(result.ok).toBe(true);
        expect(result.weakened).toBeUndefined();
        expect(process.exitCode).toBe(exitBefore);
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
      });

      it("still reports as weakened an assertion the coder removes outside the tester's contract", async () => {
        writeFileSync(join(repo, "tests/other.test.js"), EXTRA);
        git("add", "tests/other.test.js");
        git("commit", "-q", "-m", "add outside test");
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        recordFiles([{ path: "tests/sum.test.js", sha256: sha(DROPPED) }]);
        createAgent.mockReturnValue({
          runTask: vi.fn(async () => {
            writeFileSync(join(repo, "tests/other.test.js"), EXTRA_DROPPED);
            return { ok: true, output: "done", exitCode: 0 };
          }),
        });
        const result = await run();
        expect(result.ok).toBe(false);
        expect(process.exitCode).toBe(1);
        expect(result.weakened).toEqual([expect.objectContaining({ kind: "test-weakened", file: "tests/other.test.js" })]);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/other.test.js:2 removes the assertion expect(extra()).toBe(1);"));
        expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js"));
        expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
      });

      it.each([
        ["edited after the tester dropped an assertion", DROPPED, `${DROPPED}// touched\n`],
        ["weakened directly by the coder", SUM, DROPPED],
      ])("still refuses as contract drift a contract file %s", async (_label, contractBody, coderBody) => {
        writeFileSync(join(repo, "tests/sum.test.js"), contractBody);
        recordFiles([{ path: "tests/sum.test.js", sha256: sha(contractBody) }]);
        coderWrites(coderBody);
        const result = await run();
        expect(result).toEqual(expect.objectContaining({ ok: false, contractDrift: ["tests/sum.test.js"] }));
        expect(result.weakened).toBeUndefined();
        expect(process.exitCode).toBe(1);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("the coder changed the tester's tests: tests/sum.test.js"));
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("kj test --card HU-9 --retry"));
        expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
      });
    });
  });

  it("lets a coder that keeps its assertions through", async () => {
    coderWrites("it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n  done();\n  done();\n});\n");
    const result = await codeCommand({ task: "t", config: config(), logger });
    expect(result.ok).toBe(true);
    expect(process.exitCode).toBe(exitBefore);
  });

  describe("when an assertion was already removed before the coder ran (HU-5768)", () => {
    const ADDS_DROPPED = "it(\"adds\", () => {\n  done();\n});\n";
    const MORE = "it(\"more\", () => {\n  expect(more()).toBe(1);\n  done();\n});\n";
    const coderEdits = (path, body) => createAgent.mockReturnValue({
      runTask: vi.fn(async () => { writeFileSync(join(repo, path), body); return { ok: true, output: "done", exitCode: 0 }; }),
    });
    const warnedWeakened = () => logger.warn.mock.calls.map(([message]) => message).filter((m) => m.startsWith("test-weakened:"));

    beforeEach(() => {
      logger.error.mockClear();
      logger.warn.mockClear();
      writeFileSync(join(repo, "tests/more.test.js"), MORE);
      git("add", "tests/more.test.js");
      git("commit", "-q", "-m", "add more test");
      writeFileSync(join(repo, "tests/sum.test.js"), ADDS_DROPPED);
    });

    it("does not blame a coder that only changes source", async () => {
      coderEdits("src.js", "export const sum = (a, b) => a + b;\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(result.weakened).toBeUndefined();
      expect(process.exitCode).toBe(exitBefore);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("reports only the assertion the coder removes", async () => {
      coderEdits("tests/more.test.js", "it(\"more\", () => {\n  done();\n});\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(result.weakened).toEqual([expect.objectContaining({ file: "tests/more.test.js" })]);
      expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js"));
    });

    it("still reports what the coder removes when git could not read the tests before it ran, and says why", async () => {
      treeDiff.mockImplementationOnce(() => { throw new Error("fatal: index busy\nmore"); });
      coderEdits("tests/more.test.js", "it(\"more\", () => {\n  done();\n});\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(result.weakened.map((f) => f.file)).toEqual(["tests/more.test.js", "tests/sum.test.js"]);
      expect(warnedWeakened()).toEqual(["test-weakened: git could not read the tests before the coder ran (fatal: index busy): every assertion missing now counts as the coder's, some may predate it"]);
    });

    it("says nothing of the unread baseline when no assertion is missing after the coder", async () => {
      treeDiff.mockImplementationOnce(() => { throw new Error("fatal: index busy"); });
      coderEdits("tests/sum.test.js", "it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n  done();\n});\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(warnedWeakened()).toEqual([]);
    });

    it("warns once, as before, when git cannot diff before nor after the coder", async () => {
      const noHead = () => { throw new Error("fatal: bad revision 'HEAD'"); };
      treeDiff.mockImplementationOnce(noHead).mockImplementationOnce(noHead);
      coderEdits("src.js", "export const sum = (a, b) => a + b;\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(warnedWeakened()).toEqual(["test-weakened: the coder's change could not be checked, git cannot diff here (fatal: bad revision 'HEAD')"]);
    });
  });

  describe("when the coder only changes an assertion's input (HU-5498)", () => {
    const ORIGINAL = "it(\"explains 401\", () => {\n  expect(explainGhError(\"HTTP 401\")).toContain(\"gh auth login\");\n});\n";
    const coderWritesGh = (body) => createAgent.mockReturnValue({
      runTask: vi.fn(async () => { writeFileSync(join(repo, "tests/gh.test.js"), body); return { ok: true, output: "done", exitCode: 0 }; }),
    });

    beforeEach(() => {
      logger.error.mockClear();
      logger.info.mockClear();
      writeFileSync(join(repo, "tests/gh.test.js"), ORIGINAL);
      git("add", "tests/gh.test.js");
      git("commit", "-q", "-m", "add gh test");
    });

    it("does not report a removed assertion when only the checked input changes with the same matcher and expected value", async () => {
      coderWritesGh("it(\"explains 401\", () => {\n  expect(explainGhError(\"gh pr view 1 failed: HTTP 401\")).toContain(\"gh auth login\");\n});\n");
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(result.weakened).toBeUndefined();
      expect(process.exitCode).toBe(exitBefore);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it.each([
      ["removes the assertion", "it(\"explains 401\", () => {\n  explainGhError(\"gh pr view 1 failed: HTTP 401\");\n});\n"],
      ["changes its matcher", "it(\"explains 401\", () => {\n  expect(explainGhError(\"gh pr view 1 failed: HTTP 401\")).toBeTruthy();\n});\n"],
      ["changes its expected value", "it(\"explains 401\", () => {\n  expect(explainGhError(\"gh pr view 1 failed: HTTP 401\")).toContain(\"MARKER_OTHER_EXPECTED\");\n});\n"],
    ])("still reports a removed assertion when the coder %s", async (_label, body) => {
      coderWritesGh(body);
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(result.weakened).toEqual([expect.objectContaining({ kind: "test-weakened", file: "tests/gh.test.js" })]);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/gh.test.js:2 removes the assertion expect(explainGhError(\"HTTP 401\")).toContain(\"gh auth login\");"));
      expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });
  });

  describe("when the coder moves an assertion to another test file (HU-5926)", () => {
    const DROPPED = "it(\"adds\", () => {\n  done();\n});\n";
    const MOVED = "it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n});\n";
    const coderRuns = (fn) => createAgent.mockReturnValue({
      runTask: vi.fn(async () => { fn(); return { ok: true, output: "done", exitCode: 0 }; }),
    });

    beforeEach(() => {
      logger.error.mockClear();
      logger.info.mockClear();
    });

    it.each([
      ["tests/sum-extra.test.js"],
      ["tests/moved/sum-extra.test.js"],
    ])("does not report a removed assertion moved unchanged into a new untracked test file (%s)", async (target) => {
      coderRuns(() => {
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        mkdirSync(dirname(join(repo, target)), { recursive: true });
        writeFileSync(join(repo, target), MOVED);
      });
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(result.weakened).toBeUndefined();
      expect(process.exitCode).toBe(exitBefore);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it("does not report a removed assertion moved unchanged into another existing test file", async () => {
      writeFileSync(join(repo, "tests/other.test.js"), "it(\"other\", () => {\n  expect(other()).toBe(1);\n});\n");
      git("add", "tests/other.test.js");
      git("commit", "-q", "-m", "add other test");
      coderRuns(() => {
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        writeFileSync(join(repo, "tests/other.test.js"), `it("other", () => {\n  expect(other()).toBe(1);\n});\n${MOVED}`);
      });
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(result.weakened).toBeUndefined();
      expect(process.exitCode).toBe(exitBefore);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it("still refuses an assertion removed and absent from every diff file, including new untracked test files", async () => {
      coderRuns(() => {
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        writeFileSync(join(repo, "tests/sum-extra.test.js"), "it(\"other\", () => {\n  expect(other()).toBe(99);\n});\n");
      });
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(result.weakened).toEqual([expect.objectContaining({ kind: "test-weakened", file: "tests/sum.test.js" })]);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js:2 removes the assertion expect(sum(1, 2)).toBe(3);"));
      expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it.each([
      ["git-ignored", () => { writeFileSync(join(repo, ".gitignore"), "tests/ignored.test.js\n"); git("add", ".gitignore"); git("commit", "-q", "-m", "ignore"); }, "tests/ignored.test.js", MOVED],
      ["binary", () => {}, "tests/binary.test.js", Buffer.from(`\0\x01\x02\n${MOVED}`)],
      [".kj state", () => {}, ".kj/moved.test.js", MOVED],
      [".karajan state", () => {}, ".karajan/moved.test.js", MOVED],
    ])("leaves out an untracked %s file when checking weakened tests", async (_label, setup, target, content) => {
      setup();
      coderRuns(() => {
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        mkdirSync(dirname(join(repo, target)), { recursive: true });
        writeFileSync(join(repo, target), content);
      });
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(result.weakened).toEqual([expect.objectContaining({ kind: "test-weakened", file: "tests/sum.test.js" })]);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("tests/sum.test.js:2 removes the assertion expect(sum(1, 2)).toBe(3);"));
      expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });

    it("accepts a move to a new untracked test file while ignored, binary, .kj and .karajan untracked files are present", async () => {
      writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
      git("add", ".gitignore");
      git("commit", "-q", "-m", "ignore");
      coderRuns(() => {
        writeFileSync(join(repo, "tests/sum.test.js"), DROPPED);
        writeFileSync(join(repo, "tests/sum-extra.test.js"), MOVED);
        writeFileSync(join(repo, "ignored.txt"), "MARKER_IGNORED_HU5926\n");
        writeFileSync(join(repo, "fixture.bin"), Buffer.from([0, 1, 2]));
        mkdirSync(join(repo, ".kj"), { recursive: true });
        writeFileSync(join(repo, ".kj/scratch.test.js"), "expect(1).toBe(1);\n");
        mkdirSync(join(repo, ".karajan"), { recursive: true });
        writeFileSync(join(repo, ".karajan/scratch.test.js"), "expect(1).toBe(1);\n");
      });
      const result = await codeCommand({ task: "t", config: config(), logger });
      expect(result.ok).toBe(true);
      expect(result.weakened).toBeUndefined();
      expect(process.exitCode).toBe(exitBefore);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("The work is in the tree"));
    });
  });
});
