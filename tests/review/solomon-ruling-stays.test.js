// HU-5826: a Solomon ruling on a diff is never replaced by a later review of the same diff.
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
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()),
  checkCardFirst: vi.fn(async () => ({ ok: true, mode: "pass", ref: "HU-5826", tier: null })),
}));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { reviewGateCommand, solomonCommand }, { diffHash, loadVerdict, saveVerdict, saveVerdictAt }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/review-gate.js"),
  import("../../src/review/verdict-store.js"),
]);
const { checkCardFirst } = await import("../../src/review/card-first.js");

const BRANCH = "fix/HU-5826-demo";
const SRC = "a.js";
const ISSUE = { id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description: "MARKER_FINDING_HU5826", suggested_fix: "fix a.js" };
const rejectedRecord = () => ({ verdict: "rejected", reviewer: "codex", branch: BRANCH, issues: [ISSUE], unanchored: [] });
const SIGNED_NOTEBOOK = ["# Notebook HU-5826", "## Contract", "- MARKER_CONTRACT_HU5826", "## Signatures", "- coder: claude", "- reviewer: codex", "- solomon: gemini"].join("\n");

const reviewerAnswer = ({ approved, summary, description = "MARKER_FINDING_HU5826" }) => ({
  ok: true,
  output: JSON.stringify({
    approved,
    blocking_issues: approved
      ? []
      : [{ id: "R-1", severity: "high", category: "correctness", file: SRC, line: 1, description, suggested_fix: "fix a.js" }],
    non_blocking_suggestions: [],
    summary,
    confidence: 0.9,
  }),
});

const solomonAnswer = (ruling, extra = {}) => ({
  ok: true,
  output: JSON.stringify({ ruling, reasoning: `MARKER_SOLOMON_${ruling.toUpperCase()}_HU5826`, ...extra }),
});

let dir, cwd0, exit0, reviewerTask, solomonTask;

const git = (...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

const cfg = () => ({
  projectDir: dir,
  roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "gemini" } },
});

const stageTag = (tag) => {
  fs.writeFileSync(path.join(dir, SRC), `export const a = "${tag}";\n`);
  git("add", SRC);
  return git("diff", "--cached");
};

async function capture(fn) {
  const lines = [];
  const log = vi.spyOn(console, "log").mockImplementation((m) => lines.push(String(m)));
  const err = vi.spyOn(console, "error").mockImplementation((m) => lines.push(String(m)));
  process.exitCode = 0;
  try {
    return { result: await fn(), exitCode: process.exitCode, output: lines.join("\n") };
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
}

const runReviewStaged = () => capture(() => reviewGateCommand({ config: cfg(), flags: { staged: true } }));
const runPreCommitCheck = () => capture(() => reviewGateCommand({ config: cfg(), flags: { check: true } }));
const runSolomon = () => capture(() => solomonCommand({ config: cfg(), flags: { position: "MARKER_POS_HU5826" } }));

beforeEach(() => {
  vi.clearAllMocks();
  cwd0 = process.cwd();
  exit0 = process.exitCode;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5826-")));
  git("init", "-q", "-b", BRANCH);
  fs.writeFileSync(path.join(dir, SRC), "export const a = 0;\n");
  git("add", SRC);
  git("commit", "-qm", "base");
  seedRagLedger(dir, [SRC]);
  process.chdir(dir);
  reviewerTask = vi.fn().mockResolvedValue(reviewerAnswer({ approved: false, summary: "MARKER_REJECTED_HU5826" }));
  solomonTask = vi.fn().mockResolvedValue(solomonAnswer("approve"));
  checkCardFirst.mockResolvedValue({ ok: true, mode: "pass", ref: "HU-5826", tier: null });
  createAgent.mockImplementation((provider) => ({ reviewTask: provider === "gemini" ? solomonTask : reviewerTask }));
  process.exitCode = 0;
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Solomon ruling stays across later reviews of the same diff (HU-5826)", () => {
  it("does not call the reviewer, keeps an approve ruling, says the diff was settled by Solomon, and passes the pre-commit gate", async () => {
    const diff = stageTag("MARKER_APPROVED_DIFF_HU5826");
    const hash = diffHash(diff);

    const first = await runReviewStaged();
    expect(first.result.verdict).toBe("rejected");
    expect(reviewerTask).toHaveBeenCalledTimes(1);

    const ruled = await runSolomon();
    expect(ruled.result.ruling).toBe("approve");
    expect(ruled.exitCode).toBe(0);

    const before = await loadVerdict(dir, hash);
    expect(before).toMatchObject({ verdict: "approved", reviewer: "solomon:gemini", arbitration: { ruling: "approve", solomon: "gemini" } });

    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: false, summary: "MARKER_LATER_REJECTION_HU5826" }));

    const rerun = await runReviewStaged();
    expect(reviewerTask).not.toHaveBeenCalled();
    expect(rerun.exitCode).toBe(0);
    expect(rerun.result).toMatchObject({ verdict: "approved", reviewer: "solomon:gemini" });
    expect(rerun.output).toMatch(/settled/i);
    expect(rerun.output).toMatch(/solomon/i);
    expect(await loadVerdict(dir, hash)).toEqual(before);

    const check = await runPreCommitCheck();
    expect(check.exitCode).toBe(0);
    expect(check.result.ok).toBe(true);
    expect(check.result.verdict).toMatchObject({
      verdict: "approved",
      reviewer: "solomon:gemini",
      arbitration: expect.objectContaining({ ruling: "approve", solomon: "gemini" }),
    });
  });

  it.each([
    { ruling: "reject", extra: {} },
    { ruling: "new_approach", extra: { approach: "MARKER_APPROACH_HU5826" } },
  ])("does not replace a Solomon $ruling ruling when kj review --staged runs again on the same diff", async ({ ruling, extra }) => {
    const diff = stageTag(`MARKER_RULED_${ruling.toUpperCase()}_HU5826`);
    const hash = diffHash(diff);

    await runReviewStaged();
    solomonTask.mockResolvedValueOnce(solomonAnswer(ruling, extra));
    const ruled = await runSolomon();
    expect(ruled.result.ruling).toBe(ruling);

    const before = await loadVerdict(dir, hash);
    expect(before).toMatchObject({ verdict: "rejected", arbitration: { ruling, solomon: "gemini" } });

    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: true, summary: "MARKER_LATER_APPROVAL_HU5826" }));

    const rerun = await runReviewStaged();
    expect(reviewerTask).not.toHaveBeenCalled();
    expect(rerun.exitCode).toBe(1);
    expect(rerun.result.verdict).toBe("rejected");
    expect(rerun.output).toMatch(/settled/i);
    expect(rerun.output).toMatch(/solomon/i);
    expect(await loadVerdict(dir, hash)).toEqual(before);

    const check = await runPreCommitCheck();
    expect(check.exitCode).toBe(1);
    expect(check.result.ok).toBe(false);
  });

  it("reviews a diff that differs from the ruled one as usual and leaves the ruled diff's verdict intact", async () => {
    const ruledDiff = stageTag("MARKER_RULED_V1_HU5826");
    const ruledHash = diffHash(ruledDiff);

    await runReviewStaged();
    await runSolomon();
    const ruledBefore = await loadVerdict(dir, ruledHash);

    const nextDiff = stageTag("MARKER_CHANGED_V2_HU5826");
    expect(diffHash(nextDiff)).not.toBe(ruledHash);

    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: true, summary: "MARKER_CODEX_V2_HU5826" }));

    const next = await runReviewStaged();
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(next.exitCode).toBe(0);
    expect(next.result).toMatchObject({ verdict: "approved", reviewer: "codex", diffHash: diffHash(nextDiff) });
    expect(next.output).not.toMatch(/settled.*solomon|solomon.*settled/i);
    expect(await loadVerdict(dir, ruledHash)).toEqual(ruledBefore);

    const check = await runPreCommitCheck();
    expect(check.exitCode).toBe(0);
    expect(check.result.ok).toBe(true);
    expect(check.result.verdict).toMatchObject({ verdict: "approved", reviewer: "codex", diffHash: diffHash(nextDiff) });
  });

  it("still calls the reviewer on a staged diff whose previous verdict has no Solomon ruling", async () => {
    stageTag("MARKER_UNRULED_DIFF_HU5826");

    const first = await runReviewStaged();
    expect(first.result.verdict).toBe("rejected");

    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: true, summary: "MARKER_RE_REVIEWED_HU5826" }));

    const second = await runReviewStaged();
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(second.exitCode).toBe(0);
    expect(second.result).toMatchObject({ verdict: "approved", reviewer: "codex" });
  });

  it("calls the reviewer again when Solomon approved a diff it did not read (unread-diff approval is not settled)", async () => {
    for (const tag of ["MARKER_UNREAD_1_HU5826", "MARKER_UNREAD_2_HU5826"]) {
      await saveVerdictAt(dir, diffHash(stageTag(tag)), rejectedRecord());
    }
    const unreadDiff = stageTag("MARKER_UNREAD_3_HU5826");
    const unreadHash = diffHash(unreadDiff);
    await saveVerdictAt(dir, unreadHash, rejectedRecord());
    stageTag("MARKER_UNREAD_4_HU5826");

    const ruled = await runSolomon();
    expect(ruled.exitCode).toBe(0);
    const afterSolomon = await loadVerdict(dir, unreadHash);
    expect(afterSolomon).toMatchObject({ verdict: "rejected", arbitration: { ruling: "approve", solomon: "gemini" } });

    stageTag("MARKER_UNREAD_3_HU5826");
    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: true, summary: "MARKER_UNREAD_REREVIEWED_HU5826" }));

    const rerun = await runReviewStaged();
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(rerun.exitCode).toBe(0);
    expect(rerun.result).toMatchObject({ verdict: "approved", reviewer: "codex", diffHash: unreadHash });
    expect(rerun.output).not.toMatch(/settled.*solomon|solomon.*settled/i);
  });

  it("calls the reviewer again when a 3-rejection loop stopped with reports instead of a ruling", async () => {
    fs.mkdirSync(path.join(dir, ".karajan", "notebooks"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "notebooks", "HU-5826.md"), `${SIGNED_NOTEBOOK}\n`);
    checkCardFirst.mockResolvedValue({ ok: true, mode: "pass", ref: "HU-5826", huId: "HU-5826", tier: "standard" });

    for (const tag of ["MARKER_STOP_1_HU5826", "MARKER_STOP_2_HU5826"]) {
      await saveVerdict(dir, stageTag(tag), rejectedRecord());
    }
    const stoppedDiff = stageTag("MARKER_STOP_3_HU5826");
    const stoppedHash = diffHash(stoppedDiff);
    await saveVerdict(dir, stoppedDiff, rejectedRecord());

    const reportReply = { ok: true, output: "Way forward: MARKER_LOOP_REPORT_HU5826\nDepartures: none" };
    solomonTask.mockResolvedValue(reportReply);
    reviewerTask.mockResolvedValue(reportReply);

    const stopped = await runSolomon();
    expect(stopped.exitCode).toBe(1);
    expect(stopped.result.reports).toHaveLength(3);
    const afterStop = await loadVerdict(dir, stoppedHash);
    expect(afterStop).toMatchObject({
      verdict: "rejected",
      arbitration: { ruling: "reject", solomon: "gemini", reports: stopped.result.reportsFile },
    });

    reviewerTask.mockClear();
    reviewerTask.mockResolvedValue(reviewerAnswer({ approved: true, summary: "MARKER_AFTER_REPORTS_HU5826" }));

    const rerun = await runReviewStaged();
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(rerun.exitCode).toBe(0);
    expect(rerun.result).toMatchObject({ verdict: "approved", reviewer: "codex", diffHash: stoppedHash });
    expect(rerun.output).not.toMatch(/settled.*solomon|solomon.*settled/i);
  });
});
