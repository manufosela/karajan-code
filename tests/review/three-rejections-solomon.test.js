// HU-5492: after 3 rejected reviews on a branch since its last approval or Solomon ruling,
// kj review --staged and kj code --retry refuse until Solomon arbitrates; not configurable off.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn(async () => ({ ok: true, mode: "pass" })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { buildCoderPrompt }, { codeCommand }, { reviewGateCommand }, { rejectionsBeforeApproval }, { runSolomonArbitration }, { checkVerdict, diffHash, loadVerdict }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/coder.js"), import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"),
  import("../../src/review/correction-rounds.js"), import("../../src/review/solomon-arbitration.js"), import("../../src/review/verdict-store.js"),
]);

const REFUSAL = "3 rejections, run kj solomon --position-file <file>";
const BRANCH = "feat/hu-5492-demo";
const ISSUE = { id: "R-1", severity: "high", category: "correctness", file: "a.js", line: 1, description: "MARKER_FINDING_HU5492", suggested_fix: "fix a" };
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));
const solomonAgent = (r) => ({ reviewTask: vi.fn().mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: r, reasoning: "MARKER_RULING_HU5492" }) }) });
const revRefused = (r) => r.threw || (r.result?.verdict === "rejected" && r.exitCode === 1);
const codeRefused = (r) => r.threw || (r.result?.ok === false && r.exitCode === 1);

let dir, cwd0, exit0, seq;
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const baseCfg = (extra = {}) => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } }, development: { methodology: "tdd" }, ...extra });
const stageCode = (tag) => { fs.writeFileSync(path.join(dir, "a.js"), `export const a = "${tag}";\n`); git("add", "a.js"); return git("diff", "--cached"); };

function writeVerdict(diff, { verdict = "rejected", reviewer = "codex", branch = BRANCH, timestamp, issues = verdict === "approved" ? [] : [ISSUE] } = {}) {
  const hash = diffHash(diff);
  const store = path.join(dir, ".karajan", "reviews");
  fs.mkdirSync(store, { recursive: true });
  const record = { verdict, reviewer, branch, diffHash: hash, timestamp: timestamp ?? new Date(Date.now() - 600_000 + (++seq) * 1000).toISOString(), issues, unanchored: [] };
  fs.writeFileSync(path.join(store, `${hash}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

const seedThree = (prefix) => { writeVerdict(stageCode(`${prefix}1`)); writeVerdict(stageCode(`${prefix}2`)); const d3 = stageCode(`${prefix}3`); return { d3, v3: writeVerdict(d3) }; };
async function capture(fn) {
  const lines = [];
  const log = vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m)));
  const err = vi.spyOn(console, "error").mockImplementation((m) => lines.push(String(m)));
  process.exitCode = 0;
  try { return { threw: false, result: await fn(lines), exitCode: process.exitCode, output: lines.join("\n") }; }
  catch (e) { return { threw: true, result: null, exitCode: 1, output: [...lines, e.message].join("\n") }; }
  finally { log.mockRestore(); err.mockRestore(); }
}

const runReview = (cfg = { projectDir: dir }) => capture(() => reviewGateCommand({ config: cfg, flags: { staged: true } }));
const runCodeRetry = (cfg = baseCfg()) => capture((lines) => {
  const logger = { ...createNoopLoggerWithContext(), error: vi.fn((m) => lines.push(String(m))), warn: vi.fn((m) => lines.push(String(m))), info: vi.fn((m) => lines.push(String(m))) };
  return codeCommand({ task: "fix finding", config: cfg, logger, flags: { retry: true } });
});
const arbitrate = (diff, ruling) => runSolomonArbitration({ diff, position: "MARKER_POS_HU5492", config: baseCfg(), projectDir: dir, hostAgent: "claude", detectAgents: agentsUp("claude", "codex", "gemini"), createAgentFn: () => solomonAgent(ruling) });

beforeEach(() => {
  vi.clearAllMocks(); seq = 0; cwd0 = process.cwd(); exit0 = process.exitCode;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5492-"));
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, "a.js"), "export const a = 0;\n"); git("add", "a.js"); git("commit", "-qm", "base");
  seedRagLedger(dir, ["a.js"]); process.chdir(dir);
  reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789", branch: BRANCH, issues: [] });
  createAgent.mockReturnValue({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0 })) });
});
afterEach(() => { process.chdir(cwd0); process.exitCode = exit0; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("rejectionsBeforeApproval with Solomon rulings (HU-5492)", () => {
  const rec = (h, verdict, timestamp, extra = {}) => ({ diffHash: h, verdict, timestamp, branch: BRANCH, ...extra });
  it("resets on a Solomon ruling for the brain or reviewer, ignores other branches, and restarts after it", () => {
    const brain = [rec("d1", "rejected", "2026-10-14T01:00:00Z"), rec("d2", "rejected", "2026-10-14T02:00:00Z"), rec("d3", "approved", "2026-10-14T03:00:00Z", { reviewer: "solomon:gemini", arbitration: { ruling: "approve", solomon: "gemini" } }), rec("d4", "rejected", "2026-10-14T04:00:00Z")];
    const rev = [rec("r1", "rejected", "2026-10-14T01:00:00Z"), rec("r2", "rejected", "2026-10-14T02:00:00Z"), rec("r3", "rejected", "2026-10-14T03:00:00Z", { arbitration: { ruling: "reject", solomon: "gemini" } }), rec("o1", "rejected", "2026-10-14T03:30:00Z", { branch: "feat/other" })];
    expect(rejectionsBeforeApproval(brain, { branch: BRANCH })).toBe(1);
    expect(rejectionsBeforeApproval(rev, { branch: BRANCH })).toBe(0);
    expect(rejectionsBeforeApproval([...rev, rec("r4", "rejected", "2026-10-14T04:00:00Z")], { branch: BRANCH })).toBe(1);
    expect(rejectionsBeforeApproval([...rev, rec("r4", "rejected", "2026-10-14T04:00:00Z"), rec("r5", "rejected", "2026-10-14T05:00:00Z"), rec("r6", "rejected", "2026-10-14T06:00:00Z")], { branch: BRANCH })).toBe(3);
  });
});

describe("three-rejection Solomon gate on kj review --staged and kj code --retry (HU-5492)", () => {
  it("allows 2 rejections on the branch (ignoring other branches), refuses on the 3rd, and resets after approval", async () => {
    for (const k of ["o1", "o2", "o3"]) writeVerdict(`other-${k}`, { branch: "feat/other" });
    writeVerdict(stageCode("MARKER_V1")); writeVerdict(stageCode("MARKER_V2"));
    expect([(await runCodeRetry()).result?.ok, createAgent.mock.calls.length, (await runReview()).result?.verdict, reviewMock.mock.calls.length]).toEqual([true, 1, "approved", 1]);
    const d3 = stageCode("MARKER_V3"); const v3 = writeVerdict(d3); reviewMock.mockClear(); createAgent.mockClear();
    const [revSame, codeBlocked] = [await runReview(), await runCodeRetry()];
    stageCode("MARKER_V4"); const revNext = await runReview();
    expect([revRefused(revSame), revRefused(revNext), codeRefused(codeBlocked), reviewMock.mock.calls.length, createAgent.mock.calls.length]).toEqual([true, true, true, 0, 0]);
    expect(revSame.output).toContain(REFUSAL); expect(revNext.output).toContain(REFUSAL); expect(codeBlocked.output).toContain(REFUSAL);
    expect(await loadVerdict(dir, diffHash(d3))).toEqual(v3);
    writeVerdict(stageCode("MARKER_OK"), { verdict: "approved" }); writeVerdict(stageCode("MARKER_A1")); writeVerdict(stageCode("MARKER_A2"));
    expect([(await runCodeRetry()).result?.ok, (await runReview()).result?.verdict]).toEqual([true, "approved"]);
  });

  it("Solomon ruling for the brain opens the gate and resets the branch rejection count", async () => {
    const { d3 } = seedThree("MARKER_B");
    const ruling = await arbitrate(d3, "approve"); const afterAt = Date.parse(ruling.record.timestamp);
    expect(ruling.ruling).toBe("approve"); expect(await checkVerdict(dir, d3)).toMatchObject({ ok: true, verdict: { reviewer: "solomon:gemini" } });
    stageCode("MARKER_B4"); expect((await runReview()).result?.verdict).toBe("approved");
    writeVerdict(stageCode("MARKER_B4_REJ"), { timestamp: new Date(afterAt + 1000).toISOString() });
    writeVerdict(stageCode("MARKER_B5_REJ"), { timestamp: new Date(afterAt + 2000).toISOString() });
    expect([(await runCodeRetry()).result?.ok, (await runReview()).result?.verdict]).toEqual([true, "approved"]);
    writeVerdict(stageCode("MARKER_B6_REJ"), { timestamp: new Date(afterAt + 3000).toISOString() }); reviewMock.mockClear(); createAgent.mockClear();
    const [rev, retry] = [await runReview(), await runCodeRetry()];
    expect([revRefused(rev), codeRefused(retry), reviewMock.mock.calls.length, createAgent.mock.calls.length]).toEqual([true, true, 0, 0]);
    expect(rev.output).toContain(REFUSAL); expect(retry.output).toContain(REFUSAL);
  });

  it("Solomon ruling for the reviewer keeps the gate closed, allows retry and review, and restarts the count", async () => {
    const { d3 } = seedThree("MARKER_R");
    const ruling = await arbitrate(d3, "reject"); const afterAt = Date.parse(ruling.record.timestamp);
    expect([ruling.ruling, (await checkVerdict(dir, d3)).ok]).toEqual(["reject", false]);
    expect([(await runCodeRetry()).result?.ok, createAgent.mock.calls.length]).toEqual([true, 1]);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_FINDING_HU5492");
    stageCode("MARKER_R4"); expect([(await runReview()).result?.verdict, reviewMock.mock.calls.length]).toEqual(["approved", 1]);
    writeVerdict(stageCode("MARKER_R4_REJ"), { timestamp: new Date(afterAt + 1000).toISOString() });
    writeVerdict(stageCode("MARKER_R5_REJ"), { timestamp: new Date(afterAt + 2000).toISOString() });
    expect([(await runCodeRetry()).result?.ok, (await runReview()).result?.verdict]).toEqual([true, "approved"]);
    writeVerdict(stageCode("MARKER_R6_REJ"), { timestamp: new Date(afterAt + 3000).toISOString() }); reviewMock.mockClear(); createAgent.mockClear();
    const [rev, retry] = [await runReview(), await runCodeRetry()];
    expect([revRefused(rev), codeRefused(retry), reviewMock.mock.calls.length, createAgent.mock.calls.length]).toEqual([true, true, 0, 0]);
    expect(rev.output).toContain(REFUSAL); expect(retry.output).toContain(REFUSAL);
  });

  it("applies to every project and every agent and cannot be configured off", async () => {
    writeVerdict(stageCode("MARKER_NC1"), { reviewer: "codex" }); writeVerdict(stageCode("MARKER_NC2"), { reviewer: "claude" }); writeVerdict(stageCode("MARKER_NC3"), { reviewer: "gemini" });
    const disableCfg = baseCfg({
      coder: "gemini", roles: { coder: { provider: "gemini" }, reviewer: { provider: "codex" }, solomon: { provider: "claude" } },
      pipeline: { solomon: { enabled: false } }, brain: { bypass_solomon_on_correctness: true },
      method_gates: { solomon_after_rejections: "off", max_rejections: 0, three_rejections: false }, review_gate: { solomon_after_rejections: false, max_rejections: 0 },
    });
    const [rev, retry] = [await runReview(disableCfg), await runCodeRetry(disableCfg)];
    expect([revRefused(rev), codeRefused(retry), reviewMock.mock.calls.length, createAgent.mock.calls.length]).toEqual([true, true, 0, 0]);
    expect(rev.output).toContain(REFUSAL); expect(retry.output).toContain(REFUSAL);
  });
});
