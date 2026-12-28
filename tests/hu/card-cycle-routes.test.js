// HU-5923 (ADR 0090): card-cycle routing for kj test and kj code — export-gap routing without loops, kj test --retry
// routing to kj code vs kj code --retry, unstaged and note guards, and step anomaly routes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { cycleHop, launchStep } from "../../src/hu/card-cycle.js";
import { readGap } from "../../src/commands/export-gap.js";
import { cycleCode, cycleTest } from "../../src/hu/card-cycle-steps.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"),
]);

const [CARD_ID, BRANCH, TEST, SRC] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";
const TEST_GAP_ONE = "import { expect, it } from 'vitest';\nit('MARKER_GAP_ONE', () => { expect(false).toBe(true); });\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (rolesOverride = {}) => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: {
    coder: { provider: "claude", model: "claude-sonnet-4-6" },
    reviewer: { provider: "codex", model: "gpt-5.3-codex" },
    solomon: { provider: "gemini", model: "gemini-3-pro" },
    ...rolesOverride,
  },
});
const writeContract = (body = TEST_V1, red = "verified") => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }], red, at: "2026-12-20T00:00:00.000Z",
  }));
};
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const firstCmd = (launch) => { const spec = launch.mock.calls[0]?.[0]; return typeof spec === "string" ? spec : spec?.command ?? ""; };
const redRunner = () => vi.fn(({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
  return { exitCode: 1, output: "" };
});
const testerDeps = (createAgentFn, launch = mkLaunch()) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  takeCard: vi.fn(), createAgent: createAgentFn, runTestFiles: redRunner(), launch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-routes-"), mkTmp("kj-routes-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_ROUTE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("export gap after kj code routes to kj test --retry and never loops", () => {
  it("launches kj test --retry on an export gap, and kj test --retry launches review even when a gap remains", async () => {
    writeContract();
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async () => {
        put(SRC, "export const MARKER_GAP_ONE = 1;\nexport const MARKER_GAP_TWO = 2;\n");
        return { ok: true, exitCode: 0, output: "done", provider: "claude" };
      }),
    }));
    const [launchCode, launchRetry] = [mkLaunch(), mkLaunch()];
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch: launchCode } });
    const gapBeforeRetry = readGap(dir, CARD_ID).map((g) => g.name);
    const retryAgent = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, TEST_GAP_ONE); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(retryAgent, launchRetry) });
    const gapAfterRetry = readGap(dir, CARD_ID).map((g) => g.name);
    expect(gapBeforeRetry).toEqual(expect.arrayContaining(["MARKER_GAP_ONE", "MARKER_GAP_TWO"]));
    expect(firstCmd(launchCode)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(gapAfterRetry).toEqual(["MARKER_GAP_TWO"]);
    expect(firstCmd(launchRetry)).toBe("kj review --staged --cycle");
  });

  it("launches kj review --staged when kj code leaves no export gap", async () => {
    writeContract();
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async () => {
        put(SRC, "export const MARKER_VAL = 'NO_GAP';\n");
        return { ok: true, exitCode: 0, output: "done", provider: "claude" };
      }),
    }));
    const launch = mkLaunch();
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    expect(readGap(dir, CARD_ID)).toEqual([]);
    expect(firstCmd(launch)).toBe("kj review --staged --cycle");
  });

  it("keeps untracked notes (.md, .txt, .rst, .adoc) unstaged across the export gap: kj code launches kj test --retry and kj test launches review", async () => {
    writeContract();
    const notes = ["notes/scratch.md", "notes/todo.txt", "notes/plan.rst", "notes/memo.adoc"];
    for (const note of notes) put(note, `MARKER_NOTE_${path.extname(note).slice(1).toUpperCase()}\n`);
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async () => { put(SRC, "export const MARKER_NOTE_GAP = 1;\n"); return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }),
    }));
    const [launchCode, launchRetry] = [mkLaunch(), mkLaunch()];
    const rCode = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true, agentNote: "MARKER_NOTE_GAP" }, deps: { launch: launchCode } });
    const stagedAfterCode = git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
    const retryAgent = vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, "import { expect, it } from 'vitest';\nit('MARKER_NOTE_GAP', () => { expect(false).toBe(true); });\n"); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    const rRetry = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(retryAgent, launchRetry) });
    const stagedAfterRetry = git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
    const untracked = git("ls-files", "--others", "--exclude-standard").trim().split("\n").filter(Boolean);
    expect([rCode.cycle.stop, firstCmd(launchCode)]).toEqual([undefined, `kj test --card ${CARD_ID} --retry --cycle`]);
    expect(stagedAfterCode).toEqual([SRC, TEST]);
    expect([rRetry.cycle.stop, firstCmd(launchRetry)]).toEqual([undefined, "kj review --staged --cycle"]);
    expect(stagedAfterRetry).toEqual([SRC, TEST]);
    expect(untracked).toEqual(expect.arrayContaining(notes));
  });
});

describe("kj test --retry routing to kj code vs kj code --retry and staging guards", () => {
  it("launches kj code without --retry from a state admitting kj code, and with --retry when only kj code --retry is legal", async () => {
    writeContract(TEST_V1, "unverified");
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_FIX_TEST" } });
    const [lFresh, lRetry] = [mkLaunch(), mkLaunch()];
    const writeV2 = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_V2\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(writeV2, lFresh) });

    put(SRC, "export const MARKER_VAL = 'ROUND_1';\n");
    git("add", SRC, TEST); git("commit", "-qm", "round 1");
    writeContract(`${TEST_V1}// MARKER_ROUND_2\n`, "verified");
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_FIX_AFTER_R1" } });
    const writeV3 = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// MARKER_V3\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(writeV3, lRetry) });

    expect(firstCmd(lFresh)).toBe(`kj code --card ${CARD_ID} --brief --cycle`);
    expect(firstCmd(lRetry)).toBe(`kj code --card ${CARD_ID} --brief --cycle`); // HU-6262: a committed card's new red is red_again: kj code, no thread handed over
  });

  it("gives kj test --retry --cycle the --task-file text over a ruling note in the last event, and uses the ruling when --task-file is absent", async () => {
    const taskFile = path.join(plansDir, "retry-task.md");
    fs.writeFileSync(taskFile, "MARKER_TASK_FILE_BODY\n");
    const prompts = [];
    const capture = (tag) => vi.fn(() => ({
      runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    writeContract(TEST_V1, "unverified");
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_RULING_BODY" } });
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true, taskFile }, deps: testerDeps(capture("MARKER_T1")) });
    writeContract(TEST_V1, "unverified");
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_RULING_BODY" } });
    await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(capture("MARKER_T2")) });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("MARKER_TASK_FILE_BODY");
    expect(prompts[0]).not.toContain("MARKER_RULING_BODY");
    expect(prompts[1]).toContain("MARKER_RULING_BODY");
    expect(prompts[1]).not.toContain("MARKER_TASK_FILE_BODY");
  });

  it("stops on unverified red and launches kj code on verified red when kj test --retry edits one of two pending test files with no implementation in the tree", async () => {
    writeContract(TEST_V1, "unverified");
    put("src/extra.spec.js", "import { expect, it } from 'vitest';\nit('MARKER_EXTRA_PENDING', () => { expect(false).toBe(true); });\n");
    const [lUnverified, lVerified] = [mkLaunch(), mkLaunch()];
    const edit = (tag) => vi.fn(() => ({
      runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }),
    }));
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_FIX_UNVERIFIED" } });
    const unverified = await testAuthorCommand({
      config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true },
      deps: { ...testerDeps(edit("MARKER_EDIT_1"), lUnverified), pinnedCommands: vi.fn(async () => ({ test: "vitest" })) },
    });
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: "MARKER_FIX_VERIFIED" } });
    const verified = await testAuthorCommand({
      config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true },
      deps: testerDeps(edit("MARKER_EDIT_2"), lVerified),
    });
    expect(lUnverified).not.toHaveBeenCalled();
    expect(unverified.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(verified.ok).toBe(true);
    expect(firstCmd(lVerified)).toMatch(new RegExp(`^kj code --card ${CARD_ID} --brief\\b`));
    expect(firstCmd(lVerified)).not.toContain("review");
  });

  it("stops as an anomaly naming unstaged implementation changes on kj test --retry --cycle, and launches review once all implementation is staged even with unstaged tests", async () => {
    writeContract();
    put("src/new-impl.js", "export const MARKER_NEW = 1;\n");
    put("tests/other.test.js", "import { expect, it } from 'vitest';\nit('MARKER_OTHER', () => { expect(1).toBe(1); });\n");
    const runRetry = (tag, launch) => {
      appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: `MARKER_RULING_${tag}` } });
      const agent = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
      return testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(agent, launch) });
    };
    const [lNew, lEdit, lOk] = [mkLaunch(), mkLaunch(), mkLaunch()];
    const rNew = await runRetry("MARKER_UNSTAGED_NEW", lNew);
    put(SRC, "export const MARKER_VAL = 'STAGED_BASE';\n");
    git("add", "src/new-impl.js", SRC);
    put(SRC, "export const MARKER_VAL = 'EDITED_ON_TOP';\n");
    const rEdit = await runRetry("MARKER_UNSTAGED_EDIT", lEdit);
    git("add", SRC, TEST);
    const rOk = await runRetry("MARKER_ALL_STAGED", lOk);
    expect(lNew).not.toHaveBeenCalled();
    expect(rNew.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining("src/new-impl.js") });
    expect(rNew.cycle.reason).not.toContain("tests/other.test.js");
    expect(rNew.cycle.reason).not.toContain(TEST);
    expect(lEdit).not.toHaveBeenCalled();
    expect(rEdit.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining(SRC) });
    expect(rEdit.cycle.reason).not.toContain("src/new-impl.js");
    expect(rEdit.cycle.reason).not.toContain("tests/other.test.js");
    expect(rEdit.cycle.reason).not.toContain(TEST);
    expect(rOk.cycle.stop).toBeUndefined();
    expect(firstCmd(lOk)).toBe("kj review --staged --cycle");
    expect(git("diff", "--cached", "--", TEST)).toContain("MARKER_ALL_STAGED");
  });

  it("treats untracked notes, dirty tracked notes and untracked .json alike in kj code and kj test", async () => {
    git("checkout", "-q", "main");
    put("notes/tracked.md", "MARKER_TRACKED_BASE\n");
    git("add", "notes/tracked.md"); git("commit", "-qm", "tracked note");
    git("checkout", "-qB", BRANCH);
    writeContract();
    put("notes/scratch.md", "MARKER_UNTRACKED_NOTE\n");
    const runTestRetry = (tag, launch) => {
      appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: `MARKER_NOTE_${tag}` } });
      const agent = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
      return testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(agent, launch) });
    };
    const runCode = (tag, launch) => {
      createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => { put(SRC, `export const MARKER_VAL = '${tag}';\n`); return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }) }));
      return codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true, agentNote: tag }, deps: { launch } });
    };
    const [lTestNoCode, lCodeClean, lTestClean, lCodeTracked, lTestTracked, lCodeJson, lTestJson] = Array.from({ length: 7 }, mkLaunch);
    const rTestNoCode = await runTestRetry("MARKER_NO_CODE", lTestNoCode);
    const rCodeClean = await runCode("MARKER_CODE_CLEAN", lCodeClean);
    const rTestClean = await runTestRetry("MARKER_TEST_CLEAN", lTestClean);
    put("notes/tracked.md", "MARKER_TRACKED_EDIT\n");
    const rCodeTracked = await runCode("MARKER_CODE_TRACKED", lCodeTracked);
    const rTestTracked = await runTestRetry("MARKER_TEST_TRACKED", lTestTracked);
    git("checkout", "--", "notes/tracked.md");
    put("extra.json", '{"marker":"MARKER_UNTRACKED_JSON"}\n');
    const rCodeJson = await runCode("MARKER_CODE_JSON", lCodeJson);
    const rTestJson = await runTestRetry("MARKER_TEST_JSON", lTestJson);
    expect(rTestNoCode.cycle.stop).toBeUndefined();
    expect(firstCmd(lTestNoCode)).toMatch(new RegExp(`^kj code --card ${CARD_ID} --brief\\b`));
    expect([rCodeClean.cycle.stop, firstCmd(lCodeClean)]).toEqual([undefined, "kj review --staged --cycle"]);
    expect([rTestClean.cycle.stop, firstCmd(lTestClean)]).toEqual([undefined, "kj review --staged --cycle"]);
    expect(git("diff", "--cached", "--name-only")).not.toContain("notes/scratch.md");
    expect([lCodeTracked.mock.calls.length, lTestTracked.mock.calls.length]).toEqual([0, 0]);
    expect(rCodeTracked.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining("notes/tracked.md") });
    expect(rCodeTracked.cycle.reason).not.toContain("notes/scratch.md");
    expect(rTestTracked.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining("notes/tracked.md") });
    expect(rTestTracked.cycle.reason).not.toContain("notes/scratch.md");
    expect([lCodeJson.mock.calls.length, lTestJson.mock.calls.length]).toEqual([0, 0]);
    expect(rCodeJson.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining("extra.json") });
    expect(rCodeJson.cycle.reason).not.toContain("notes/scratch.md");
    expect(rTestJson.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining("extra.json") });
    expect(rTestJson.cycle.reason).not.toContain("notes/scratch.md");
  });

  it("stops kj code --cycle as an anomaly naming the changed paths when the coder answers with a dispute and edits a file, and routes a clean dispute to Solomon", async () => {
    writeContract();
    const run = async (sideEffect, body) => {
      createAgent.mockImplementation(() => ({
        runTask: vi.fn(async () => { sideEffect(); return { ok: true, exitCode: 0, output: JSON.stringify({ dispute: body }), provider: "claude" }; }),
      }));
      const launch = mkLaunch();
      const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
      return { res, launch };
    };
    const onTest = await run(() => put(TEST, `${TEST_V1}// MARKER_DISPUTE_TEST_EDIT\n`), { against: "tester", target: TEST, position: "MARKER_POS_TEST" });
    writeContract();
    const onImpl = await run(() => { put(SRC, "export const MARKER_VAL = 'MARKER_DISPUTE_EDIT';\n"); put("src/extra.js", "const MARKER_EXTRA = 1;\n"); }, { against: "reviewer", finding: "R-1", position: "MARKER_POS_IMPL" });
    git("checkout", "--", SRC); fs.rmSync(path.join(dir, "src/extra.js"));
    const clean = await run(() => {}, { against: "tester", target: TEST, position: "MARKER_POS_CLEAN" });
    expect(onTest.launch).not.toHaveBeenCalled();
    expect(onTest.res.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringContaining(TEST) });
    expect(onImpl.launch).not.toHaveBeenCalled();
    expect(onImpl.res.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(onImpl.res.cycle.reason).toContain(SRC);
    expect(onImpl.res.cycle.reason).toContain("src/extra.js");
    expect(clean.res.cycle.stop).toBeUndefined();
    expect(firstCmd(clean.launch)).toBe("kj solomon --cycle");
  });

  it("stops kj code --retry --cycle as an anomaly naming unstaged implementation changes when the coder edits another file, ignores unstaged tests, and stages A when edited", async () => {
    writeContract(); put("tests/other.test.js", "import { expect, it } from 'vitest';\nit('MARKER_OTHER', () => { expect(1).toBe(1); });\n");
    const run = async (edit, agentNote) => {
      createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => { edit(); return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }) }));
      const launch = mkLaunch();
      return { res: await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true, agentNote }, deps: { launch } }), launch };
    };
    put(SRC, "export const MARKER_VAL = 'MARKER_UNSTAGED_A';\n");
    const rNoGap = await run(() => put("src/b.js", "const MARKER_B = 1;\n"), "MARKER_NOTE_1");
    const rGap = await run(() => put("src/b.js", "export const MARKER_GAP_B = 1;\n"), "MARKER_NOTE_2");
    const gapNames = readGap(dir, CARD_ID).map((g) => g.name); git("add", SRC); git("rm", "-q", "--cached", "--ignore-unmatch", TEST);
    const rTests = await run(() => put("src/b.js", "const MARKER_B_CLEAN = 1;\n"), "MARKER_NOTE_3");
    put(SRC, "export const MARKER_VAL = 'MARKER_UNSTAGED_A2';\n");
    const rSelf = await run(() => put(SRC, "export const MARKER_VAL = 'MARKER_CODED_A';\n"), "MARKER_NOTE_4");
    expect([rNoGap.launch.mock.calls.length, rGap.launch.mock.calls.length, gapNames]).toEqual([0, 0, ["MARKER_GAP_B"]]);
    expect(rNoGap.res.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringMatching(/^(?=.*src\/feature\.js)(?=.*\bstage\b.*\bby name)/is) });
    expect(rNoGap.res.cycle.reason).toContain("kj review --staged --cycle");
    expect(rNoGap.res.cycle.reason).not.toMatch(/src\/b\.js|tests\/other\.test\.js|tests\/feature\.test\.js/);
    expect(rGap.res.cycle).toMatchObject({ next: null, stop: "anomaly", reason: expect.stringMatching(/^(?=.*src\/feature\.js)(?=.*\bstage\b.*\bby name)/is) });
    expect(rGap.res.cycle.reason).toMatch(new RegExp(`stage\\b.*kj test --card ${CARD_ID} --retry --cycle`, "is"));
    expect(rGap.res.cycle.reason).not.toContain("kj review");
    expect([rTests.res.cycle.stop, firstCmd(rTests.launch), rSelf.res.cycle.stop, firstCmd(rSelf.launch)]).toEqual([undefined, "kj review --staged --cycle", undefined, "kj review --staged --cycle"]);
    expect(git("diff", "--cached", "--", SRC)).toContain("MARKER_CODED_A");
  });
});

describe("cycle step wrappers stop as anomaly on direct failures", () => {
  it("stops as anomaly for unverified red in cycleTest and no file change in cycleCode", async () => {
    const launch = mkLaunch();
    const rTest = await cycleTest({ config: cfg(), flags: { card: "HU-T" }, deps: { launch }, run: async () => ({ ok: true, red: "unverified", files: [{ path: TEST }], ranBy: "gemini", tester: { model: "gemini-3-pro" } }) });
    const rCode = await cycleCode({ config: cfg(), flags: { card: "HU-C" }, deps: { launch }, run: async () => ({ ok: true, output: "done", provider: "claude" }) });
    expect(launch).not.toHaveBeenCalled();
    expect(rTest.cycle).toMatchObject({ stop: "anomaly" });
    expect(rCode.cycle).toMatchObject({ stop: "anomaly" });
  });

  it("stops the chain as an anomaly naming the command and exit code when a real child process exits non-zero without writing an event", async () => {
    let childResult = null;
    const res = await cycleHop({
      projectDir: dir,
      cardId: CARD_ID,
      hop: { command: `kj test --card ${CARD_ID} --cycle`, agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified" },
      next: "review",
      launch: ({ args, cwd }) => {
        childResult = launchStep({ args: [...args, "--MARKER_UNKNOWN_OPT"], cwd });
        return childResult;
      },
    });
    const events = readCardEvents(dir, CARD_ID);
    expect(childResult).toMatchObject({ ok: true, signal: null });
    expect(childResult.exitCode).toBeGreaterThan(0);
    expect(res).toMatchObject({ next: "kj review --staged --cycle", stop: "anomaly" });
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ stop: "anomaly" });
    expect(events[1].reason).toContain("kj review --staged --cycle");
    expect(events[1].reason).toContain(String(childResult.exitCode));
  });
});
