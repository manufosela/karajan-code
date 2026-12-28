// HU-6233: kj code fails and keeps the card's state when its coder changed no file.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { cardState } from "../../src/hu/card-flow.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));

const [{ createAgent }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/code.js"),
]);

const CARD_ID = "HU-6233";
const BRANCH = `feat/${CARD_ID}-changed-nothing`;
const TEST_PATH = "tests/app.test.js";
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(1).toBe(2); });\n";

let repo, plansDir, cwd0, exit0, plans0, logger, printed;

const mkTmp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const sha = (body) => createHash("sha256").update(body).digest("hex");
const put = (rel, body, root = repo) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const gitIn = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: isolatedGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
const git = (...args) => gitIn(repo, ...args);
const cfg = (projectDir = repo) => ({
  projectDir, coder: "claude", development: { methodology: "tdd" },
  roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy" } },
});
const writeContract = () => {
  put(TEST_PATH, TEST_BODY);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, ranBy: "agy", red: "verified", files: [{ path: TEST_PATH, sha256: sha(TEST_BODY) }],
  }));
};
const mockCoder = (fn, output = "done") => {
  createAgent.mockReturnValue({
    runTask: vi.fn(async () => { fn(); return { ok: true, output, exitCode: 0, provider: "claude" }; }),
  });
};
const logText = (spy) => spy.mock.calls.flat().join("\n");

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, undefined];
  [repo, plansDir] = [mkTmp("kj-hu6233-"), mkTmp("kj-hu6233-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = { ...createNoopLoggerWithContext(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  printed = [];
  vi.spyOn(console, "log").mockImplementation((m) => printed.push(String(m)));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "tester");
  git("config", "user.email", "tester@example.com");
  put(".gitignore", "*.log\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/app.js", "export const MARKER_V = 'BASE';\n");
  put("tests/existing.test.js", "import { expect, it } from 'vitest';\nit('keep', () => { expect(1).toBe(1); });\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-qb", BRANCH);
  process.chdir(repo);
  await savePlan(repo, {
    planId: "p-6233", version: 2,
    hus: [{ id: "hu_6233", short_id: CARD_ID, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }],
  });
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(plansDir, { recursive: true, force: true });
});

describe("kj code when its coder changed no file (HU-6233)", () => {
  it.each([
    ["without --card", {}],
    ["with --card", { card: CARD_ID }],
  ])("fails %s, prints the end of the coder's answer, omits 'The work is in the tree', and exits 1", async (_label, flags) => {
    if (flags.card) writeContract();
    const answer = `${Array.from({ length: 35 }, (_, i) => `line ${i}`).join("\n")}\nMARKER_ANSWER_END`;
    mockCoder(() => {}, answer);
    const result = await codeCommand({ task: "MARKER_TASK", config: cfg(), logger, flags: { ...flags, brief: true } });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/changed no file/i);
    expect(process.exitCode).toBe(1);
    expect(logText(logger.error)).toMatch(/changed no file/i);
    expect(printed.join("\n")).toContain("MARKER_ANSWER_END");
    expect(logText(logger.info)).not.toContain("The work is in the tree");
  });

  it("keeps the card in its pre-code state and names kj code --card <id> when no file changed", async () => {
    writeContract();
    const before = await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" });
    mockCoder(() => {}, "MARKER_NO_WRITE");
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    const after = await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" });
    expect(before).toBe("red_checked");
    expect(after).toBe(before);
    expect(after).not.toBe("code_written");
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(result.error).toMatch(/changed no file/i);
    expect(result.error).toContain(`kj code --card ${CARD_ID}`);
    expect(logText(logger.error)).toContain(`kj code --card ${CARD_ID}`);
  });

  it.each([
    ["a git-ignored file", () => put("ignored.log", "MARKER_IGNORED\n"), null],
    ["a file under .karajan", () => put(".karajan/scratch.txt", "MARKER_KARAJAN\n"), null],
    ["a file under .kj", () => put(".kj/scratch.txt", "MARKER_KJ\n"), null],
    ["staging a pre-existing change", () => git("add", "src/app.js"), () => put("src/app.js", "export const MARKER_V = 'PRE';\n")],
  ])("treats %s alone as no file changed", async (_label, act, prepare) => {
    if (prepare) prepare();
    mockCoder(act, "MARKER_IGNORED_ONLY");
    const result = await codeCommand({ task: "MARKER_TASK", config: cfg(), logger });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/changed no file/i);
    expect(process.exitCode).toBe(1);
    expect(logText(logger.info)).not.toContain("The work is in the tree");
  });

  it.each([
    ["a pre-modified file whose bytes change again", () => put("src/app.js", "export const MARKER_V = 'AFTER';\n"), () => put("src/app.js", "export const MARKER_V = 'BEFORE';\n")],
    ["a deleted file", () => rmSync(join(repo, "src/app.js")), null],
    ["a created and committed file", () => { put("src/new.js", "export const MARKER_NEW = 1;\n"); git("add", "src/new.js"); git("commit", "-qm", "feat: MARKER_COMMIT"); }, null],
  ])("counts %s as a change and behaves as today", async (_label, act, prepare) => {
    if (prepare) prepare();
    mockCoder(act, "MARKER_CHANGED");
    const result = await codeCommand({ task: "MARKER_TASK", config: cfg(), logger });
    expect(result.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(logText(logger.info)).toContain("The work is in the tree. Review it before committing");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("moves the card to code_written with the usual message and exit code when a file changed", async () => {
    writeContract();
    mockCoder(() => put("src/app.js", "export const MARKER_V = 'CODED';\n"), "MARKER_CODED");
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } });
    expect(result.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(logText(logger.info)).toContain("The work is in the tree. Review it before committing");
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("code_written");
  });

  it("--cycle stops with 'changed no file' and launches nothing when no file changed and there is no dispute", async () => {
    writeContract();
    const launch = vi.fn(async () => ({ ok: true }));
    mockCoder(() => {}, "MARKER_CYCLE_NOOP");
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    const hop = readCardEvents(repo, CARD_ID).findLast((e) => !e.start);
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(launch).not.toHaveBeenCalled();
    expect(hop).toMatchObject({ stop: "anomaly", next: null, reason: expect.stringMatching(/changed no file/i) });
    expect(logText(logger.info)).not.toContain("The work is in the tree");
  });

  it("--cycle stops as an anomaly mentioning commit when the coder creates a file and commits it itself", async () => {
    writeContract();
    const launch = vi.fn(async () => ({ ok: true }));
    mockCoder(() => {
      put("src/self-committed.js", "export const MARKER_SELF_COMMIT = 1;\n");
      git("add", "src/self-committed.js");
      git("commit", "-qm", "feat: MARKER_SELF_COMMIT");
    }, "MARKER_CYCLE_COMMIT");
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    const hop = readCardEvents(repo, CARD_ID).findLast((e) => !e.start);
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(launch).not.toHaveBeenCalled();
    expect(hop).toMatchObject({ stop: "anomaly", next: null, reason: expect.stringMatching(/commit/i) });
  });

  it.each([
    ["a DISPUTE_RULE dispute", "kj solomon --cycle", JSON.stringify({ dispute: { against: "tester", target: TEST_PATH, position: "MARKER_DISPUTE" } })],
    ["a tests request", `kj test --card ${CARD_ID} --retry --cycle`, JSON.stringify({ tests: [{ file: "tests/existing.test.js", why: "MARKER_TESTS_REQ" }] })],
  ])("--cycle routes %s to %s without any file changed", async (_label, expectedCmd, reply) => {
    writeContract();
    const launch = vi.fn(async () => ({ ok: true }));
    mockCoder(() => {}, reply);
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    expect(result.ok).toBe(true);
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ command: expectedCmd }));
  });

  it("--retry whose answer says in prose that the finding is wrong treats it as no file changed, not a dispute", async () => {
    writeContract();
    git("add", TEST_PATH);
    put("src/app.js", "export const MARKER_V = 'STAGE_1';\n");
    git("add", "src/app.js");
    await saveVerdict(repo, git("diff", "--cached"), {
      verdict: "rejected", reviewer: "codex", branch: BRANCH, unanchored: [],
      issues: [{ id: "R-1", severity: "high", file: "src/app.js", line: 1, description: "MARKER_FINDING", suggested_fix: "fix" }],
    });
    mockCoder(() => {}, "Finding R-1 is wrong and no code change is needed. MARKER_PROSE_DISPUTE");
    const result = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, retry: true } });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/changed no file/i);
    expect(result.error).not.toMatch(/dispute/i);
    expect(process.exitCode).toBe(1);
    expect(logText(logger.info)).not.toContain("The work is in the tree");
    expect(printed.join("\n")).toContain("MARKER_PROSE_DISPUTE");
  });

  it("tells no-change and created-file apart in a repository with no commit yet without crashing", async () => {
    const unborn = mkTmp("kj-hu6233-unborn-");
    try {
      gitIn(unborn, "init", "-q", "-b", "main");
      gitIn(unborn, "config", "user.name", "tester");
      gitIn(unborn, "config", "user.email", "tester@example.com");
      process.chdir(unborn);
      mockCoder(() => {}, "MARKER_UNBORN_NOOP");
      const noChange = await codeCommand({ task: "MARKER_UNBORN", config: cfg(unborn), logger });
      process.exitCode = undefined;
      mockCoder(() => put("created.js", "export const MARKER_U = 1;\n", unborn), "MARKER_UNBORN_WROTE");
      const withFile = await codeCommand({ task: "MARKER_UNBORN", config: cfg(unborn), logger });
      expect(noChange.ok).toBe(false);
      expect(noChange.error).toMatch(/changed no file/i);
      expect(withFile.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
    } finally {
      process.chdir(repo);
      rmSync(unborn, { recursive: true, force: true });
    }
  });

  it("outside a git repository cannot compare and behaves as today", async () => {
    const outside = mkTmp("kj-hu6233-outside-");
    try {
      process.chdir(outside);
      mockCoder(() => {}, "MARKER_OUTSIDE");
      const result = await codeCommand({ task: "MARKER_OUTSIDE", config: cfg(outside), logger });
      expect(result.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
      expect(logText(logger.info)).toContain("The work is in the tree. Review it before committing");
      expect(logger.error).not.toHaveBeenCalled();
    } finally {
      process.chdir(repo);
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
