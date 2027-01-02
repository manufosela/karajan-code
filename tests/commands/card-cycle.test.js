// HU-5923 (ADR 0090): the card cycle runs itself — each kj step (test, code, review, solomon) launches the next by
// its outcome and the ADR 0087 table, handles disputes at any round, stops for human on repeated finding after Solomon
// or as an anomaly on failure, writes card hop events followed by `kj hu events --card <id> --follow`, and needs only
// the host's first launch (never host-written task files or Solomon positions).
// Contract: flags.cycle (--cycle) enables chaining; deps.launch({ command, args, cwd }) intercepts each launch;
// coder disputes emit JSON {"dispute":{"against":"tester"|"reviewer","position":"...","target"?,"finding"?}};
// Solomon rulings extend approve|reject|new_approach with "human" (and "recommendation").
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { linkRepoNodeModules } from "../_helpers/link-node-modules.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const [reviewMock, diffTestsMock] = [vi.fn(), vi.fn()];
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR_HU5923", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }, { reviewGateCommand, solomonCommand }, { commitCommand }, { huCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"), import("../../src/commands/commit.js"), import("../../src/commands/hu.js"),
]);

const [CARD_ID, BRANCH, TEST, SRC, OTHER, EXISTING] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/feature.test.js", "src/feature.js", "src/other.js", "tests/existing.test.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nimport { MARKER_VAL } from '../src/feature.js';\nit('MARKER_RED_V1', () => { expect(MARKER_VAL).not.toBe('BASE'); });\n";
const TEST_V2 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V2', () => { expect(false).toBe(true); });\n";
const EXISTING_TEST = "import { expect, it } from 'vitest';\nit('MARKER_KEEP', () => { expect(1).toBe(1); expect(2).toBe(2); });\n";
const ISSUE = (id, description, file = SRC) => ({ id, severity: "high", category: "correctness", file, line: 1, description, suggested_fix: "fix it" });
const EVIDENCE = {
  sonar: { ran: true, projectKey: "MARKER_SONAR_HU5923", covered: [SRC, TEST, OTHER], uncovered: [], blocking: 0, advisory: 0, mode: "pass" },
  rag: { mode: "pass", covered: [SRC, TEST, OTHER], uncovered: [], queries: 1 },
};

let dir, plansDir, cwd0, exit0, plans0, logger, printed, solomonPrompts, solomonReply, coderReply;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const stagedList = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
const cfg = () => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } },
});
const writeContract = (body = TEST_V1, red = "verified") => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }], red, at: "2026-12-20T00:00:00.000Z",
  }));
};
const stage = (tag, file = SRC) => { put(file, `export const MARKER_VAL = "${tag}";\n`); git("add", file); return git("diff", "--cached"); };
const seedReject = (diff, issues) => saveVerdict(dir, diff, { branch: BRANCH, verdict: "rejected", reviewer: "codex", issues, unanchored: [], ...EVIDENCE });
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const makeTesterDeps = (body = TEST_V1, agentRes = { ok: true, output: "done", exitCode: 0, provider: "gemini" }) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { if (agentRes.ok) put(TEST, body); return agentRes; }) })),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
    return { exitCode: 1, output: "" };
  }),
});
const reviewReturning = (verdict) => async ({ diff, projectDir, sonar, rag, ui }) =>
  saveVerdict(projectDir, diff, { branch: BRANCH, reviewer: "codex", model: "gpt-5.3-codex", unanchored: [], sonar, rag, ui, ...verdict });
const runTest = (flags = {}, launch = mkLaunch(), body = TEST_V1, res) => testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, cycle: true, ...flags }, deps: { ...makeTesterDeps(body, res), launch } });
const runCode = (flags = {}, launch = mkLaunch()) => codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true, ...flags }, deps: { launch } });
const runReview = (launch = mkLaunch(), verdict = null) => { if (verdict) reviewMock.mockImplementationOnce(reviewReturning(verdict)); return reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch } }); };
const runSolomon = (launch = mkLaunch(), reply = null) => { if (reply) solomonReply = async () => ({ ok: true, output: JSON.stringify(reply) }); return solomonCommand({ config: cfg(), logger, flags: { cycle: true }, deps: { launch } }); };
const runCommit = (launch = mkLaunch()) => commitCommand({ config: cfg(), flags: { card: CARD_ID, cycle: true }, deps: { launch, runRole: async () => ({ output: JSON.stringify({ header: "feat: MARKER_CYCLE_COMMIT", body: "" }), provider: "claude", model: "claude-sonnet-4-6" }) } });
const readEvents = () => huCommand({ config: cfg(), action: "events", flags: { card: CARD_ID, json: true } }).then((events) => ({ ok: true, events, text: JSON.stringify(events) }), (e) => ({ ok: false, events: [], text: e.message }));
const safeFollow = () => huCommand({ config: cfg(), action: "events", flags: { card: CARD_ID, follow: true } }).then((value) => ({ ok: true, value }), (err) => ({ ok: false, error: err.message }));
const waitForLine = async (pred, ms = 500) => { for (const end = Date.now() + ms; Date.now() < end && !printed.some(pred);) await new Promise((r) => setTimeout(r, 15)); };
const cmdsOf = (launch) => launch.mock.calls.map(([spec]) => (typeof spec === "string" ? spec : spec?.command ?? ""));
const firstCmd = (launch) => cmdsOf(launch)[0] ?? "";

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-hu5923-"), mkTmp("kj-hu5923-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  [logger, printed, solomonPrompts] = [createNoopLoggerWithContext(), [], []];
  solomonReply = async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_SOLOMON_OK" }) });
  coderReply = async () => { put(SRC, "export const MARKER_VAL = 'CODE_1';\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; };
  vi.spyOn(console, "log").mockImplementation((m) => printed.push(String(m)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_TESTER");
  git("config", "user.email", "tester@example.com");
  linkRepoNodeModules(dir);
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  put(OTHER, "export const MARKER_OTHER = 'BASE';\n");
  put(EXISTING, EXISTING_TEST);
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_CYCLE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  seedRagLedger(dir, [SRC, TEST, OTHER, EXISTING]);
  diffTestsMock.mockReset().mockResolvedValue({ rejection: null, note: null });
  reviewMock.mockReset().mockImplementation(reviewReturning({ verdict: "approved", issues: [] }));
  createAgent.mockImplementation((p) => (p === "gemini" ? { reviewTask: vi.fn(async ({ prompt }) => { solomonPrompts.push(prompt); return solomonReply(); }) } : { runTask: vi.fn(async () => coderReply()) }));
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("AC1: each kj step launches the next by its outcome and the ADR 0087 table", () => {
  it("kj test launches kj code after red check, and kj test --retry launches kj review --staged when code exists", async () => {
    const [launch1, launch2] = [mkLaunch(), mkLaunch()];
    await runTest({}, launch1, TEST_V1);
    put(SRC, "export const MARKER_VAL = 'CODED';\n");
    git("add", TEST, SRC);
    await seedReject(git("diff", "--cached"), [ISSUE("T-1", "MARKER_TEST_FIX", TEST)]);
    await runTest({ retry: true }, launch2, TEST_V2);
    expect(cmdsOf(launch1)).toEqual([expect.stringMatching(new RegExp(`kj code\\b.*--card ${CARD_ID}`))]);
    expect(firstCmd(launch1)).not.toContain("--retry");
    expect(cmdsOf(launch2)).toEqual([expect.stringContaining("kj review --staged")]);
  });

  it("kj code stages only the files it changed and launches kj review --staged", async () => {
    writeContract();
    const [launch1, launch2] = [mkLaunch(), mkLaunch()];
    await runCode({}, launch1);
    const staged1 = stagedList();
    await seedReject(git("diff", "--cached"), [ISSUE("R-1", "MARKER_FIX", SRC)]);
    put("notes/untouched.txt", "MARKER_UNRELATED\n");
    coderReply = async () => { put(SRC, "export const MARKER_VAL = 'CODE_2';\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; };
    await runCode({ retry: true }, launch2);
    const staged2 = stagedList();
    expect(staged1).toContain(SRC);
    expect(cmdsOf(launch1)).toEqual([expect.stringContaining("kj review --staged")]);
    expect(staged2).toContain(SRC);
    expect(staged2).not.toContain("notes/untouched.txt");
    expect(cmdsOf(launch2)).toEqual([expect.stringContaining("kj review --staged")]);
  });

  it("kj review --staged launches kj code --retry on code findings, kj test --retry on test findings, kj solomon after 3 cycles, and commit when approved", async () => {
    writeContract();
    const [lCode, lTest, lSol, lCommit] = [mkLaunch(), mkLaunch(), mkLaunch(), mkLaunch()];
    stage("MARKER_R1");
    await runReview(lCode, { verdict: "rejected", issues: [ISSUE("R-1", "MARKER_CODE_BUG", SRC)] });
    git("add", TEST);
    stage("MARKER_R2");
    await runReview(lTest, { verdict: "rejected", issues: [ISSUE("T-1", "MARKER_TEST_BUG", TEST)] });
    stage("MARKER_R3");
    await runReview(lSol, { verdict: "rejected", issues: [ISSUE("R-3", "MARKER_CODE_BUG_3", SRC)] });
    await saveVerdict(dir, stage("MARKER_RESET"), { branch: BRANCH, verdict: "approved", reviewer: "codex", issues: [], ...EVIDENCE });
    stage("MARKER_OK");
    await runReview(lCommit, { verdict: "approved", issues: [] });
    expect(firstCmd(lCode)).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(lCode)).not.toContain("--task-file");
    expect(firstCmd(lTest)).toMatch(new RegExp(`kj test\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(lSol)).toMatch(/kj solomon\b/);
    expect(firstCmd(lSol)).not.toContain("--position-file");
    expect(firstCmd(lCommit)).toMatch(/\bcommit\b/i);
  });

  it("kj solomon follows its ruling (code retry, test retry, commit) or stops for human review with its recommendation", async () => {
    writeContract();
    const [lRevCode, lRevTest, lCoder, lHuman] = [mkLaunch(), mkLaunch(), mkLaunch(), mkLaunch()];
    await seedReject(stage("MARKER_S1"), [ISSUE("R-1", "MARKER_S1_FINDING", SRC)]);
    await runSolomon(lRevCode, { ruling: "reject", reasoning: "MARKER_FIX_CODE" });
    git("add", TEST);
    await seedReject(stage("MARKER_S2"), [ISSUE("T-1", "MARKER_S2_TEST", TEST)]);
    await runSolomon(lRevTest, { ruling: "reject", reasoning: "MARKER_FIX_TEST" });
    await seedReject(stage("MARKER_S3"), [ISSUE("R-2", "MARKER_S3_FINDING", SRC)]);
    await runSolomon(lCoder, { ruling: "approve", reasoning: "MARKER_CODER_WINS" });
    await seedReject(stage("MARKER_S4"), [ISSUE("R-3", "MARKER_S4_AMBIG", SRC)]);
    await runSolomon(lHuman, { ruling: "human", reasoning: "MARKER_TRADEOFF", recommendation: "MARKER_HUMAN_REC" });
    const ev = await readEvents();
    expect(firstCmd(lRevCode)).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(lRevTest)).toMatch(new RegExp(`kj test\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(lCoder)).toMatch(/\bcommit\b/i);
    expect(lHuman).not.toHaveBeenCalled();
    expect(ev.ok).toBe(true);
    expect(ev.text).toContain("human");
    expect(ev.text).toContain("MARKER_HUMAN_REC");
  });
});

describe("AC2: coder disputes a test or finding at any round; coder never edits a test", () => {
  it("round-0 test dispute runs kj solomon with both roles and positions, routing to tester or coder without editing the test", async () => {
    writeContract();
    const [lCode, lSolCoder, lSolTester] = [mkLaunch(), mkLaunch(), mkLaunch()];
    coderReply = async () => ({ ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute: { against: "tester", target: TEST, position: "MARKER_CODER_TEST_DISPUTE" } }) });
    await runCode({}, lCode);
    await runSolomon(lSolCoder, { ruling: "approve", reasoning: "MARKER_TEST_WRONG" });
    const promptForTest = solomonPrompts.at(-1) ?? "";
    await runCode();
    await runSolomon(lSolTester, { ruling: "reject", reasoning: "MARKER_TEST_STANDS" });
    expect(fs.readFileSync(path.join(dir, TEST), "utf8")).toBe(TEST_V1);
    expect(cmdsOf(lCode)).toEqual([expect.stringMatching(/kj solomon\b/)]);
    expect(promptForTest).toMatch(/coder/i);
    expect(promptForTest).toMatch(/tester/i);
    expect(promptForTest).toContain("MARKER_CODER_TEST_DISPUTE");
    expect(promptForTest).toContain(TEST);
    expect(firstCmd(lSolCoder)).toMatch(new RegExp(`kj test\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(lSolTester)).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}`));
  });

  it("round-1 finding dispute runs kj solomon immediately with coder and reviewer positions", async () => {
    writeContract();
    await seedReject(stage("MARKER_D1"), [ISSUE("R-1", "MARKER_REVIEWER_POS", SRC)]);
    const [lCode, lSol] = [mkLaunch(), mkLaunch()];
    coderReply = async () => ({ ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute: { against: "reviewer", finding: "R-1", position: "MARKER_CODER_FINDING_POS" } }) });
    await runCode({ retry: true }, lCode);
    await runSolomon(lSol);
    const prompt = solomonPrompts.at(-1) ?? "";
    expect(cmdsOf(lCode)).toEqual([expect.stringMatching(/kj solomon\b/)]);
    expect(prompt).toMatch(/coder/i);
    expect(prompt).toMatch(/reviewer/i);
    expect(prompt).toContain("MARKER_CODER_FINDING_POS");
    expect(prompt).toContain("MARKER_REVIEWER_POS");
  });
});

describe("AC3: repeated finding after Solomon stops for human; a new finding starts 3 new cycles", () => {
  it("stops for human review (never a second Solomon) when the reviewer rejects the same finding again", async () => {
    writeContract();
    await seedReject(stage("MARKER_SAME_1"), [ISSUE("R-1", "MARKER_REPEAT_FINDING", SRC)]);
    await runSolomon(mkLaunch(), { ruling: "reject", reasoning: "MARKER_OBEY" });
    const launch = mkLaunch();
    stage("MARKER_SAME_2");
    await runReview(launch, { verdict: "rejected", issues: [ISSUE("R-2", "MARKER_REPEAT_FINDING", SRC)] });
    const ev = await readEvents();
    expect(launch).not.toHaveBeenCalled();
    expect(ev.ok).toBe(true);
    expect(ev.text).toContain("human");
  });

  it("starts 3 new cycles (2 code retries then Solomon) when the reviewer raises a new finding after Solomon", async () => {
    writeContract();
    await seedReject(stage("MARKER_OLD_1"), [ISSUE("R-1", "MARKER_OLD_FINDING", SRC)]);
    await runSolomon(mkLaunch(), { ruling: "reject", reasoning: "MARKER_OBEY" });
    const launches = [mkLaunch(), mkLaunch(), mkLaunch()];
    for (const [idx, launch] of launches.entries()) {
      stage(`MARKER_NEW_${idx + 1}`, OTHER);
      await runReview(launch, { verdict: "rejected", issues: [ISSUE(`N-${idx + 1}`, `MARKER_NEW_FINDING_${idx + 1}`, OTHER)] });
    }
    expect(firstCmd(launches[0])).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(launches[1])).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}.*--retry`));
    expect(firstCmd(launches[2])).toMatch(/kj solomon\b/);
  });
});

describe("AC4: failures stop as an anomaly with their reason, never a silent retry", () => {
  it("stops as an anomaly on agent failure and on a gate refusal", async () => {
    const [lFail, lGate] = [mkLaunch(), mkLaunch()];
    await runTest({}, lFail, TEST_V1, { ok: false, error: "MARKER_AGENT_CRASH", exitCode: 1 });
    const evFail = await readEvents();
    await runCode({}, lGate);
    const evGate = await readEvents();
    expect(lFail).not.toHaveBeenCalled();
    expect(evFail.ok).toBe(true);
    expect(evFail.text).toContain("anomaly");
    expect(evFail.text).toContain("MARKER_AGENT_CRASH");
    expect(lGate).not.toHaveBeenCalled();
    expect(evGate.text).toContain("anomaly");
    expect(evGate.text).toContain("kj test");
  });

  it("stops when the coder touches a tester file and routes a weakened existing test to the tester", async () => {
    writeContract();
    const [lTouch, lWeak] = [mkLaunch(), mkLaunch()];
    coderReply = async () => { put(TEST, TEST_V2); return { ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute: { against: "tester", target: TEST, position: "MARKER_EDITED_ANYWAY" } }) }; };
    await runCode({}, lTouch);
    const evTouch = await readEvents();
    writeContract();
    coderReply = async () => { put(EXISTING, "import { expect, it } from 'vitest';\nit('MARKER_KEEP', () => { expect(1).toBe(1); });\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; };
    await runCode({}, lWeak);
    expect(lTouch).not.toHaveBeenCalled();
    expect(evTouch.ok).toBe(true);
    expect(evTouch.text).toContain("anomaly");
    expect(evTouch.text).toContain(TEST);
    expect(firstCmd(lWeak)).toBe(`kj test --card ${CARD_ID} --retry --cycle`);
    expect(fs.readFileSync(path.join(dir, EXISTING), "utf8")).toBe(EXISTING_TEST);
    expect(stagedList()).not.toContain(EXISTING);
  });

  it("stops as an anomaly when the same step leaves the card in the same state twice", async () => {
    writeContract();
    coderReply = async () => ({ ok: true, output: "done", exitCode: 0, provider: "claude" });
    let runs = 0;
    const launch = vi.fn(async () => { if (runs >= 3) return { ok: false, error: "guard" }; runs += 1; await runCode({}, launch); return { ok: true }; });
    runs += 1;
    await runCode({}, launch);
    const ev = await readEvents();
    expect(runs).toBeLessThanOrEqual(2);
    expect(ev.ok).toBe(true);
    expect(ev.text).toContain("anomaly");
    expect(ev.text).toMatch(/state|unchanged|twice|same/i);
  });
});

describe("AC5: card hop events and kj hu events --card <id> --follow", () => {
  it("registers `kj hu events --card <id> --follow` and `--cycle` on test, code, review and solomon", () => {
    const program = new Command();
    registerMeta(program, { pkgVersion: "0.0.0-test" });
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const huEvents = program.commands.find((c) => c.name() === "hu")?.commands.find((c) => c.name() === "events");
    const hasCycle = (name) => Boolean(program.commands.find((c) => c.name() === name)?.options.some((o) => o.long === "--cycle"));
    expect(huEvents).toBeDefined();
    expect(huEvents?.options.map((o) => o.long)).toEqual(expect.arrayContaining(["--card", "--follow"]));
    expect(["test", "code", "review", "solomon", "commit"].map(hasCycle)).toEqual([true, true, true, true, true]);
  });

  it("writes each hop (command, agent, model, outcome, next) and streams them live with --follow until done", async () => {
    const launch = mkLaunch();
    const following = safeFollow();
    await runTest({}, launch);
    await waitForLine((l) => /kj test/i.test(l));
    const afterFirstHop = printed.join("\n");
    await runCode({}, launch);
    await runReview(launch);
    await runCommit(launch);
    appendCardEvent(dir, CARD_ID, { command: `kj pr --card ${CARD_ID} --cycle`, outcome: "opened https://github.com/acme/app/pull/1", next: null, stop: "done", reason: "pull request https://github.com/acme/app/pull/1: no review thread is left open" });
    const finished = await following;
    const allOut = printed.join("\n");
    const ev = await readEvents();
    const hops = ev.events.filter((e) => e.command && !e.start);
    expect(finished.ok).toBe(true);
    expect(afterFirstHop).toContain("kj test");
    expect(afterFirstHop).not.toContain("kj review");
    expect(allOut).toMatch(/\bdone\b/i);
    expect(ev.ok).toBe(true);
    expect(ev.events[0]).toMatchObject({ start: true, command: expect.stringContaining("kj test"), agent: "gemini", model: "gemini-3-pro" });
    expect(ev.events.filter((e) => e.start)).toHaveLength(1);
    expect(hops.length).toBeGreaterThanOrEqual(4);
    expect(hops[0]).toMatchObject({ command: expect.stringContaining("kj test"), agent: "gemini", model: "gemini-3-pro", outcome: expect.any(String), next: expect.stringContaining("kj code") });
    expect(hops[1]).toMatchObject({ command: expect.stringContaining("kj code"), agent: "claude", model: "claude-sonnet-4-6", outcome: expect.any(String), next: expect.stringContaining("kj review") });
    expect(hops[2]).toMatchObject({ command: expect.stringContaining("kj review"), agent: "codex", model: "gpt-5.3-codex", outcome: expect.any(String), next: `kj commit --card ${CARD_ID} --cycle` });
    expect(hops[3]).toMatchObject({ command: `kj commit --card ${CARD_ID} --cycle`, agent: "claude", model: "claude-sonnet-4-6", outcome: expect.stringMatching(/^committed [0-9a-f]+/) });
    expect(hops[3].next?.startsWith(`kj pr --card ${CARD_ID} --cycle`)).toBe(true);
    expect(hops[3].stop).toBeUndefined();
  });

  it("ends --follow printing human with recommendation on a human stop", async () => {
    await seedReject(stage("MARKER_FH"), [ISSUE("R-1", "MARKER_ISSUE", SRC)]);
    const following = safeFollow();
    await runSolomon(mkLaunch(), { ruling: "human", reasoning: "MARKER_WHY", recommendation: "MARKER_REC_FOLLOW" });
    const res = await following;
    const out = printed.join("\n");
    expect(res.ok).toBe(true);
    expect(out).toMatch(/\bhuman\b/i);
    expect(out).toContain("MARKER_REC_FOLLOW");
  });

  it("ends --follow printing anomaly with its reason on a failed step", async () => {
    const following = safeFollow();
    await runTest({}, mkLaunch(), TEST_V1, { ok: false, error: "MARKER_ANOMALY_BOOM", exitCode: 1 });
    const res = await following;
    const out = printed.join("\n");
    expect(res.ok).toBe(true);
    expect(out).toMatch(/\banomaly\b/i);
    expect(out).toContain("MARKER_ANOMALY_BOOM");
  });
});

describe("AC6: host launches only the first command, never writing task files or Solomon positions", () => {
  it("runs test -> code -> review (reject) -> code --retry -> review (approve) -> commit -> pr from a single host launch", async () => {
    const chain = [];
    let [codeCalls, reviewCalls] = [0, 0];
    coderReply = async () => { codeCalls += 1; put(SRC, `export const MARKER_VAL = 'ATTEMPT_${codeCalls}';\n`); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; };
    reviewMock.mockImplementation(async (args) => {
      reviewCalls += 1;
      return reviewReturning(reviewCalls === 1 ? { verdict: "rejected", issues: [ISSUE("R-1", "MARKER_FIX_ONCE", SRC)] } : { verdict: "approved", issues: [] })(args);
    });
    const launch = vi.fn(async (spec) => {
      const cmd = typeof spec === "string" ? spec : spec?.command ?? "";
      chain.push(cmd);
      if (/^kj code\b/.test(cmd)) await runCode({ retry: cmd.includes("--retry"), brief: cmd.includes("--brief") }, launch);
      else if (/^kj review\b/.test(cmd)) await runReview(launch);
      else if (/^kj commit\b/.test(cmd)) await runCommit(launch);
      return { ok: true };
    });
    await runTest({}, launch);
    const ev = await readEvents();
    expect(chain).toHaveLength(6);
    expect(chain[0]).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}`));
    expect(chain[1]).toContain("kj review --staged");
    expect(chain[2]).toMatch(new RegExp(`kj code\\b.*--card ${CARD_ID}.*--retry`));
    expect(chain[3]).toContain("kj review --staged");
    expect(chain[4]).toBe(`kj commit --card ${CARD_ID} --cycle`);
    expect(chain[5]).toBe(`kj pr --card ${CARD_ID} --cycle`);
    expect(chain.every((c) => !c.includes("--task-file") && !c.includes("--position"))).toBe(true);
    expect(ev.ok).toBe(true);
  });
});
