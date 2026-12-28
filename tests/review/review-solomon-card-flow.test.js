// HU-5831 (ADR 0087): kj review and kj solomon follow the card's transition table,
// which absorbs the three-rejection gate and HU-5826's settled-by-Solomon rule.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const [reviewMock, diffTestsMock] = [vi.fn(), vi.fn()];
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({
    available: true, projectKey: "MARKER_SONAR_PROJECT", blocking: [], advisory: [], covered: stagedFiles, uncovered: [],
  })),
}));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [
  { createAgent },
  { codeCommand },
  { testAuthorCommand },
  { reviewGateCommand, solomonCommand },
  { checkVerdict, diffHash, loadVerdict, saveVerdict },
] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/review-gate.js"),
  import("../../src/review/verdict-store.js"),
]);

const [CARD_ID, BRANCH, SRC, TEST] = ["HU-5831", "feat/HU-5831-review-solomon-table", "src/feature.js", "tests/feature.test.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_V1', () => { expect(false).toBe(true); });\n";
const ISSUE = (id, description, file = SRC) => ({ id, severity: "high", category: "correctness", file, line: 1, description, suggested_fix: "fix it" });
const PASSING_EVIDENCE = {
  sonar: { ran: true, projectKey: "MARKER_SONAR_PROJECT", covered: [SRC], uncovered: [], blocking: 0, advisory: 0, mode: "pass" },
  rag: { mode: "pass", covered: [SRC], uncovered: [], queries: 1 },
};

let dir, plansDir, cwd0, exit0, plans0, solomonReview, coderRun;

const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const cfg = (extra = {}) => ({
  projectDir: dir,
  coder: "claude",
  roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "gemini" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
  ...extra,
});
const writeContract = (body = TEST_V1) => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    tester: { provider: "gemini", source: "solomon" },
    ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }],
    red: "verified",
    at: "2026-12-19T00:00:00.000Z",
  }));
};
const stage = (tag, file = SRC) => {
  put(file, `export const MARKER_VAL = "${tag}";\n`);
  git("add", file);
  return git("diff", "--cached");
};
const recordVerdict = (diff, fields) => saveVerdict(dir, diff, { branch: BRANCH, ...fields });
const seedThreeRejections = async (prefix, file = SRC) => {
  await recordVerdict(stage(`${prefix}_1`), { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-1", `${prefix}_F1`, file)], unanchored: [], ...PASSING_EVIDENCE });
  await recordVerdict(stage(`${prefix}_2`), { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-2", `${prefix}_F2`, file)], unanchored: [], ...PASSING_EVIDENCE });
  const d3 = stage(`${prefix}_3`);
  const v3 = await recordVerdict(d3, { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-3", `${prefix}_F3`, file)], unanchored: [], ...PASSING_EVIDENCE });
  return { d3, v3 };
};
const outputOf = (res) => [
  res.output,
  res.result?.error,
  res.result?.reasoning,
  ...(res.result?.issues ?? []).map((i) => i.description),
].filter(Boolean).join("\n");

async function capture(fn) {
  const lines = [];
  const log = vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m)));
  const err = vi.spyOn(console, "error").mockImplementation((m) => lines.push(String(m)));
  const logger = { ...createNoopLoggerWithContext(), error: vi.fn((m) => lines.push(String(m))), warn: vi.fn((m) => lines.push(String(m))), info: vi.fn((m) => lines.push(String(m))) };
  process.exitCode = 0;
  try {
    return { threw: false, result: await fn(logger), exitCode: process.exitCode, output: lines.join("\n") };
  } catch (e) {
    return { threw: true, result: null, exitCode: 1, output: [...lines, e.message].join("\n") };
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
}

const runReview = (flags = { staged: true }, extraCfg = {}) => capture((logger) => reviewGateCommand({ config: cfg(extraCfg), logger, flags }));
const runSolomon = (flags = {}, extraCfg = {}) => capture((logger) => solomonCommand({ config: cfg(extraCfg), logger, flags: { position: "MARKER_POSITION_HU5831", ...flags } }));
const runCodeRetry = (flags = {}, extraCfg = {}, task = null) => capture((logger) => codeCommand({ task, config: cfg(extraCfg), logger, flags: { retry: true, ...flags } }));
const makeTesterDeps = () => ({
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0, provider: "gemini" })) })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(() => ({ exitCode: 1, output: "" })),
  takeCard: vi.fn(),
});

beforeEach(async () => {
  vi.clearAllMocks();
  cwd0 = process.cwd();
  exit0 = process.exitCode;
  plans0 = process.env.KJ_PLANS_DIR;
  dir = mkTmp("kj-hu5831-");
  plansDir = mkTmp("kj-hu5831-plans-");
  process.env.KJ_PLANS_DIR = plansDir;

  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);

  await savePlan(dir, {
    planId: "p-5831",
    version: 2,
    hus: [{ id: "hu_5831", short_id: CARD_ID, title: "MARKER_CARD_TITLE", status: "running", acceptance_criteria: ["MARKER_AC_HU5831"] }],
  });
  seedRagLedger(dir, [SRC, TEST]);
  process.chdir(dir);

  solomonReview = vi.fn().mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_SOLOMON_APPROVED" }) });
  coderRun = vi.fn(async () => { put("src/coder-output.js", `export const out = ${coderRun.mock.calls.length};\n`); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; });
  createAgent.mockImplementation((provider) => (provider === "gemini" ? { reviewTask: solomonReview } : { runTask: coderRun }));
  diffTestsMock.mockReset().mockResolvedValue({ rejection: null, note: null });
  reviewMock.mockReset().mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789", branch: BRANCH, issues: [] });
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("AC1: three rejections in a row on the branch are refused by the table naming kj solomon", () => {
  it("refuses kj review --staged via rejected_3 (on the same diff and on an edited diff) naming kj solomon without calling the reviewer", async () => {
    const { d3, v3 } = await seedThreeRejections("MARKER_REV3");
    const same = await runReview();
    stage("MARKER_REV4_EDITED");
    const edited = await runReview();

    expect(same.result?.verdict).toBe("rejected");
    expect(same.exitCode).toBe(1);
    expect(edited.result?.verdict).toBe("rejected");
    expect(edited.exitCode).toBe(1);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(outputOf(same)).toContain("rejected_3");
    expect(outputOf(same)).toContain("kj solomon");
    expect(outputOf(edited)).toContain("rejected_3");
    expect(outputOf(edited)).toContain("kj solomon");
    expect(await loadVerdict(dir, diffHash(d3))).toEqual(v3);
  });

  it("refuses kj code --retry (with --card and without --card) via rejected_3 naming kj solomon without starting the coder", async () => {
    writeContract();
    await seedThreeRejections("MARKER_CODE3");
    const withCard = await runCodeRetry({ card: CARD_ID });
    const withoutCard = await runCodeRetry({}, {}, "MARKER_FIX_NO_CARD");

    expect(withCard.result?.ok).toBe(false);
    expect(withCard.exitCode).toBe(1);
    expect(withoutCard.result?.ok).toBe(false);
    expect(withoutCard.exitCode).toBe(1);
    expect(createAgent).not.toHaveBeenCalled();
    expect(outputOf(withCard)).toContain(CARD_ID);
    expect(outputOf(withCard)).toContain("rejected_3");
    expect(outputOf(withCard)).toContain("kj solomon");
    expect(outputOf(withoutCard)).toContain("rejected_3");
    expect(outputOf(withoutCard)).toContain("kj solomon");
  });

  it("refuses kj test --card --retry via rejected_3 naming kj solomon without starting the tester", async () => {
    writeContract();
    await seedThreeRejections("MARKER_TEST3", TEST);
    const deps = makeTesterDeps();
    const res = await capture((logger) => testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true }, deps }));

    expect(res.result?.ok).toBe(false);
    expect(res.exitCode).toBe(1);
    expect(deps.createAgent).not.toHaveBeenCalled();
    expect(outputOf(res)).toContain("rejected_3");
    expect(outputOf(res)).toContain("kj solomon");
  });

  it("still refuses via rejected_3 when an earlier reviewer-approved diff is restored and ignores config attempts to disable it", async () => {
    const approvedDiff = stage("MARKER_OLD_APPROVED");
    await recordVerdict(approvedDiff, { verdict: "approved", reviewer: "codex", issues: [], ...PASSING_EVIDENCE });
    await seedThreeRejections("MARKER_AFTER_APP");
    stage("MARKER_OLD_APPROVED");

    const disableCfg = {
      pipeline: { solomon: { enabled: false } },
      method_gates: { solomon_after_rejections: "off", max_rejections: 0, three_rejections: false },
      review_gate: { solomon_after_rejections: false, max_rejections: 0 },
    };
    const rev = await runReview({ staged: true }, disableCfg);
    const retry = await runCodeRetry({}, disableCfg, "MARKER_FIX_DISABLED");

    expect(rev.result?.verdict).toBe("rejected");
    expect(rev.exitCode).toBe(1);
    expect(retry.result?.ok).toBe(false);
    expect(retry.exitCode).toBe(1);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(createAgent).not.toHaveBeenCalled();
    expect(outputOf(rev)).toContain("rejected_3");
    expect(outputOf(rev)).toContain("kj solomon");
    expect(outputOf(retry)).toContain("rejected_3");
    expect(outputOf(retry)).toContain("kj solomon");
  });
});

describe("AC2: a diff Solomon settled refuses a new review naming the commit (HU-5826 read from the table)", () => {
  it("refuses kj review --staged naming kj commit, starts no reviewer, keeps the ruling, and lets kj review --check pass", async () => {
    const diff = stage("MARKER_SETTLED_DIFF");
    await recordVerdict(diff, { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-1", "MARKER_DISPUTED")], unanchored: [], ...PASSING_EVIDENCE });
    const ruled = await runSolomon();
    expect(ruled.exitCode).toBe(0);
    const savedBefore = await loadVerdict(dir, diffHash(diff));

    const rev = await runReview();
    const check = await runReview({ check: true });

    expect(rev.result?.verdict).toBe("rejected");
    expect(rev.exitCode).toBe(1);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(outputOf(rev)).toContain("settled_by_solomon");
    expect(outputOf(rev)).toMatch(/solomon/i);
    expect(outputOf(rev)).toContain(`kj commit --card ${CARD_ID}`);
    expect(await loadVerdict(dir, diffHash(diff))).toEqual(savedBefore);
    expect(check.result?.ok).toBe(true);
    expect(check.exitCode).toBe(0);
  });
});

describe("AC3: kj solomon with no open conflict refuses saying there is nothing to arbitrate", () => {
  const noConflictCases = [
    ["code_written", "kj review --staged", async () => { stage("MARKER_UNREVIEWED"); }],
    ["approved", `kj commit --card ${CARD_ID}`, async () => { const d = stage("MARKER_APPROVED"); await recordVerdict(d, { verdict: "approved", reviewer: "codex", issues: [], ...PASSING_EVIDENCE }); }],
    ["settled_by_solomon", `kj commit --card ${CARD_ID}`, async () => {
      const d = stage("MARKER_ALREADY_SETTLED");
      await recordVerdict(d, { verdict: "approved", reviewer: "solomon:gemini", issues: [], arbitration: { ruling: "approve", reasoning: "MARKER_DONE", solomon: "gemini" }, ...PASSING_EVIDENCE });
    }],
    ["committed", `kj pr --card ${CARD_ID}`, async () => { stage("MARKER_COMMITTED"); git("commit", "-qm", "feat: committed step"); }],
  ];

  it.each(noConflictCases)("refuses in state %s saying nothing to arbitrate, naming %s and starting no arbiter", async (state, expectedNext, setup) => {
    await setup();
    const res = await runSolomon();

    expect(res.threw || res.result?.ruling === "reject").toBe(true);
    expect(res.exitCode).toBe(1);
    expect(createAgent).not.toHaveBeenCalled();
    expect(outputOf(res)).toMatch(/nothing to arbitrate/i);
    expect(outputOf(res)).toContain(state);
    expect(outputOf(res)).toContain(expectedNext);
  });
});

describe("AC4: every other review and arbitration case works as today", () => {
  it("reviews a fresh diff, a changed diff after a rejection below 3 rounds, and a changed diff after a Solomon ruling", async () => {
    stage("MARKER_FRESH");
    const fresh = await runReview();
    expect(fresh.result?.verdict).toBe("approved");
    expect(fresh.exitCode).toBe(0);

    const rejectedDiff = stage("MARKER_REJ_ROUND1");
    await recordVerdict(rejectedDiff, { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-1", "MARKER_R1_FIX")], unanchored: [], ...PASSING_EVIDENCE });
    stage("MARKER_REJ_ROUND1_FIXED");
    const afterFix = await runReview();
    expect(afterFix.result?.verdict).toBe("approved");
    expect(afterFix.exitCode).toBe(0);

    const settledDiff = stage("MARKER_SETTLED_V1");
    await recordVerdict(settledDiff, { verdict: "approved", reviewer: "solomon:gemini", issues: [], arbitration: { ruling: "approve", reasoning: "MARKER_OK", solomon: "gemini" }, ...PASSING_EVIDENCE });
    stage("MARKER_SETTLED_V2_NEW");
    const afterSettled = await runReview();
    expect(afterSettled.result?.verdict).toBe("approved");
    expect(afterSettled.exitCode).toBe(0);
    expect(reviewMock).toHaveBeenCalledTimes(3);
  });

  it("arbitrates open rejections (rounds 1 and 3), restarts the loop after ruling, and lets review and retry run again", async () => {
    writeContract();
    const d1 = stage("MARKER_ARB_R1");
    await recordVerdict(d1, { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-1", "MARKER_ARB_F1")], unanchored: [], ...PASSING_EVIDENCE });
    const app1 = await runSolomon();
    expect(app1.exitCode).toBe(0);
    expect((await checkVerdict(dir, d1)).ok).toBe(true);

    const { d3 } = await seedThreeRejections("MARKER_ARB_LOOP");
    solomonReview.mockResolvedValueOnce({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_FIX_REQUIRED" }) });
    const rej3 = await runSolomon();
    expect(rej3.exitCode).toBe(1);
    expect((await checkVerdict(dir, d3)).ok).toBe(false);

    const retry = await runCodeRetry({ card: CARD_ID });
    expect(retry.result?.ok).toBe(true);
    expect(coderRun).toHaveBeenCalledTimes(1);

    stage("MARKER_ARB_LOOP_FIXED");
    const nextRev = await runReview();
    expect(nextRev.result?.verdict).toBe("approved");
    expect(nextRev.exitCode).toBe(0);

    await seedThreeRejections("MARKER_ARB_UNREV");
    stage("MARKER_ARB_UNREV_4");
    const appOnLast = await runSolomon();
    expect(appOnLast.exitCode).toBe(0);
    const revUnrev4 = await runReview();
    expect(revUnrev4.result?.verdict).toBe("approved");
    expect(revUnrev4.exitCode).toBe(0);
  });

  it("still runs kj review --range and kj solomon --range on committed commits", async () => {
    stage("MARKER_RANGE_COMMIT");
    git("commit", "-qm", "feat: range commit");
    const revRange = await runReview({ range: "main..HEAD" });
    expect(revRange.result?.verdict).toBe("approved");
    expect(revRange.exitCode).toBe(0);
    expect(reviewMock).toHaveBeenCalledTimes(1);

    const rangeDiff = git("diff", "main..HEAD");
    await recordVerdict(rangeDiff, { verdict: "rejected", reviewer: "codex", issues: [ISSUE("R-1", "MARKER_RANGE_ISSUE")], unanchored: [], ...PASSING_EVIDENCE });
    const solRange = await runSolomon({ range: "main..HEAD" });
    expect(solRange.exitCode).toBe(0);
    expect((await checkVerdict(dir, rangeDiff)).ok).toBe(true);
  });
});
