// HU-5826: only a ruling's settled mark settles a diff, and a deterministic gate binds a settled diff too: its rejection is
// recorded over the ruling, which it keeps under it, and once the gate passes the ruling stands again with no new review.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/active-panel.js", async (orig) => ({ ...(await orig()), recordRoleActing: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn(async () => ({ ok: true, mode: "pass", ref: "HU-5826", tier: null })) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ createAgent }, { reviewGateCommand }, { diffHash, loadVerdict, saveVerdictAt }, { diffTestsGate }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/review-gate.js"), import("../../src/review/verdict-store.js"), import("../../src/review/diff-tests-gate.js"),
]);

let dir, cwd0, exit0, reviewerTask, hash;
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = () => ({ projectDir: dir, roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" } } });
const finding = { id: "R-1", severity: "high", category: "correctness", file: "a.js", line: 1, description: "x", suggested_fix: "y" };
const answer = (approved) => ({ ok: true, output: JSON.stringify({ approved, blocking_issues: approved ? [] : [finding], non_blocking_suggestions: [], summary: "s", confidence: 0.9 }) });
const review = (flags = { staged: true }) => reviewGateCommand({ config: cfg(), flags });
/** The staged diff's own rejected review, then the arbitration put on it (with the fields a ruling changes, when given). */
async function arbitrated(arbitration, ruled = {}) {
  await review();
  const own = await loadVerdict(dir, hash);
  return saveVerdictAt(dir, hash, { ...own, ...ruled, arbitration: { position: "p", ruling: "reject", reasoning: "r", ...arbitration } });
}

beforeEach(() => {
  vi.clearAllMocks();
  cwd0 = process.cwd();
  exit0 = process.exitCode;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5826b-")));
  git("init", "-q", "-b", "fix/HU-5826-demo");
  fs.writeFileSync(path.join(dir, "a.js"), "export const a = 0;\n");
  git("add", "a.js");
  git("commit", "-qm", "base");
  seedRagLedger(dir, ["a.js"]);
  process.chdir(dir);
  fs.writeFileSync(path.join(dir, "a.js"), "export const a = 1;\n");
  git("add", "a.js");
  hash = diffHash(git("diff", "--cached"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  reviewerTask = vi.fn().mockResolvedValue(answer(false));
  createAgent.mockImplementation(() => ({ reviewTask: reviewerTask }));
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("only a ruling's settled mark settles a diff (HU-5826)", () => {
  it.each([
    ["a gate's refusal", { solomon: null }],
    ["one naming Solomon with no settled mark", { solomon: "gemini" }],
  ])("reviews the diff again when its arbitration is %s", async (_, who) => {
    await arbitrated(who);
    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(answer(true));
    const again = await review();

    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(again.verdict).toBe("approved");
  });
});

// HU-5826 (codex on the first attempt): no ruling skips a deterministic gate, whose result can change with the diff unchanged.
describe("a deterministic gate binds a diff Solomon settled (HU-5826)", () => {
  it("records its rejection over the ruling, keeping the ruling under it, which stands again once the gate passes", async () => {
    const ruling = await arbitrated({ ruling: "approve", solomon: "gemini", settled: true }, { verdict: "approved", reviewer: "solomon:gemini", issues: [] });
    reviewerTask.mockClear();
    diffTestsGate.mockResolvedValueOnce({ rejection: { verdict: "rejected", reviewer: "diff-tests", issues: [{ severity: "high", description: "red" }] }, note: null });
    process.exitCode = 0;

    expect(await review()).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(process.exitCode).toBe(1);
    expect(await loadVerdict(dir, hash)).toMatchObject({ verdict: "rejected", reviewer: "diff-tests", settledRuling: ruling });
    expect(await review({ check: true })).toMatchObject({ ok: false });

    process.exitCode = 0;
    expect(await review()).toEqual(ruling);
    expect(process.exitCode).toBe(0);
    expect(await loadVerdict(dir, hash)).toEqual(ruling);
    expect(await review({ check: true })).toMatchObject({ ok: true });
    expect(reviewerTask).not.toHaveBeenCalled();
  });
});
