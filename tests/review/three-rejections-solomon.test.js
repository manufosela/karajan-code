// HU-5492: after 3 rejected reviews on a branch since its last approval or Solomon ruling,
// kj review --staged and kj code --retry refuse until Solomon arbitrates; not configurable off.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const reviewMock = vi.fn();
// Vitest can run an async vi.mock factory twice under concurrent imports: hoisted, both runs return the same function.
const { checkCardFirst, runSonarPregate } = vi.hoisted(() => ({
  checkCardFirst: vi.fn(async () => ({ ok: true, mode: "pass", ref: "HU-5492", tier: null })),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async ({ ref }) => (ref ? { huId: ref, title: "MARKER_CARD_TITLE", section: "MARKER_CARD_SECTION", acceptanceTests: [{ type: "gherkin", content: `MARKER_AC_${ref}` }], external: false } : null)) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ createAgent }, { buildCoderPrompt }, { codeCommand }, { reviewGateCommand, solomonCommand }, { rejectionsBeforeApproval }, { runSolomonArbitration }, { checkVerdict, diffHash, loadVerdict, saveVerdict }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/coder.js"), import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"),
  import("../../src/review/correction-rounds.js"), import("../../src/review/solomon-arbitration.js"), import("../../src/review/verdict-store.js"),
]);
const { resolveCardContext } = await import("../../src/prompts/card-context.js");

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

function writeVerdict(diff, { verdict = "rejected", reviewer = "codex", branch = BRANCH, timestamp, issues = verdict === "approved" ? [] : [ISSUE], unanchored = [], arbitration } = {}) {
  const hash = diffHash(diff);
  const store = path.join(dir, ".karajan", "reviews");
  fs.mkdirSync(store, { recursive: true });
  const record = { verdict, reviewer, branch, diffHash: hash, timestamp: timestamp ?? new Date(Date.now() - 600_000 + (++seq) * 1000).toISOString(), issues, unanchored, arbitration };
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
const runSolomon = (flags = {}) => capture(() => solomonCommand({ config: baseCfg(), flags: { position: "MARKER_POS_HU5492", ...flags } }));

beforeEach(() => {
  vi.clearAllMocks(); seq = 0; cwd0 = process.cwd(); exit0 = process.exitCode;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5492-"));
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, "a.js"), "export const a = 0;\n"); git("add", "a.js"); git("commit", "-qm", "base");
  seedRagLedger(dir, ["a.js"]); process.chdir(dir);
  reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789", branch: BRANCH, issues: [] });
  let coderOut = 0; createAgent.mockReturnValue({ runTask: vi.fn(async () => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/coder-output.js"), `export const out = ${++coderOut};\n`); return { ok: true, output: "done", exitCode: 0 }; }) });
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

  it("HU-5497: a binding refusal (solomon: null) is a ruling for the reviewer: it restarts the loop, as a Solomon ruling does", () => {
    const refused = [rec("x1", "rejected", "2026-10-14T01:00:00Z"), rec("x2", "rejected", "2026-10-14T02:00:00Z"), rec("x3", "rejected", "2026-10-14T03:00:00Z", { arbitration: { ruling: "reject", solomon: null } })];
    const next = rec("x4", "rejected", "2026-10-14T04:00:00Z");
    expect(rejectionsBeforeApproval(refused, { branch: BRANCH })).toBe(0);
    expect(rejectionsBeforeApproval([...refused, next], { branch: BRANCH })).toBe(1);
  });
});

describe("Solomon bias visibility (HU-5945)", () => {
  it.each(["approve", "reject"])("prints the repeated arbiter's same AI mark for %s", async (ruling) => {
    writeVerdict(stageCode("MARKER_BIAS_COMMAND"));
    createAgent.mockImplementation((provider) => provider === "gemini"
      ? { reviewTask: async () => ({ ok: false, error: "429 rate limit exceeded" }) }
      : solomonAgent(ruling));
    const config = baseCfg({ roles: { coder: { provider: "claude" }, solomon: { provider: "gemini", fallback: { provider: "claude" } } } });
    const result = await capture(() => solomonCommand({ config, flags: { position: "MARKER_POSITION" } }));
    expect(result.result?.ruling).toBe(ruling);
    expect(result.output).toMatch(/same AI[^\n]*claude/i);
  });

  it("shows the arbiter's mark on the stored approval read by verdictLines", async () => {
    const diff = stageCode("MARKER_BIAS_APPROVAL");
    writeVerdict(diff);
    const config = baseCfg({ roles: { coder: { provider: "claude" }, solomon: { provider: "gemini", fallback: { provider: "claude" } } } });
    const result = await runSolomonArbitration({ diff, position: "MARKER_POSITION", config, projectDir: dir, hostAgent: "claude", detectAgents: agentsUp("claude", "codex", "gemini"), createAgentFn: (who) => who === "gemini" ? { reviewTask: async () => ({ ok: false, error: "429 rate limit exceeded" }) } : solomonAgent("approve") });
    const { verdictLines } = await import("../../src/commands/review-gate.js");
    const stored = await loadVerdict(dir, diffHash(diff));
    expect(result.record.reviewer).toBe("solomon:claude");
    expect(verdictLines(stored).join("\n")).toMatch(/same AI[^\n]*claude/i);
    expect(stored.same_ai).not.toMatch(/codex/i);
  });

  it("does not give an independent Solomon approval the reviewer's bias mark", async () => {
    const diff = stageCode("MARKER_INDEPENDENT_APPROVAL");
    await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", same_ai: "codex is also coder", issues: [ISSUE] });
    const result = await arbitrate(diff, "approve");
    const stored = await loadVerdict(dir, diffHash(diff));
    const { verdictLines } = await import("../../src/commands/review-gate.js");
    expect(result.record.reviewer).toBe("solomon:gemini");
    expect(verdictLines(stored).join("\n")).not.toMatch(/same AI/i);
    expect(stored).not.toHaveProperty("same_ai");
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

  it("HU-5497: at the gate kj solomon reviews nothing itself (no sonar pre-gate), and no reviewer of the loop arbitrates, not even the configured one", async () => {
    writeVerdict(stageCode("MARKER_G1"), { reviewer: "gemini" });
    writeVerdict(stageCode("MARKER_G2"));
    writeVerdict(stageCode("MARKER_G3"));
    stageCode("MARKER_G4");
    const res = await runSolomon();
    expect([res.threw, runSonarPregate.mock.calls.length]).toEqual([true, 0]);
    expect(res.output).toContain("the brain (claude) and the reviewers (codex, gemini)");
  });

  it("HU-5497: at the gate Solomon reads the diff the loop's last review rejected, never the unreviewed staged one, and --finding is refused", async () => {
    writeVerdict(stageCode("MARKER_U1"));
    writeVerdict(stageCode("MARKER_U2"));
    await saveVerdict(dir, stageCode("MARKER_U3"), { verdict: "rejected", reviewer: "codex", branch: BRANCH, issues: [ISSUE], unanchored: [] });
    stageCode("MARKER_U4");
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    const refused = await runSolomon({ finding: "R-1" });
    expect([refused.output, agent.reviewTask.mock.calls.length]).toEqual([expect.stringMatching(/--finding R-1.*whole review/), 0]);
    const ruled = await runSolomon();
    const prompt = agent.reviewTask.mock.calls[0]?.[0].prompt ?? "";
    expect([ruled.exitCode, prompt.includes("MARKER_U3"), prompt.includes("MARKER_U4"), prompt.includes("UNREVIEWED")]).toEqual([0, true, false, false]);
  });

  it("HU-5497: at the gate the last rejection's security finding binds: Solomon is not asked, the refusal is recorded on that review, and kj code --retry gets the finding", async () => {
    writeVerdict(stageCode("MARKER_E1"));
    writeVerdict(stageCode("MARKER_E2"));
    const d3 = stageCode("MARKER_E3");
    writeVerdict(d3, { issues: [{ ...ISSUE, id: "S-1", category: "security", description: "MARKER_STALE_SEC_HU5497" }] });
    const d4 = stageCode("MARKER_E4");
    const refusal = await runSolomon();
    const record = await loadVerdict(dir, diffHash(d3));
    expect([refusal.exitCode, record.verdict, record.arbitration?.solomon, await loadVerdict(dir, diffHash(d4))]).toEqual([1, "rejected", null, null]);
    const retry = await runCodeRetry();
    expect([retry.result?.ok, createAgent.mock.calls.map(([provider]) => provider)]).toEqual([true, ["claude"]]);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_STALE_SEC_HU5497");
  });

  it("HU-5497: at the gate a binding security refusal is a ruling for the reviewer, never an approval: kj code --retry runs with the security finding as its task", async () => {
    writeVerdict(stageCode("MARKER_Z1"));
    writeVerdict(stageCode("MARKER_Z2"));
    const d3 = stageCode("MARKER_Z3");
    writeVerdict(d3, { issues: [{ ...ISSUE, id: "S-1", category: "security", description: "MARKER_SEC_FIX_HU5497" }] });
    const refusal = await runSolomon();
    const record = await loadVerdict(dir, diffHash(d3));
    const retry = await runCodeRetry();
    expect([refusal.exitCode, record.verdict, record.arbitration?.solomon, (await checkVerdict(dir, d3)).ok]).toEqual([1, "rejected", null, false]);
    expect([retry.result?.ok, createAgent.mock.calls.map(([provider]) => provider)]).toEqual([true, ["claude"]]);
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("MARKER_SEC_FIX_HU5497");
  });

  it("HU-5497: Solomon must verify the security findings of every round of the loop, not only the latest round's", async () => {
    writeVerdict(stageCode("MARKER_K1"), { issues: [{ ...ISSUE, id: "S-1", category: "security", description: "MARKER_SEC_R1_HU5497" }] });
    writeVerdict(stageCode("MARKER_K2"));
    writeVerdict(stageCode("MARKER_K3"));
    stageCode("MARKER_K4");
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    await runSolomon();
    const prompt = agent.reviewTask.mock.calls[0]?.[0].prompt ?? "";
    expect([/approve only if this diff fixes/.test(prompt), /## Security findings[^#]*MARKER_SEC_R1_HU5497/.test(prompt)]).toEqual([true, true]);
  });

  it("HU-5497: each round's unanchored findings reach Solomon, marked unverified", async () => {
    const loose = (n) => ({ unanchored: [{ ...ISSUE, id: `U-${n}`, description: `MARKER_LOOSE_${n}_HU5497`, reason: "the line is not in the diff" }] });
    writeVerdict(stageCode("MARKER_N1"), loose(1));
    writeVerdict(stageCode("MARKER_N2"));
    writeVerdict(stageCode("MARKER_N3"), loose(3));
    stageCode("MARKER_N4");
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    await runSolomon();
    const prompt = agent.reviewTask.mock.calls[0]?.[0].prompt ?? "";
    expect([1, 3].map((n) => new RegExp(`"unverified": \\[[^\\]]*MARKER_LOOSE_${n}_HU5497`).test(prompt))).toEqual([true, true]);
  });

  it("HU-5497: a security finding that did not anchor joins Solomon's checklist, unverified, and the ruling stays on the loop's last rejection with it", async () => {
    const loose = (n) => ({ unanchored: [{ ...ISSUE, id: `S-${n}`, category: "security", description: `MARKER_SEC_LOOSE_${n}_HU5497`, reason: "missing-file" }] });
    writeVerdict(stageCode("MARKER_W1"), loose(1));
    writeVerdict(stageCode("MARKER_W2"));
    const d3 = stageCode("MARKER_W3");
    writeVerdict(d3, loose(3));
    const d4 = stageCode("MARKER_W4");
    const agent = solomonAgent("reject");
    createAgent.mockReturnValue(agent);
    await runSolomon();
    const prompt = agent.reviewTask.mock.calls[0]?.[0].prompt ?? "";
    const checklist = prompt.split("## Security findings")[1]?.split("\n## ")[0] ?? "";
    const saved = await loadVerdict(dir, diffHash(d3));
    expect([1, 3].map((n) => checklist.includes(`MARKER_SEC_LOOSE_${n}_HU5497`))).toEqual([true, true]);
    expect([checklist.match(/"unverified": true/g)?.length, /"unverified"[^\n]*do not approve/.test(prompt)]).toEqual([2, true]);
    expect([saved.arbitration?.ruling, saved.unanchored]).toEqual(["reject", [expect.objectContaining({ description: "MARKER_SEC_LOOSE_3_HU5497" })]]);
    expect([await loadVerdict(dir, diffHash(d4)), prompt.includes("not kept"), prompt.includes("MARKER_W4")]).toEqual([null, true, false]);
  });

  it("HU-5497: on a retry a recorded new approach is the coder's task over the card's title and a written task; card and findings stay as context", async () => {
    writeVerdict(stageCode("MARKER_NA"), { arbitration: { ruling: "new_approach", approach: "MARKER_APPROACH_HU5497", solomon: "gemini" } });
    const res = await capture(() => codeCommand({ task: "MARKER_WRITTEN_HU5497", config: baseCfg(), logger: createNoopLoggerWithContext(), flags: { retry: true, card: "HU-5492" } }));
    const task = buildCoderPrompt.mock.calls.at(-1)?.[0].task ?? "";
    expect([res.result?.ok, task.endsWith("## Task\n\nMARKER_APPROACH_HU5497"), task.includes("MARKER_CARD_SECTION"), task.includes("MARKER_FINDING_HU5492")]).toEqual([true, true, true, true]);
  });

  it("HU-5497: at the 3-rejection gate --finding is refused even on a reviewed diff: Solomon rules on the whole review", async () => {
    const { d3, v3 } = seedThree("MARKER_F");
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    const res = await runSolomon({ finding: "R-1" });
    expect([res.output, agent.reviewTask.mock.calls.length, await loadVerdict(dir, diffHash(d3))]).toEqual([expect.stringMatching(/--finding R-1.*whole review/), 0, v3]);
  });

  it("HU-5497: Solomon reads the criteria of the card card-first resolves, and without a card it rules on the review alone", async () => {
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    checkCardFirst
      .mockResolvedValueOnce({ ok: true, mode: "warn", reason: "no card in the branch" })
      .mockResolvedValueOnce({ ok: true, mode: "pass", ref: "HU-0001", tier: null });
    seedThree("MARKER_C");
    stageCode("MARKER_C4");
    const withoutCard = await runSolomon();
    // The ruling restarted the loop: three later rejections call Solomon again.
    for (const n of [5, 6, 7]) {
      writeVerdict(stageCode(`MARKER_C${n}`), { timestamp: new Date(Date.now() + n * 1000).toISOString() });
    }
    stageCode("MARKER_C8");
    const withCard = await runSolomon();
    const [first, second] = agent.reviewTask.mock.calls.map(([call]) => call.prompt);
    expect([withoutCard.exitCode, withCard.exitCode, agent.reviewTask.mock.calls.length]).toEqual([0, 0, 2]);
    expect([first.includes("## The card's acceptance criteria"), second.includes("MARKER_AC_HU-0001")]).toEqual([false, true]);
  });

  it("HU-5497: every acceptance criterion and acceptance test of the card reaches Solomon, not only the first entry", async () => {
    seedThree("MARKER_Q");
    stageCode("MARKER_Q4");
    const agent = solomonAgent("approve");
    createAgent.mockReturnValue(agent);
    const acceptanceTests = [1, 2].map((n) => ({ type: "gherkin", content: `MARKER_AC${n}_HU5497` }));
    const tests = [{ type: "shell", content: "MARKER_TEST_HU5497" }];
    resolveCardContext.mockResolvedValueOnce({ huId: "HU-5492", acceptanceTests, tests, external: false });
    await runSolomon();
    expect(agent.reviewTask.mock.calls[0]?.[0].prompt).toMatch(/MARKER_AC1_HU5497[^]*MARKER_AC2_HU5497[^]*MARKER_TEST_HU5497/);
  });

  it("HU-5497: an approval at the gate opens only the loop's last rejection, with that review's own evidence; the staged diff goes to the reviewer", async () => {
    writeVerdict(stageCode("MARKER_EV1"));
    writeVerdict(stageCode("MARKER_EV2"));
    const d3 = stageCode("MARKER_EV3");
    const evidence = { sonar: { ran: true, projectKey: "MARKER_SONAR_EV3" }, rag: { covered: ["a.js"] } };
    await saveVerdict(dir, d3, { verdict: "rejected", reviewer: "codex", branch: BRANCH, issues: [ISSUE], unanchored: [], ...evidence });
    const d4 = stageCode("MARKER_EV4");
    createAgent.mockReturnValue(solomonAgent("approve"));
    const ruled = await runSolomon();
    const record = await loadVerdict(dir, diffHash(d3));
    expect([ruled.exitCode, record.verdict, record.reviewer, record.sonar, record.rag]).toEqual([0, "approved", "solomon:gemini", evidence.sonar, evidence.rag]);
    expect([await loadVerdict(dir, diffHash(d4)), (await checkVerdict(dir, d4)).ok]).toEqual([null, false]);
    expect(ruled.output).toContain("the staged diff has no review yet: run kj review --staged");
    expect([(await runReview()).result?.verdict, reviewMock.mock.calls.length]).toEqual(["approved", 1]);
  });

  it("HU-5497: kj solomon exits 0 on an approval of the loop's last rejection, yet the pre-commit check (kj review --check) still refuses the staged diff", async () => {
    seedThree("MARKER_PC");
    stageCode("MARKER_PC4");
    createAgent.mockReturnValue(solomonAgent("approve"));
    const ruled = await runSolomon();
    const check = await capture(() => reviewGateCommand({ config: { projectDir: dir }, flags: { check: true } }));
    expect([ruled.exitCode, check.result?.ok, check.exitCode]).toEqual([0, false, 1]);
  });

  it("HU-5497: an approval of a last rejection whose diff kj did not keep opens no gate: the rejection stays and the loop restarts", async () => {
    const { d3 } = seedThree("MARKER_NK");
    const d4 = stageCode("MARKER_NK4");
    createAgent.mockReturnValue(solomonAgent("approve"));
    const ruled = await runSolomon();
    const record = await loadVerdict(dir, diffHash(d3));
    expect(ruled.exitCode).toBe(0);
    expect(ruled.output).toContain("the staged diff has no review yet: run kj review --staged");
    expect(record.verdict).toBe("rejected");
    expect(record.arbitration).toMatchObject({ ruling: "approve", solomon: "gemini" });
    expect([ruled.result?.remaining, record.issues.map((issue) => issue.id)]).toEqual([["R-1"], ["R-1"]]);
    expect((await checkVerdict(dir, d3)).ok).toBe(false);
    expect(await loadVerdict(dir, diffHash(d4))).toBeNull();
    // A ruling for the brain leaves nothing to retry from: the staged diff goes to the reviewer.
    expect((await runCodeRetry()).output).toContain("run kj review --staged first");
    expect((await runReview()).result?.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });
});
