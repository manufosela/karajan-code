// HU-5826: a Solomon ruling on a diff is never replaced by a later review of the same diff.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";
const reviewMock = vi.fn();
const diffTestsMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: (...a) => diffTestsMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (o) => ({ ...(await o()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
const [{ reviewGateCommand }, { checkVerdict, diffHash, heldSolomonRuling, isSolomonApproval, loadVerdict, saveVerdict }] = await Promise.all([
  import("../../src/commands/review-gate.js"), import("../../src/review/verdict-store.js"),
]);
const BRANCH = "feat/HU-5826-demo";
let dir, plansDir, plans0, cwd0, exit0;
const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
const stage = (body) => { fs.writeFileSync(path.join(dir, "a.js"), body); git("add", "a.js"); return git("diff", "--cached"); };
const ruling = (ruled, reviewer = "solomon:gemini") => ({ verdict: ruled === "approve" ? "approved" : "rejected", reviewer, branch: BRANCH, issues: [], arbitration: { ruling: ruled } });
const reviewStaged = (config = {}) => reviewGateCommand({ config: { projectDir: dir, ...config }, flags: { staged: true } });
const redTests = () => ({ verdict: "rejected", reviewer: "diff-tests", issues: [{ severity: "high", description: "a.test.js failed" }] });
const logged = () => console.log.mock.calls.flat().join("\n");
const check = () => reviewGateCommand({ config: { projectDir: dir }, flags: { check: true } });
/** What the staged diff's gates produce, taken from a first review: a ruling carries its overridden review's sonar and rag (rulingRecord). */
const gateEvidence = async () => {
  await reviewStaged();
  const { sonar, rag } = reviewMock.mock.calls.at(-1)[0];
  reviewMock.mockClear(); diffTestsMock.mockClear();
  return { sonar, rag };
};

beforeEach(async () => {
  vi.clearAllMocks(); cwd0 = process.cwd(); exit0 = process.exitCode;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5826-")));
  git("init", "-q", "-b", BRANCH); fs.writeFileSync(path.join(dir, "a.js"), "export const a = 0;\n"); git("add", "a.js"); git("commit", "-qm", "base");
  plansDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5826-plans-"))); plans0 = process.env.KJ_PLANS_DIR; process.env.KJ_PLANS_DIR = plansDir;
  await savePlan(dir, { planId: "p1", version: 2, hus: [{ id: "HU-5826", short_id: "HU-5826", title: "Kept", status: "running", acceptance_criteria: ["AC"] }] });
  seedRagLedger(dir, ["a.js", "a.test.js"]); process.chdir(dir);
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  reviewMock.mockResolvedValue({ verdict: "rejected", reviewer: "codex", diffHash: "abc", branch: BRANCH, issues: [] });
  diffTestsMock.mockReset().mockResolvedValue({ rejection: null, note: null }); // mockReset: no queued rejection leaks into the next test
});
afterEach(() => { process.chdir(cwd0); if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0; fs.rmSync(plansDir, { recursive: true, force: true }); process.exitCode = exit0; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("Solomon ruling kept (HU-5826)", () => {
  it("does not call the reviewer, keeps the ruling and says it was settled", async () => {
    const diff = stage("export const a = 1;\n");
    const saved = await saveVerdict(dir, diff, { ...ruling("approve"), ...(await gateEvidence()) }); // the evidence its gates produce again: nothing changed
    const res = await reviewStaged();
    expect(diffTestsMock).toHaveBeenCalledTimes(1); // the gates still run: only the reviewer is skipped
    expect(reviewMock).not.toHaveBeenCalled();
    expect(res.eventId).toBe(saved.eventId);
    expect((await loadVerdict(dir, diffHash(diff))).eventId).toBe(saved.eventId);
    expect(process.exitCode).toBe(0);
    expect(logged()).toContain(`✓ settled by Solomon (gemini) for this exact diff (${diffHash(diff).slice(0, 12)}): no new review; the ruling stands`);
    expect((await checkVerdict(dir, diff)).ok).toBe(true);
  });

  it("records a gate's rejection holding the ruling, and gives the ruling back once the gate passes", async () => {
    const diff = stage("export const a = 1;\n");
    const saved = await saveVerdict(dir, diff, ruling("approve"));
    const red = redTests();
    diffTestsMock.mockResolvedValueOnce({ rejection: red, note: null }).mockResolvedValueOnce({ rejection: redTests(), note: null });
    expect(await reviewStaged()).toBe(red);
    expect(red).not.toHaveProperty("heldRuling");
    expect(process.exitCode).toBe(1);
    expect(await loadVerdict(dir, diffHash(diff))).toMatchObject({ verdict: "rejected", reviewer: "diff-tests", heldRuling: { eventId: saved.eventId } });
    expect((await checkVerdict(dir, diff)).ok).toBe(false);
    await reviewStaged(); // red again: the new rejection holds the same ruling
    const held = await loadVerdict(dir, diffHash(diff));
    expect(held.heldRuling.eventId).toBe(saved.eventId);
    const back = await reviewStaged();
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
    expect(back).toMatchObject({ verdict: "approved", reviewer: "solomon:gemini", branch: BRANCH, diffHash: diffHash(diff), arbitration: { ruling: "approve" } });
    expect(back).not.toHaveProperty("heldRuling");
    expect([saved.eventId, held.eventId]).not.toContain(back.eventId);
    expect((await loadVerdict(dir, diffHash(diff))).eventId).toBe(back.eventId);
    expect(logged()).toContain("settled by Solomon (gemini)");
    expect((await checkVerdict(dir, diff)).ok).toBe(true);
  });

  // the block a review run under a temporary Sonar or RAG grant leaves (tests/checks/method.test.js)
  it.each([
    ["Sonar", { sonar: { ran: false, mode: "granted", reason: "server down" } }],
    ["RAG", { rag: { mode: "granted", covered: [], uncovered: [] } }],
  ])("gives the ruling back with the evidence its gates produce now, in place of a lapsed %s grant's", async (_gate, lapsed) => {
    const diff = stage("export const a = 1;\n");
    const saved = await saveVerdict(dir, diff, { ...ruling("approve"), summary: "Arbitration overrode codex's rejection: fine", ...(await gateEvidence()), ...lapsed });
    expect((await check()).ok).toBe(false); // the grant expired: that block no longer opens the commit
    const res = await reviewStaged();
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
    const given = await loadVerdict(dir, diffHash(diff));
    expect(given.eventId).not.toBe(saved.eventId);
    expect(res.eventId).toBe(given.eventId);
    expect(given).toMatchObject({ verdict: "approved", reviewer: "solomon:gemini", branch: BRANCH, summary: saved.summary, arbitration: saved.arbitration });
    expect(given.sonar).toMatchObject({ ran: true, projectKey: "t", covered: ["a.js"], mode: "pass" });
    expect(given.rag).toMatchObject({ mode: "pass", covered: ["a.js"] });
    expect((await check()).ok).toBe(true);
    expect((await reviewStaged()).eventId).toBe(given.eventId); // nothing changed since: nothing saved
  });

  it("gives a held ruling back even when its evidence did not change", async () => {
    const diff = stage("export const a = 1;\n");
    const saved = await saveVerdict(dir, diff, { ...ruling("approve"), ...(await gateEvidence()) });
    diffTestsMock.mockResolvedValueOnce({ rejection: redTests(), note: null });
    await reviewStaged();
    const back = await reviewStaged();
    expect([back.verdict, back.reviewer, back.eventId === saved.eventId]).toEqual(["approved", "solomon:gemini", false]);
    expect((await checkVerdict(dir, diff)).ok).toBe(true);
  });

  it("the same evidence written in another key order is no change: nothing is saved", async () => {
    const diff = stage("export const a = 1;\n");
    const { sonar, rag } = await gateEvidence();
    const reversed = (block) => Object.fromEntries(Object.entries(block).toReversed());
    const saved = await saveVerdict(dir, diff, { ...ruling("approve"), sonar: reversed(sonar), rag: reversed(rag) });
    expect((await reviewStaged()).eventId).toBe(saved.eventId);
  });

  it("carries the walkthrough of a visible file as well, as a review record does", async () => {
    fs.writeFileSync(path.join(dir, "b.jsx"), "export const B = () => null;\n"); git("add", "b.jsx");
    await saveVerdict(dir, git("diff", "--cached"), { ...ruling("approve"), ...(await gateEvidence()) });
    const res = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true, walked: ["/b"], walkedWith: "chrome-devtools" } });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(res.ui).toEqual({ mode: "walked", walked: ["/b"], tool: "chrome-devtools", visible: ["b.jsx"] });
  });

  it("a gate's rejection with no ruling stored holds none", async () => {
    const diff = stage("export const a = 1;\n");
    diffTestsMock.mockResolvedValueOnce({ rejection: redTests(), note: null });
    await reviewStaged();
    expect(await loadVerdict(dir, diffHash(diff))).not.toHaveProperty("heldRuling");
  });

  it("still blocks on a gate it does not record (the steward) over a stored ruling", async () => {
    await saveVerdict(dir, stage("export const a = 1;\n"), ruling("approve"));
    const res = await reviewStaged({ method_gates: { steward: "block" } });
    expect(res).toMatchObject({ verdict: "rejected", reviewer: "steward" });
    expect(process.exitCode).toBe(1);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(logged()).not.toContain("settled by Solomon");
  });

  it("reviews a different diff as usual", async () => {
    await saveVerdict(dir, stage("export const a = 1;\n"), ruling("approve"));
    stage("export const a = 12;\n");
    await reviewStaged();
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });

  it("does not short-circuit on a ruling for the reviewer", async () => {
    await saveVerdict(dir, stage("export const a = 1;\n"), ruling("reject"));
    await reviewStaged();
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });

  it("isSolomonApproval only accepts an approving solomon ruling", () => {
    expect(isSolomonApproval(ruling("approve"))).toBe(true);
    expect(isSolomonApproval(ruling("reject"))).toBe(false);
    expect(isSolomonApproval(ruling("approve", "codex"))).toBe(false);
    expect(isSolomonApproval({ ...ruling("approve"), arbitration: undefined })).toBe(false);
    expect(isSolomonApproval(null)).toBe(false);
  });

  it("heldSolomonRuling: the ruling itself, the one a gate's rejection holds for the same diff, or none", () => {
    const hash = "a".repeat(64);
    const ruled = { ...ruling("approve"), diffHash: hash };
    const held = { ...redTests(), diffHash: hash, heldRuling: ruled };
    expect(heldSolomonRuling(ruled)).toBe(ruled);
    expect(heldSolomonRuling(held)).toBe(ruled);
    expect(heldSolomonRuling({ ...held, heldRuling: { ...ruled, diffHash: "b".repeat(64) } })).toBeNull();
    expect(heldSolomonRuling({ ...held, heldRuling: { ...ruling("reject"), diffHash: hash } })).toBeNull();
    expect(heldSolomonRuling(redTests())).toBeNull();
    expect(heldSolomonRuling(null)).toBeNull();
  });
});
