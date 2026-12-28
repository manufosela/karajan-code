// HU-5501: each rejected kj review --staged is recorded as its own event for the branch (append-only),
// so rejecting the same staged diff 3 times makes Solomon due while verdict files per diff hash stay as today.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn(async () => ({ ok: true, mode: "pass", ref: "HU-5501", tier: null })) }));
vi.mock("../../src/review/active-panel.js", async (orig) => ({ ...(await orig()), recordRoleActing: vi.fn() }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ createAgent }, { codeCommand }, { reviewGateCommand, solomonCommand }, { solomonDue }, { checkVerdict, diffHash, loadVerdict }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"),
  import("../../src/review/correction-rounds.js"), import("../../src/review/verdict-store.js"),
]);
const [REFUSAL, BRANCH, HASH_JSON] = ["3 rejections, run kj solomon --position-file <file>", "feat/hu-5501-demo", /^[a-f0-9]{64}\.json$/];
const rejectJson = (marker) => JSON.stringify({ approved: false, summary: `rejected ${marker}`, non_blocking_suggestions: [], confidence: 0.9, blocking_issues: [{ id: "R-1", severity: "high", category: "correctness", file: "a.js", line: 1, description: marker, suggested_fix: "fix a.js" }] });
const approveJson = (marker) => JSON.stringify({ approved: true, summary: `approved ${marker}`, blocking_issues: [], non_blocking_suggestions: [], confidence: 0.9 });

let dir, cwd0, exit0, reviewerTask, solomonTask, coderTask;
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = () => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "gemini" } }, development: { methodology: "tdd" } });
const stageCode = (tag) => { fs.writeFileSync(path.join(dir, "a.js"), `export const a = "${tag}";\n`); git("add", "a.js"); return git("diff", "--cached"); };
const hashVerdictFiles = () => fs.readdirSync(path.join(dir, ".karajan", "reviews")).filter((name) => HASH_JSON.test(name)).sort();
async function capture(fn) {
  const lines = [];
  const [log, err] = [vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m))), vi.spyOn(console, "error").mockImplementation((m) => lines.push(String(m)))];
  process.exitCode = 0;
  try { return { threw: false, result: await fn(lines), exitCode: process.exitCode, output: lines.join("\n") }; }
  catch (e) { return { threw: true, result: null, exitCode: 1, output: [...lines, e.message].join("\n") }; }
  finally { log.mockRestore(); err.mockRestore(); }
}
const runReview = () => capture(() => reviewGateCommand({ config: cfg(), flags: { staged: true } }));
const runRetry = () => capture((lines) => codeCommand({ task: "fix finding", config: cfg(), logger: { ...createNoopLoggerWithContext(), error: vi.fn((m) => lines.push(String(m))), warn: vi.fn((m) => lines.push(String(m))), info: vi.fn((m) => lines.push(String(m))) }, flags: { retry: true } }));
const runSolomon = (ruling) => { solomonTask.mockResolvedValueOnce({ ok: true, output: JSON.stringify({ ruling, reasoning: `MARKER_RULE_${ruling}_HU5501` }) }); return capture(() => solomonCommand({ config: cfg(), flags: { position: "MARKER_POS_HU5501" } })); };
const rejectOnce = (marker) => { reviewerTask.mockResolvedValueOnce({ ok: true, output: rejectJson(marker) }); return runReview(); };
const approveOnce = (marker) => { reviewerTask.mockResolvedValueOnce({ ok: true, output: approveJson(marker) }); return runReview(); };
const rejectN = async (n, prefix) => { for (let i = 1; i <= n; i++) await rejectOnce(`${prefix}${i}_HU5501`); };

beforeEach(() => {
  vi.clearAllMocks(); cwd0 = process.cwd(); exit0 = process.exitCode;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5501-"));
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, "a.js"), "export const a = 0;\n"); git("add", "a.js"); git("commit", "-qm", "base");
  seedRagLedger(dir, ["a.js"]); process.chdir(dir);
  reviewerTask = vi.fn().mockResolvedValue({ ok: true, output: approveJson("MARKER_DEFAULT_HU5501") });
  solomonTask = vi.fn().mockResolvedValue({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_SOLOMON_HU5501" }) });
  let coderOut = 0; coderTask = vi.fn(async () => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/coder-output.js"), `export const out = ${++coderOut};\n`); return { ok: true, output: "done", exitCode: 0 }; });
  createAgent.mockImplementation((p) => (p === "codex" ? { reviewTask: reviewerTask } : p === "gemini" ? { reviewTask: solomonTask } : { runTask: coderTask }));
});
afterEach(() => { process.chdir(cwd0); process.exitCode = exit0; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("3-rejection gate counts repeated rejections of the same diff (HU-5501)", () => {
  it("reviewing and rejecting the same staged diff three times makes Solomon due while verdict files per diff hash stay as today", async () => {
    const d1 = stageCode("MARKER_SAME_HU5501");
    const r1 = await rejectOnce("MARKER_REJ1_HU5501"); const due1 = await solomonDue(dir);
    const r2 = await rejectOnce("MARKER_REJ2_HU5501"); const [due2, retry2] = [await solomonDue(dir), await runRetry()];
    const r3 = await rejectOnce("MARKER_REJ3_HU5501"); const due3 = await solomonDue(dir);
    expect([r1.result?.verdict, r1.exitCode, due1, r2.result?.verdict, r2.exitCode, due2, retry2.result?.ok]).toEqual(["rejected", 1, null, "rejected", 1, null, true]);
    expect([r3.result?.verdict, r3.exitCode, reviewerTask.mock.calls.length]).toEqual(["rejected", 1, 3]);
    expect(due3).toContain(REFUSAL);
    const h1 = diffHash(d1); const stored = await loadVerdict(dir, h1);
    expect(hashVerdictFiles()).toEqual([`${h1}.json`]);
    expect(stored).toMatchObject({ verdict: "rejected", reviewer: "codex", diffHash: h1, branch: BRANCH });
    expect([stored.issues[0].description, (await checkVerdict(dir, d1)).ok]).toEqual(["MARKER_REJ3_HU5501", false]);
    reviewerTask.mockClear(); coderTask.mockClear();
    const [blockedSame, blockedRetry] = [await runReview(), await runRetry()];
    stageCode("MARKER_NEW_HU5501"); const blockedNew = await runReview();
    expect([blockedSame.result?.verdict, blockedSame.exitCode, blockedNew.result?.verdict, blockedNew.exitCode, blockedRetry.result?.ok]).toEqual(["rejected", 1, "rejected", 1, false]);
    expect([reviewerTask.mock.calls.length, coderTask.mock.calls.length]).toEqual([0, 0]);
    expect([blockedSame.output, blockedNew.output, blockedRetry.output].every((o) => o.includes(REFUSAL))).toBe(true);
  });

  it("counts repeated rejections across edits on the same branch and isolates other branches", async () => {
    git("checkout", "-qb", "feat/hu-5501-other");
    const dOther = stageCode("MARKER_OTHER_HU5501"); await rejectN(3, "MARKER_O");
    const dueOther = await solomonDue(dir);
    git("reset", "-q", "HEAD"); git("checkout", "--", "a.js"); git("checkout", "-q", BRANCH);
    const dueBefore = await solomonDue(dir);
    const dA = stageCode("MARKER_A_HU5501"); await rejectOnce("MARKER_A1_HU5501");
    const dB = stageCode("MARKER_B_HU5501"); await rejectOnce("MARKER_B1_HU5501");
    stageCode("MARKER_A_HU5501"); await rejectOnce("MARKER_A2_HU5501");
    const dueAfter = await solomonDue(dir); reviewerTask.mockClear(); const blocked = await runReview();
    expect(dueOther).toContain(REFUSAL);
    expect(dueBefore).toBeNull();
    expect(dueAfter).toContain(REFUSAL);
    expect([blocked.result?.verdict, blocked.exitCode, reviewerTask.mock.calls.length]).toEqual(["rejected", 1, 0]);
    expect(hashVerdictFiles()).toEqual([`${diffHash(dOther)}.json`, `${diffHash(dA)}.json`, `${diffHash(dB)}.json`].sort());
  });

  it("an approval resets the count even after repeated rejections of the same diff", async () => {
    const d1 = stageCode("MARKER_APP1_HU5501"); await rejectN(2, "MARKER_AR");
    const approved = await approveOnce("MARKER_AOK_HU5501"); const dueApproved = await solomonDue(dir);
    stageCode("MARKER_APP2_HU5501"); await rejectN(2, "MARKER_BR");
    const [due2, retry2] = [await solomonDue(dir), await runRetry()];
    await rejectOnce("MARKER_BR3_HU5501"); const due3 = await solomonDue(dir);
    reviewerTask.mockClear(); coderTask.mockClear();
    const [blockedRev, blockedRetry] = [await runReview(), await runRetry()];
    expect([approved.result?.verdict, approved.exitCode, (await checkVerdict(dir, d1)).ok, dueApproved, due2, retry2.result?.ok]).toEqual(["approved", 0, true, null, null, true]);
    expect(due3).toContain(REFUSAL);
    expect([blockedRev.result?.verdict, blockedRev.exitCode, blockedRetry.result?.ok, reviewerTask.mock.calls.length, coderTask.mock.calls.length]).toEqual(["rejected", 1, false, 0, 0]);
  });

  it("a Solomon ruling (approve or reject) resets the count after three rejections of the same diff", async () => {
    const d1 = stageCode("MARKER_SOL1_HU5501"); await rejectN(3, "MARKER_S");
    const [dueBefore, approved, dueAfterApp] = [await solomonDue(dir), await runSolomon("approve"), await solomonDue(dir)];
    const d2 = stageCode("MARKER_SOL2_HU5501"); await rejectN(2, "MARKER_T");
    const [dueMid1, retryMid1] = [await solomonDue(dir), await runRetry()];
    await rejectOnce("MARKER_T3_HU5501"); const dueAgain1 = await solomonDue(dir);
    const [rejected, dueAfterRej, retryAfterRej] = [await runSolomon("reject"), await solomonDue(dir), await runRetry()];
    stageCode("MARKER_SOL3_HU5501"); await rejectN(2, "MARKER_U"); const dueMid2 = await solomonDue(dir);
    await rejectOnce("MARKER_U3_HU5501"); const dueAgain2 = await solomonDue(dir);
    reviewerTask.mockClear(); const blockedEnd = await runReview();
    expect(dueBefore).toContain(REFUSAL);
    expect([approved.exitCode, (await checkVerdict(dir, d1)).ok, (await loadVerdict(dir, diffHash(d1))).reviewer, dueAfterApp]).toEqual([0, true, "solomon:gemini", null]);
    expect([dueMid1, retryMid1.result?.ok]).toEqual([null, true]);
    expect(dueAgain1).toContain(REFUSAL);
    expect([rejected.exitCode, (await checkVerdict(dir, d2)).ok, dueAfterRej, retryAfterRej.result?.ok, dueMid2]).toEqual([1, false, null, true, null]);
    expect(dueAgain2).toContain(REFUSAL);
    expect([blockedEnd.result?.verdict, blockedEnd.exitCode, reviewerTask.mock.calls.length]).toEqual(["rejected", 1, 0]);
  });
});
