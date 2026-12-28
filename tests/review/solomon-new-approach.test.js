// HU-5497: Solomon optimal solution (3rd outcome, full loop context, unreviewed staged diff, binding rules).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";
const [reviewMock, diffTestsMock] = [vi.fn(), vi.fn()];
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (o) => ({ ...(await o()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (o) => ({ ...(await o()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
const [{ createAgent }, { buildCoderPrompt }, { codeCommand }, { reviewGateCommand, solomonCommand }, { savePlan }, { rejectedReview }, { checkVerdict, diffHash, loadVerdict, saveVerdict }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/coder.js"), import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"),
  import("../../src/plan/plan-store.js"), import("../../src/review/retry-findings.js"), import("../../src/review/verdict-store.js"),
]);
const [BRANCH, SRC, TEST, NEW_APPROACH, APPROACH, REJECT, DIFF_TESTS] = ["feat/HU-5497-demo", "a.js", "a.test.js", "new_approach", "MARKER_APPROACH_HU5497", "reject", "diff-tests"];
const issue = (id, description, extra = {}) => ({ id, severity: "high", category: "correctness", file: SRC, line: 1, description, suggested_fix: "fix a", ...extra });
let dir, plansDir, posFile, cwd0, exit0, plans0, seq, solomonReview, coderRun;
const mockRuling = (obj) => solomonReview.mockResolvedValueOnce({ ok: true, output: JSON.stringify(obj) });
const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = () => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } }, development: { methodology: "tdd" } });
const stage = (body, file = SRC) => { fs.writeFileSync(path.join(dir, file), body); git("add", file); return git("diff", "--cached"); };
const stageTag = (tag) => stage(`export const a = "${tag}";\n`);
const writeVerdict = (diff, { verdict = "rejected", reviewer = "codex", branch = BRANCH, issues = [] } = {}) => {
  const hash = diffHash(diff), store = path.join(dir, ".karajan", "reviews"); fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, `${hash}.json`), `${JSON.stringify({ verdict, reviewer, branch, diffHash: hash, timestamp: new Date(Date.now() - 600_000 + (++seq) * 1000).toISOString(), issues, unanchored: [] }, null, 2)}\n`);
};
const seedLoop = ({ clear = true, makeThird = () => stageTag(`MARKER_DIFF_${seq}_HU5497`), thirdReviewer = "codex", thirdIssues = [issue("R-3", "MARKER_LOOP_R3_HU5497")] } = {}) => {
  if (clear) fs.rmSync(path.join(dir, ".karajan", "reviews"), { recursive: true, force: true });
  writeVerdict(stageTag(`MARKER_R1_${seq}`), { issues: [issue("R-1", "MARKER_LOOP_R1_HU5497")] }); writeVerdict(stageTag(`MARKER_R2_${seq}`), { issues: [issue("R-2", "MARKER_LOOP_R2_HU5497")] });
  const d3 = makeThird(); writeVerdict(d3, { reviewer: thirdReviewer, issues: thirdIssues }); return d3;
};
const seedFresh = async (tag) => {
  fs.rmSync(path.join(dir, ".karajan", "reviews"), { recursive: true, force: true });
  writeVerdict(stageTag(`MARKER_R1_${seq}`), { issues: [issue("R-1", "MARKER_LOOP_R1_HU5497")] });
  writeVerdict(stageTag(`MARKER_R2_${seq}`), { issues: [issue("R-2", "MARKER_LOOP_R2_HU5497")] });
  const d3Tag = `MARKER_DIFF_${seq}_HU5497`;
  const d3 = stageTag(d3Tag);
  await saveVerdict(dir, d3, {
    verdict: "rejected",
    reviewer: "codex",
    branch: BRANCH,
    issues: [issue("R-3", "MARKER_LOOP_R3_HU5497")],
    unanchored: [],
  });
  return { d3, d3Tag, fresh: stageTag(tag) };
};
const runSolomon = (flags = { position: "MARKER_POS_HU5497" }) => solomonCommand({ config: cfg(), flags });
const arbitrate = async (diff, flags) => { const r = await runSolomon(flags); return { ruling: r.ruling, approach: r.approach, exit: process.exitCode, open: (await checkVerdict(dir, diff)).ok }; };
const runRetry = (task) => codeCommand({ task, config: cfg(), logger: createNoopLoggerWithContext(), flags: { retry: true } });
const reviewStaged = () => reviewGateCommand({ config: cfg(), flags: { staged: true } });
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
beforeEach(async () => {
  vi.clearAllMocks(); seq = 0; cwd0 = process.cwd(); exit0 = process.exitCode; plans0 = process.env.KJ_PLANS_DIR;
  dir = mkTmp("kj-hu5497-"); plansDir = mkTmp("kj-hu5497-plans-"); posFile = path.join(plansDir, "pos.txt"); fs.writeFileSync(posFile, "MARKER_POS_FILE_HU5497\n"); process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, SRC), "export const a = 0;\n"); git("add", SRC); git("commit", "-qm", "base");
  await savePlan(dir, { planId: "p1", version: 2, hus: [{ id: "HU-5497", short_id: "HU-5497", title: "Optimal Solomon", status: "running", acceptance_criteria: ["MARKER_AC1_HU5497", "MARKER_AC2_HU5497"] }] });
  seedRagLedger(dir, [SRC, TEST]); process.chdir(dir); vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  solomonReview = vi.fn().mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_REASON_HU5497" }) });
  let coderOut = 0; coderRun = vi.fn(async () => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/coder-output.js"), `export const out = ${++coderOut};\n`); return { ok: true, output: "done", exitCode: 0 }; }); createAgent.mockImplementation((p) => (p === "gemini" ? { reviewTask: solomonReview } : { runTask: coderRun }));
  diffTestsMock.mockResolvedValue({ rejection: null, note: null }); reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789", branch: BRANCH, issues: [] }); process.exitCode = 0;
});
afterEach(() => { process.chdir(cwd0); process.exitCode = exit0; if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true }); });

describe("Solomon optimal solution at the 3-rejection gate (HU-5497)", () => {
  it("gives Solomon the card's AC, diff, brain position, and all rejected findings of the current loop, seeking the optimal solution", async () => {
    writeVerdict("other-branch", { branch: "feat/other", issues: [issue("O-1", "MARKER_OTHER_BRANCH_HU5497")] });
    writeVerdict(stageTag("MARKER_OLD_HU5497"), { issues: [issue("P-1", "MARKER_BEFORE_APPROVAL_HU5497")] });
    writeVerdict(stageTag("MARKER_APPROVED_HU5497"), { verdict: "approved" });
    seedLoop({ clear: false, makeThird: () => stageTag("MARKER_DIFF_HU5497") });
    await runSolomon(); const prompt = solomonReview.mock.calls[0][0].prompt;
    for (const m of ["MARKER_AC1_HU5497", "MARKER_AC2_HU5497", "MARKER_DIFF_HU5497", "MARKER_POS_HU5497", "MARKER_LOOP_R1_HU5497", "MARKER_LOOP_R2_HU5497", "MARKER_LOOP_R3_HU5497"]) expect(prompt).toContain(m);
    expect(prompt).not.toContain("MARKER_OTHER_BRANCH_HU5497"); expect(prompt).not.toContain("MARKER_BEFORE_APPROVAL_HU5497");
    expect(prompt).toMatch(/optimal/i); expect(prompt).toMatch(/both sides/i); expect(prompt).toMatch(/new_approach/);
  });
  it("supports all three outcomes: approve opens gate; reject retries findings; new_approach becomes the next kj code --retry task while keeping the gate closed until reviewed", async () => {
    expect(await arbitrate(seedLoop())).toMatchObject({ ruling: "approve", exit: 0, open: true });
    mockRuling({ ruling: REJECT, reasoning: "MARKER_REV_WIN" }); expect(await arbitrate(seedLoop())).toMatchObject({ ruling: REJECT, exit: 1, open: false });
    expect((await runRetry("fix finding")).ok).toBe(true); expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_LOOP_R3_HU5497");
    const dNew = seedLoop(); mockRuling({ ruling: NEW_APPROACH, reasoning: "MARKER_BOTH_RIGHT_HU5497", approach: APPROACH });
    expect(await arbitrate(dNew)).toMatchObject({ ruling: NEW_APPROACH, approach: APPROACH, exit: 1, open: false });
    expect((await reviewGateCommand({ config: cfg(), flags: { check: true } })).ok).toBe(false);
    expect((await loadVerdict(dir, diffHash(dNew))).arbitration).toMatchObject({ ruling: NEW_APPROACH, approach: APPROACH });
    const retryInfo = await rejectedReview({ projectDir: dir }); expect(retryInfo.section).toContain(APPROACH); expect(retryInfo.section).not.toMatch(/fix them and keep the rest/i);
    coderRun.mockClear(); expect([(await runRetry()).ok, coderRun.mock.calls.length]).toEqual([true, 1]); expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain(APPROACH);
    expect([(await checkVerdict(dir, stageTag("MARKER_NEW_IMPL_HU5497"))).ok, (await reviewStaged()).verdict, reviewMock.mock.calls.length]).toEqual([false, "approved", 1]);
    seedLoop(); mockRuling({ ruling: NEW_APPROACH, reasoning: "missing plan", approach: "   " }); await expect(runSolomon()).rejects.toThrow(/approach|ruling/i);
  });
  it("at the 3-rejection gate with a newly staged diff that has no verdict, kj solomon --position-file arbitrates the last rejected verdict, never approves the fresh diff, and restarts the loop", async () => {
    const app = await seedFresh("MARKER_FRESH_APP_HU5497");
    const blocked = await reviewStaged();
    expect(await loadVerdict(dir, diffHash(app.fresh))).toBeNull();
    expect(blocked.verdict).toBe("rejected");
    expect(blocked.reviewer).toBe("solomon-due");
    expect(reviewMock).not.toHaveBeenCalled();

    const appRuling = await arbitrate(app.fresh, { positionFile: posFile });
    expect(appRuling).toMatchObject({ ruling: "approve", exit: 0, open: false });
    const prompt = solomonReview.mock.calls[0][0].prompt;
    for (const marker of [
      "MARKER_AC1_HU5497",
      "MARKER_AC2_HU5497",
      "MARKER_POS_FILE_HU5497",
      "MARKER_LOOP_R1_HU5497",
      "MARKER_LOOP_R2_HU5497",
      "MARKER_LOOP_R3_HU5497",
      app.d3Tag,
    ]) {
      expect(prompt).toContain(marker);
    }
    expect(prompt).not.toContain("MARKER_FRESH_APP_HU5497");
    expect(prompt).not.toMatch(/unreviewed|audit the whole diff/i);
    expect((await loadVerdict(dir, diffHash(app.d3))).arbitration).toMatchObject({ ruling: "approve", solomon: "gemini" });
    expect(await loadVerdict(dir, diffHash(app.fresh))).toBeNull();
    expect((await checkVerdict(dir, app.fresh)).ok).toBe(false);

    reviewMock.mockClear();
    const revApp = await reviewStaged();
    expect(revApp.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    const rej = await seedFresh("MARKER_FRESH_REJ_HU5497");
    mockRuling({ ruling: REJECT, reasoning: "MARKER_REV_WIN" });
    const rejRuling = await arbitrate(rej.fresh, { positionFile: posFile });
    expect(rejRuling).toMatchObject({ ruling: REJECT, exit: 1, open: false });
    expect((await loadVerdict(dir, diffHash(rej.d3))).arbitration).toMatchObject({ ruling: REJECT, solomon: "gemini" });
    expect(await loadVerdict(dir, diffHash(rej.fresh))).toBeNull();
    expect((await checkVerdict(dir, rej.fresh)).ok).toBe(false);

    const rejRetry = await runRetry("fix finding");
    expect(rejRetry.ok).toBe(true);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_LOOP_R3_HU5497");

    reviewMock.mockClear();
    const revRej = await reviewStaged();
    expect(revRej.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    const next = await seedFresh("MARKER_FRESH_NEW_HU5497");
    mockRuling({ ruling: NEW_APPROACH, reasoning: "MARKER_BOTH_RIGHT_HU5497", approach: APPROACH });
    const newRuling = await arbitrate(next.fresh, { positionFile: posFile });
    expect(newRuling).toMatchObject({ ruling: NEW_APPROACH, approach: APPROACH, exit: 1, open: false });
    expect((await loadVerdict(dir, diffHash(next.d3))).arbitration).toMatchObject({
      ruling: NEW_APPROACH,
      approach: APPROACH,
      solomon: "gemini",
    });
    expect(await loadVerdict(dir, diffHash(next.fresh))).toBeNull();
    expect((await checkVerdict(dir, next.fresh)).ok).toBe(false);

    const newRetry = await runRetry();
    expect(newRetry.ok).toBe(true);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain(APPROACH);

    reviewMock.mockClear();
    const revNew = await reviewStaged();
    expect(revNew.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });
  it("security findings remain binding and unarbitrable even for new_approach", async () => {
    const d3 = seedLoop({ thirdIssues: [issue("S-1", "MARKER_SEC_HU5497", { category: "security" })] }); mockRuling({ ruling: NEW_APPROACH, reasoning: "try another way", approach: "MARKER_SKIP_SEC" });
    expect(await arbitrate(d3)).toMatchObject({ ruling: REJECT, exit: 1, open: false }); expect(solomonReview).not.toHaveBeenCalled();
  });
  it.each(["sonar", DIFF_TESTS, "pr-size", "policy", "tests-with-code"])("deterministic gate rejection (%s) cannot be overridden by Solomon", async (gate) => {
    expect(await arbitrate(seedLoop({ thirdReviewer: gate, thirdIssues: [issue("G-1", `MARKER_GATE_${gate}`)] }))).toMatchObject({ ruling: REJECT, exit: 1, open: false });
    expect(solomonReview).not.toHaveBeenCalled();
  });
  it("the 200-line limit and failing tests stay binding: Solomon cannot open the gate over them, nor can a new_approach retry skip tests on review", async () => {
    expect(await arbitrate(seedLoop({ makeThird: () => stage(`${Array.from({ length: 215 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`) }))).toMatchObject({ ruling: REJECT, exit: 1, open: false });
    const withTest = seedLoop({ makeThird: () => { stageTag("MARKER_RED_CODE_HU5497"); return stage("export const t = 1;\n", TEST); } });
    diffTestsMock.mockResolvedValue({ rejection: { verdict: "rejected", reviewer: DIFF_TESTS, issues: [{ severity: "high", description: "MARKER_RED_TEST_HU5497" }] }, note: null });
    expect(await arbitrate(withTest)).toMatchObject({ ruling: REJECT, exit: 1, open: false });
    const dNew = seedLoop({ makeThird: () => { stageTag("MARKER_APPROACH_CODE"); return stage("export const t = 2;\n", TEST); } });
    mockRuling({ ruling: NEW_APPROACH, reasoning: "both right", approach: "MARKER_APPROACH_RED" }); diffTestsMock.mockResolvedValueOnce({ rejection: null, note: null });
    expect(await arbitrate(dNew)).toMatchObject({ ruling: NEW_APPROACH, open: false });
    const d4 = stageTag("MARKER_AFTER_APPROACH_RED"); const revAfter = await reviewStaged();
    expect([revAfter.verdict, revAfter.reviewer, reviewMock.mock.calls.length, (await checkVerdict(dir, d4)).ok]).toEqual(["rejected", DIFF_TESTS, 0, false]);
  });
});
