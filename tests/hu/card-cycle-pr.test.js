// HU-5937, delivery 5 of 5 (ADR 0090): kj pr --cycle, side-filtered PR findings, thread disputes for coder & tester, and docs.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH, CARD, PR_URL, SRC, TEST, TEST_V1, mkLaunch, mkThread, roleFn, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { CYCLE_COMMANDS, currentChain, headOf, launchStep, stepArgs } from "../../src/hu/card-cycle.js";
import { cyclePr } from "../../src/hu/card-cycle-pr.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { backToSide } from "../../src/review/pr-threads.js";
import { handedThreads, handedTo, sideFindings } from "../../src/review/retry-brief.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));

const [{ createAgent }, { prCommand }, { codeCommand }, { testAuthorCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/pr.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/test-author.js"),
]);

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
let fx;

beforeEach(async () => { fx = await setupPrCycleFixture(); });
afterEach(() => { fx.cleanup(); });

describe("HU-5937 delivery 5: kj pr --cycle and thread routing", () => {
  it("defines CYCLE_COMMANDS.pr with --base propagation and registers --cycle on kj pr", async () => {
    const program = new Command();
    registerMeta(program, { pkgVersion: "0.0.0-test" });
    const prCmd = program.commands.find((c) => c.name() === "pr");
    expect(CYCLE_COMMANDS.pr(CARD)).toBe(`kj pr --card ${CARD} --cycle`);
    expect(stepArgs("pr", CARD, "develop")).toEqual(["kj", "pr", "--card", CARD, "--cycle", "--base", "develop"]);
    expect(prCmd.options.map((o) => o.long)).toContain("--cycle");
    expect(backToSide("no pushed, approved commit")).toBe(true);
    expect(backToSide("a security finding")).toBe(false);
    await expect(prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true }, deps: { runRole: roleFn(), launch: mkLaunch() } })).rejects.toThrow();
    expect(readCardEvents(fx.repo, CARD).at(-1)).toMatchObject({ command: `kj pr --card ${CARD} --cycle`, outcome: "failed", stop: "anomaly", next: null });
    await expect(cyclePr({ config: fx.cfg(), flags: { card: CARD }, run: async () => { throw new Error("MARKER_CYCLE_PR"); } })).rejects.toThrow("MARKER_CYCLE_PR");
    expect(readCardEvents(fx.repo, CARD).at(-1)).toMatchObject({ stop: "anomaly", reason: "MARKER_CYCLE_PR" });
    expect(currentChain(fx.repo, CARD)).toEqual([]);
  });

  it("ends done with the PR URL when no threads are open, and hands tester threads over before coder threads", async () => {
    await fx.commitApproved("feat: MARKER_NEW_PR", { [SRC]: "export const a = 1;\n" });
    const lNew = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lNew } });
    const evNew = readCardEvents(fx.repo, CARD).at(-1);
    const exitNew = process.exitCode;

    fx.writeContract();
    const head1 = await fx.commitApproved("feat: MARKER_BOTH_SIDES", { [SRC]: "export const a = 2;\n", [TEST]: TEST_V1 });
    const tTest = mkThread("PRRT_10", TEST), tCode = mkThread("PRRT_20", SRC);
    fx.openPrFixture([tTest, tCode]);
    const lTester = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lTester } });
    const evTester = readCardEvents(fx.repo, CARD).at(-1);

    fx.writeFx({ threads: [{ ...tTest, isResolved: true }, tCode] });
    const lCoder = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lCoder } });
    const evCoder = readCardEvents(fx.repo, CARD).at(-1);

    expect(lNew).not.toHaveBeenCalled();
    expect(exitNew).toBe(0);
    expect(evNew).toMatchObject({ command: `kj pr --card ${CARD} --cycle`, stop: "done", next: null });
    expect(evNew.reason).toContain(PR_URL);
    expect(lTester.mock.calls[0][0].command).toBe(`kj test --card ${CARD} --retry --cycle --base main`);
    expect(evTester).toMatchObject({ threads: [{ id: "PRRT_10", side: "tester" }], head: head1, next: `kj test --card ${CARD} --retry --cycle --base main` });
    expect(lCoder.mock.calls[0][0].command).toBe(`kj code --card ${CARD} --brief --retry --cycle --base main`);
    expect(evCoder).toMatchObject({ threads: [{ id: "PRRT_20", side: "coder" }], head: head1, next: `kj code --card ${CARD} --brief --retry --cycle --base main` });
    expect(headOf(fx.repo)).toBe(head1);
    expect(currentChain(fx.repo, CARD).at(-1)).toMatchObject({ threads: [{ id: "PRRT_20", side: "coder" }] });
  });

  it("hands an open review thread over and launches its side retry right after creating a new PR", async () => {
    const head = await fx.commitApproved("feat: MARKER_NEW_WITH_THREAD", { [SRC]: "export const a = 1;\n" });
    fx.writeFx({ threads: [mkThread("PRRT_NEW", SRC)] });
    const lCreated = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lCreated } });
    const ev = readCardEvents(fx.repo, CARD).at(-1);
    expect(lCreated.mock.calls[0]?.[0]?.command).toBe(`kj code --card ${CARD} --brief --retry --cycle --base main`);
    expect(ev).toMatchObject({ threads: [{ id: "PRRT_NEW", side: "coder" }], head, next: `kj code --card ${CARD} --brief --retry --cycle --base main` });
  });

  it("hands a thread over twice before stopping as human with its address, and stops as human on re-dispute or person wait", async () => {
    await fx.commitApproved("feat: MARKER_START", { [SRC]: "export const a = 1;\n" });
    const tLoop = mkThread("PRRT_30", SRC, { url: `${PR_URL}#discussion_r30` });
    fx.openPrFixture([tLoop]);
    const [l1, l2, l3] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: l1 } });
    await fx.commitApproved("fix: MARKER_MISSES", { "src/other.js": "export const b = 1;\n" });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: l2 } });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: l3 } });
    const evTwice = readCardEvents(fx.repo, CARD).at(-1);

    const tDispute = mkThread("PRRT_40", SRC, { url: `${PR_URL}#discussion_r40` });
    fx.writeFx({ threads: [tDispute] });
    appendCardEvent(fx.repo, CARD, { stop: "human", reason: "MARKER_RESET" });
    const askSolomon = vi.fn(async () => ({ ruling: "reject", reasoning: "MARKER_STILL_BAD" }));
    const [ld1, ld2, ld3] = [mkLaunch(), mkLaunch(), mkLaunch()];
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: ld1, askSolomon } });
    appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --brief --retry --cycle`, dispute: { against: "reviewer", finding: "PRRT_40", position: "MARKER_POS_1" } });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: ld2, askSolomon } });
    const evBack = readCardEvents(fx.repo, CARD).at(-1);
    appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --brief --retry --cycle`, dispute: { against: "reviewer", finding: "PRRT_40", position: "MARKER_POS_2" } });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: ld3, askSolomon } });
    const evRedispute = readCardEvents(fx.repo, CARD).at(-1);

    appendCardEvent(fx.repo, CARD, { stop: "human", reason: "MARKER_RESET_2" });
    const tPerson = mkThread("PRRT_50", SRC, { url: `${PR_URL}#discussion_r50` });
    fx.writeFx({ threads: [tPerson] });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: mkLaunch() } });
    appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --brief --retry --cycle`, dispute: { against: "reviewer", finding: "PRRT_50", position: "MARKER_POS_H" } });
    const lHuman = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lHuman, askSolomon: async () => ({ ruling: "human", reasoning: "MARKER_ASK_HUMAN" }) } });
    const evHuman = readCardEvents(fx.repo, CARD).at(-1);

    expect([l1.mock.calls.length, l2.mock.calls.length, l3.mock.calls.length]).toEqual([1, 1, 0]);
    expect(evTwice).toMatchObject({ stop: "human", next: null });
    expect(evTwice.reason).toContain(tLoop.url);
    expect([ld1.mock.calls.length, ld2.mock.calls.length, ld3.mock.calls.length]).toEqual([1, 1, 0]);
    expect(evBack).toMatchObject({ threads: [{ id: "PRRT_40", side: "coder" }], next: `kj code --card ${CARD} --brief --retry --cycle --base main` });
    expect(evRedispute).toMatchObject({ stop: "human", next: null });
    expect(evRedispute.reason).toContain(tDispute.url);
    expect(lHuman).not.toHaveBeenCalled();
    expect(evHuman).toMatchObject({ stop: "human", next: null });
    expect(evHuman.reason).toContain(tPerson.url);
  });

  it("filters PR findings by handed-over side with --cycle, keeps kj code --retry without --cycle unchanged", async () => {
    fx.writeContract();
    const head = await fx.commitApproved("feat: MARKER_FINDINGS", { [SRC]: "export const a = 1;\n", [TEST]: TEST_V1 });
    const [tCode, tTest, tOther] = [mkThread("PRRT_C1", SRC), mkThread("PRRT_T1", TEST), mkThread("PRRT_U1", "src/u.js")];
    fx.openPrFixture([tCode, tTest, tOther]);
    appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: [{ id: "PRRT_C1", side: "coder" }, { id: "PRRT_T1", side: "tester" }], head });

    const prompts = { codeCycle: "", testCycle: "", codePlain: "" };
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.last = prompt; return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }) }));
    await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true }, deps: { launch: mkLaunch() } });
    prompts.codeCycle = prompts.last;
    await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true } });
    prompts.codePlain = prompts.last;

    const testerAgent = vi.fn(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.testCycle = prompt; fx.put(TEST, `${TEST_V1}// MARKER_T\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
    const runTestFiles = vi.fn(({ args, cwd }) => {
      writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["red"] }] }] }));
      return { exitCode: 1, output: "" };
    });
    await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: testerAgent, runTestFiles, launch: mkLaunch() } });

    expect([...handedTo(fx.repo, CARD, "coder")]).toEqual(["PRRT_C1"]);
    expect([...handedTo(fx.repo, CARD, "tester")]).toEqual(["PRRT_T1"]);
    expect(prompts.codeCycle).toMatch(/<pr-findings-[0-9a-f]+>[\s\S]*MARKER_BODY_PRRT_C1[\s\S]*<\/pr-findings-[0-9a-f]+>/);
    expect(prompts.codeCycle).not.toContain("MARKER_BODY_PRRT_T1");
    expect(prompts.codeCycle).not.toContain("MARKER_BODY_PRRT_U1");
    expect(prompts.testCycle).toMatch(/<pr-findings-[0-9a-f]+>[\s\S]*MARKER_BODY_PRRT_T1[\s\S]*<\/pr-findings-[0-9a-f]+>/);
    expect(prompts.testCycle).not.toContain("MARKER_BODY_PRRT_C1");
    expect(prompts.testCycle).not.toContain("MARKER_BODY_PRRT_U1");
    expect(prompts.codePlain).toContain("MARKER_BODY_PRRT_C1");
    expect(prompts.codePlain).toContain("MARKER_BODY_PRRT_T1");
    expect(prompts.codePlain).toContain("MARKER_BODY_PRRT_U1");
  });

  it("refuses kj test --retry --cycle and kj code --retry --cycle before starting when GitHub fails to return handed threads", async () => {
    fx.writeContract();
    const head = await fx.commitApproved("feat: MARKER_GH_ERR", { [SRC]: "export const a = 1;\n", [TEST]: TEST_V1 });
    fx.openPrFixture([mkThread("PRRT_ET", TEST), mkThread("PRRT_EC", SRC)]);
    fx.writeFx({ threadsError: "MARKER_GH_FAIL" });
    appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: [{ id: "PRRT_ET", side: "tester" }, { id: "PRRT_EC", side: "coder" }], head });
    fx.put("note.md", "MARKER_NOTE\n");
    const [testerAgent, lTest, lCode] = [vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, exitCode: 0, output: "done", provider: "gemini" })) })), mkLaunch(), mkLaunch()];
    createAgent.mockReset();
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => ({ ok: true, exitCode: 0, output: "done", provider: "claude" })) }));

    const rTest = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, taskFile: join(fx.repo, "note.md") }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: testerAgent, launch: lTest } });
    const evTest = readCardEvents(fx.repo, CARD).at(-1);
    const rCode = await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true, agentNote: "MARKER_NOTE" }, deps: { launch: lCode } });
    const evCode = readCardEvents(fx.repo, CARD).at(-1);

    expect(testerAgent).not.toHaveBeenCalled();
    expect(lTest).not.toHaveBeenCalled();
    expect(rTest).toMatchObject({ ok: false, error: expect.stringContaining("MARKER_GH_FAIL"), cycle: { stop: "anomaly", next: null } });
    expect(evTest).toMatchObject({ outcome: "failed", stop: "anomaly", next: null });
    expect(createAgent).not.toHaveBeenCalled();
    expect(lCode).not.toHaveBeenCalled();
    expect(rCode).toMatchObject({ ok: false, error: expect.stringContaining("MARKER_GH_FAIL"), cycle: { stop: "anomaly", next: null } });
    expect(evCode).toMatchObject({ outcome: "failed", stop: "anomaly", next: null });
  });

  it("routes thread disputes from both coder and tester to kj pr --cycle, keeping staged disputes on kj solomon", async () => {
    fx.writeContract();
    const head = await fx.commitApproved("feat: MARKER_DISPUTE", { [SRC]: "export const a = 1;\n", [TEST]: TEST_V1 });
    fx.openPrFixture([mkThread("PRRT_DC", SRC), mkThread("PRRT_DT", TEST)]);
    appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: [{ id: "PRRT_DC", side: "coder" }, { id: "PRRT_DT", side: "tester" }], head });

    const [lCoderThread, lCoderReview, lTesterThread, lTesterDirty] = [mkLaunch(), mkLaunch(), mkLaunch(), mkLaunch()];
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => ({ ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute: { against: "reviewer", finding: "PRRT_DC", position: "MARKER_CODER_THREAD" } }) })) }));
    await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true, base: "main" }, deps: { launch: lCoderThread } });

    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => ({ ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute: { against: "reviewer", finding: "R-1", position: "MARKER_CODER_STAGED" } }) })) }));
    await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true, base: "main" }, deps: { launch: lCoderReview } });

    const mkTesterDeps = (edit, launch) => ({
      assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), launch,
      createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { if (edit) fx.put(TEST, `${TEST_V1}// MARKER_DIRTY\n`); return { ok: true, exitCode: 0, provider: "gemini", output: JSON.stringify({ dispute: { against: "reviewer", finding: "PRRT_DT", position: "MARKER_TESTER_THREAD" } }) }; }) })),
    });
    const resTester = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: mkTesterDeps(false, lTesterThread) });
    const evTester = readCardEvents(fx.repo, CARD).at(-1);
    const resDirty = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: mkTesterDeps(true, lTesterDirty) });

    expect(lCoderThread.mock.calls[0][0].command).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(lCoderReview.mock.calls[0][0].command).toBe("kj solomon --cycle");
    expect(resTester.ok).toBe(true);
    expect(evTester).toMatchObject({ dispute: { against: "reviewer", finding: "PRRT_DT", position: "MARKER_TESTER_THREAD" }, next: `kj pr --card ${CARD} --cycle --base main` });
    expect(lTesterThread.mock.calls[0][0].command).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(resDirty.cycle.stop).toBe("anomaly");
    expect(lTesterDirty).not.toHaveBeenCalled();
    expect(readFileSync(join(fx.repo, TEST), "utf8")).toBe(TEST_V1);
  });

  it("hands tester review threads over to the coder on a verified red over delivered code, keeping coder hand-overs", async () => {
    fx.writeContract();
    const head = await fx.commitApproved("feat: MARKER_TESTER_HANDOFF", { [SRC]: "export const a = 1;\n", [TEST]: TEST_V1 });
    const [tTest, tCoder] = [mkThread("PRRT_HT", TEST), { ...mkThread("PRRT_HC", SRC), isResolved: true }];
    fx.openPrFixture([tTest, tCoder]);
    appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: [{ id: "PRRT_HC", side: "coder" }], head });
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: mkLaunch() } });

    const [lTest, lCode, prompts] = [mkLaunch(), mkLaunch(), { code: "" }];
    const testerAgent = vi.fn(() => ({ runTask: vi.fn(async () => { fx.put(TEST, `${TEST_V1}// MARKER_RED\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
    const runTestFiles = vi.fn(({ args, cwd }) => {
      writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
      return { exitCode: 1, output: "" };
    });
    await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: testerAgent, runTestFiles, launch: lTest } });
    const evTest = readCardEvents(fx.repo, CARD).at(-1);

    createAgent.mockImplementation(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.code = prompt; return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }) }));
    await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true, base: "main" }, deps: { launch: lCode } });

    expect(lTest.mock.calls[0]?.[0]?.command).toBe(`kj code --card ${CARD} --brief --retry --cycle --base main`);
    expect(evTest).toMatchObject({ threads: [{ id: "PRRT_HT", side: "coder" }], head, next: `kj code --card ${CARD} --brief --retry --cycle --base main` });
    expect([...handedTo(fx.repo, CARD, "coder")]).toEqual(["PRRT_HC", "PRRT_HT"]);
    expect([...handedTo(fx.repo, CARD, "tester")]).toEqual([]);
    expect(prompts.code).toMatch(/<pr-findings-[0-9a-f]+>[\s\S]*MARKER_BODY_PRRT_HT[\s\S]*<\/pr-findings-[0-9a-f]+>/);
  });

  it("documents kj pr beside kj commit and mentions re-running kj pr --card <id> --cycle for later reviews", () => {
    const readDoc = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");
    const [en, es, skill] = ["apps/landing/docs/src/content/docs/v4/commands.md", "apps/landing/docs/src/content/docs/es/v4/commands.md", "templates/agent-guide/SKILL.md"].map(readDoc);
    expect(en).toMatch(/kj commit[\s\S]*kj pr/);
    expect(en).toMatch(/kj pr --card .*--cycle/);
    expect(es).toMatch(/kj commit[\s\S]*kj pr/);
    expect(es).toMatch(/kj pr --card .*--cycle/);
    expect(skill).toContain("kj pr");
  });

  it("launches the next step pinned to origin so step gates, sideFindings and handedThreads read origin's PR in a fork clone", async () => {
    const forkBin = join(dirname(fx.repo), "fork-bin"), baseGh = join(process.env.PATH.split(delimiter)[0], "gh"), seen = join(forkBin, "seen.json");
    mkdirSync(forkBin, { recursive: true });
    writeFileSync(join(forkBin, "gh"), `#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst a = process.argv.slice(2);\nif (!(a[0] === "repo" && a[1] === "view")) {\n  if (process.env.GH_HOST !== "github.com" || process.env.GH_REPO !== "github.com/fork/app") { if (a[0] === "pr" && a[1] === "view") process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }\n  writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.env.GH_HOST, process.env.GH_REPO]));\n}\ntry { process.stdout.write(execFileSync(${JSON.stringify(baseGh)}, a, { env: process.env })); } catch (e) { process.stderr.write(e.stderr ?? ""); process.exit(e.status ?? 1); }\n`);
    chmodSync(join(forkBin, "gh"), 0o755);
    process.env.PATH = `${forkBin}${delimiter}${process.env.PATH}`;
    fx.writeFx({ repo: "fork/app" });
    await fx.commitApproved("feat: MARKER_FORK", { [SRC]: "export const a = 1;\n" });
    fx.openPrFixture([mkThread("PRRT_FORK", SRC)]);
    const lFork = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lFork } });
    const pin = lFork.mock.calls[0][0].env;
    expect(pin).toEqual({ GH_HOST: "github.com", GH_REPO: "github.com/fork/app" });
    expect((await assertStep({ projectDir: fx.repo, cardId: CARD, step: "code_retry", base: "main", config: fx.cfg() })).legal).toBe(false);
    expect((await sideFindings({ projectDir: fx.repo, cardId: CARD, side: "coder" })).count).toBe(0);
    expect(await handedThreads({ projectDir: fx.repo, cardId: CARD })).toEqual([]);
    expect(launchStep({ args: ["kj", "next", "--card", CARD, "--base", "main", "--json"], cwd: fx.repo, env: pin })).toMatchObject({ ok: true, exitCode: 0 });
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual(["github.com", "github.com/fork/app"]);
    Object.assign(process.env, pin);
    expect(await assertStep({ projectDir: fx.repo, cardId: CARD, step: "code_retry", base: "main", config: fx.cfg() })).toMatchObject({ legal: true, state: "pr_open" });
    expect(await sideFindings({ projectDir: fx.repo, cardId: CARD, side: "coder" })).toMatchObject({ count: 1, error: null, section: expect.stringContaining("MARKER_BODY_PRRT_FORK") });
    expect(await handedThreads({ projectDir: fx.repo, cardId: CARD })).toEqual([expect.objectContaining({ id: "PRRT_FORK" })]);
  });
});


it("uses the handed review thread as the note for a confirmed green correction and launches review", async () => {
  const original = "import { it, expect } from 'vitest'; it('required', () => { expect(1).toBe(1); expect(2).toBe(2); });\n";
  const corrected = "import { it, expect } from 'vitest'; it('required', () => { expect(1).toBe(1); });\n";
  fx.writeContract(original);
  await fx.commitApproved("feat: MARKER_GREEN_CORRECTION", { [SRC]: "export const a = 1;\n", [TEST]: original });
  const thread = mkThread("PRRT_6423", TEST, { body: "MARKER_THREAD_CORRECTION remove the unnecessary assertion" });
  fx.openPrFixture([thread]);
  const handoff = mkLaunch();
  await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: handoff } });
  const tester = vi.fn(async () => { fx.put(TEST, corrected); return { ok: true, provider: "gemini", model: "gemini-3-pro", output: "done" }; });
  const confirmer = vi.fn(async () => ({ ok: true, provider: "codex", model: "gpt-5.3-codex", output: JSON.stringify({ approved: true, reason: "MARKER_CONFIRMED" }) }));
  const create = vi.fn((provider) => ({ runTask: provider === "gemini" ? tester : confirmer }));
  const runTestFiles = vi.fn(({ args, cwd }) => {
    writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "passed", assertionResults: [{ status: "passed" }] }] }));
    return { exitCode: 0, output: "" };
  });
  const launch = mkLaunch();
  const result = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: create, runTestFiles, launch } });
  expect(handoff.mock.calls[0][0].command).toContain("kj test");
  expect(result.ok).toBe(true);
  expect(tester.mock.calls[0][0].prompt).toContain("MARKER_THREAD_CORRECTION");
  expect(confirmer.mock.calls[0][0].prompt).toContain("MARKER_THREAD_CORRECTION");
  expect(readFileSync(join(fx.repo, TEST), "utf8")).toBe(corrected);
  expect(launch.mock.calls[0][0].command).toContain("kj review --staged");
});


it.each([false, true])("stages a confirmed replacement for review (pending code: %s)", async (pendingCode) => {
  const original = "import { it, expect } from 'vitest'; it('required', () => { expect(1).toBe(1); expect(2).toBe(2); });\n";
  const replacement = "tests/replacement.test.js";
  const corrected = "import { it, expect } from 'vitest'; it('required', () => { expect(1).toBe(1); });\n";
  fx.writeContract(original);
  await fx.commitApproved("feat: MARKER_IMPLEMENTATION", { [SRC]: "export const a = 1;\n", [TEST]: original });
  fx.openPrFixture([mkThread("PRRT_6423", TEST, { body: "MARKER_REPLACE unnecessary assertion" })]);
  await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: mkLaunch() } });
  if (pendingCode) { fx.put(SRC, "export const a = 2;\n"); fx.git("add", SRC); }
  const tester = vi.fn(async () => { rmSync(join(fx.repo, TEST)); fx.put(replacement, corrected); return { ok: true, provider: "gemini", model: "gemini-3-pro", output: "done" }; });
  const confirmer = vi.fn(async () => ({ ok: true, provider: "codex", model: "gpt-5.3-codex", output: JSON.stringify({ approved: true, reason: "MARKER_CONFIRMED" }) }));
  const runTestFiles = vi.fn(({ args, cwd }) => {
    writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, replacement), status: "passed", assertionResults: [{ status: "passed" }] }] }));
    return { exitCode: 0, output: "" };
  });
  let staged;
  const launch = vi.fn(async () => { staged = fx.git("diff", "--cached", "--name-status", "--no-renames"); return { ok: true }; });
  const result = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, retry: true, cycle: true, base: "main", drop: TEST }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: (provider) => ({ runTask: provider === "gemini" ? tester : confirmer }), runTestFiles, launch } });
  expect(result.ok).toBe(true);
  expect(confirmer).toHaveBeenCalledOnce();
  expect(launch.mock.calls[0][0].command).toContain("kj review --staged");
  expect(staged).toContain(`A\t${replacement}`);
  expect(staged).toContain(`D\t${TEST}`);
  if (pendingCode) expect(readFileSync(join(fx.repo, SRC), "utf8")).toContain("a = 2");
});
