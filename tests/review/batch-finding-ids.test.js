// HU-6263: a verdict joined from several review batches gives each finding its own id (R-1, R-2, R-3...).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verdictLines } from "../../src/commands/review-gate.js";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { retryBrief } from "../../src/review/retry-brief.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { checkVerdict, diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));
const revCfg = { roles: { reviewer: { provider: "codex" } } };
const solCfg = { roles: { reviewer: { provider: "codex" }, solomon: { provider: "gemini" } } };
const issue = (id, file, line, description, extra = {}) => ({
  id, severity: line > 2 ? "medium" : "high", category: "correctness", file, line, description, suggested_fix: "fix", ...extra,
});
const reply = (approved, blocking_issues, summary = "ok", solvedThreads) => JSON.stringify({
  approved, blocking_issues, non_blocking_suggestions: [], summary, confidence: 0.9,
  ...(solvedThreads ? { solvedThreads } : {}),
});

const batchReviewer = (byFile) => ({
  reviewTask: vi.fn(async ({ prompt }) => {
    const hit = Object.entries(byFile).find(([file]) => prompt.includes(`diff --git a/${file} b/${file}`));
    return { ok: true, output: hit[1] };
  }),
});

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-batch-ids-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const writeSrc = (rel, chars) => {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const text = `export const v1 = "${"x".repeat(chars)}";\nexport const v2 = 2;\n`;
  fs.writeFileSync(full, text);
  return [`diff --git a/${rel} b/${rel}`, "--- /dev/null", `+++ b/${rel}`, "@@ -0,0 +1,2 @@", ...text.trimEnd().split("\n").map((l) => `+${l}`)].join("\n");
};

const review = (diff, agent, extra = {}) => runOneShotReview({
  diff, config: revCfg, projectDir: dir, hostAgent: "claude",
  createAgentFn: () => agent, detectAgents: agentsUp("claude", "codex"), ...extra,
});

describe("batched review finding ids (HU-6263)", () => {
  it("numbers blocking findings across batches then unanchored findings from R-1 with unique ids", async () => {
    const diff = [writeSrc("src/a.js", 6500), writeSrc("src/b.js", 7000)].join("\n");
    const agent = batchReviewer({
      "src/a.js": reply(false, [issue("R-1", "src/a.js", 1, "MARKER_B1_BLK"), issue("R-2", "src/a.js", 999, "MARKER_B1_UNA")]),
      "src/b.js": reply(false, [issue("R-1", "src/b.js", 1, "MARKER_B2_BLK"), issue("R-2", "src/b.js", 999, "MARKER_B2_UNA")]),
    });
    const record = await review(diff, agent);
    const saved = await loadVerdict(dir, record.diffHash);
    const allIds = [...saved.issues, ...saved.unanchored].map((f) => f.id);

    expect(record.batches).toBe(2);
    expect(record.verdict).toBe("rejected");
    expect(saved.issues.map((i) => [i.id, i.file, i.line, i.description])).toEqual([
      ["R-1", "src/a.js", 1, "MARKER_B1_BLK"],
      ["R-2", "src/b.js", 1, "MARKER_B2_BLK"],
    ]);
    expect(saved.unanchored.map((u) => [u.id, u.file, u.line, u.description])).toEqual([
      ["R-3", "src/a.js", 999, "MARKER_B1_UNA"],
      ["R-4", "src/b.js", 999, "MARKER_B2_UNA"],
    ]);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("gives an unreviewed file an id from the same unique R-N series across batches", async () => {
    const huge = `diff --git a/src/huge.js b/src/huge.js\n--- /dev/null\n+++ b/src/huge.js\n@@ -0,0 +1 @@\n+${"y".repeat(DIFF_CLIP_CHARS + 500)}`;
    const diff = [writeSrc("src/a.js", 6500), writeSrc("src/b.js", 7000), huge].join("\n");
    const agent = batchReviewer({
      "src/a.js": reply(false, [issue("R-1", "src/a.js", 1, "MARKER_U_B1"), issue("R-2", "src/a.js", 999, "MARKER_U_B1_UNA")]),
      "src/b.js": reply(false, [issue("R-1", "src/b.js", 1, "MARKER_U_B2")]),
    });
    const record = await review(diff, agent);
    const allIds = [...record.issues, ...record.unanchored].map((f) => f.id);
    const unreviewed = record.issues.find((f) => f.file === "src/huge.js");

    expect(record.batches).toBe(2);
    expect(record.coverage.unreviewed).toEqual(["src/huge.js"]);
    expect(unreviewed).toBeDefined();
    expect(unreviewed.id).toMatch(/^R-\d+$/);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(allIds.toSorted((a, b) => Number(a.slice(2)) - Number(b.slice(2)))).toEqual(allIds.map((_, i) => `R-${i + 1}`));
  });

  it("rewrites batch-local finding references in summaries, descriptions and printed lines, leaving unknown ids intact", async () => {
    const diff = [writeSrc("src/a.js", 6500), writeSrc("src/b.js", 7000)].join("\n");
    const agent = batchReviewer({
      "src/a.js": reply(false, [issue("R-1", "src/a.js", 1, "MARKER_REF_B1")], "batch 1 hit R-1"),
      "src/b.js": reply(false, [
        issue("R-1", "src/b.js", 1, "MARKER_REF_B2_FIRST"),
        issue("R-2", "src/b.js", 2, "MARKER_REF_B2_SECOND (see R-1; unlike R-9)"),
      ], "batch 2 hit R-1 and R-2, not R-9"),
    });
    const record = await review(diff, agent);
    const printed = verdictLines(record).join("\n");

    expect(record.issues.map((i) => i.id)).toEqual(["R-1", "R-2", "R-3"]);
    expect(record.issues[2].description).toContain("see R-2");
    expect(record.issues[2].description).toContain("R-9");
    expect(record.issues[2].description).not.toContain("see R-1");
    expect(record.summary).toContain("batch 1 hit R-1");
    expect(record.summary).toContain("batch 2 hit R-2 and R-3, not R-9");
    expect(printed).toContain("see R-2");
    expect(printed).toContain("R-9");
    expect(printed).not.toContain("see R-1");
  });

  it("leaves solvedThreads untouched across batches even when a PR thread id is R-1", async () => {
    const diff = [writeSrc("src/a.js", 6500), writeSrc("src/b.js", 7000)].join("\n");
    const agent = batchReviewer({
      "src/a.js": reply(true, [], "ok a", ["R-1"]),
      "src/b.js": reply(true, [], "ok b", []),
    });
    const record = await review(diff, agent, { shownThreads: ["R-1"] });

    expect(record.verdict).toBe("approved");
    expect(record.batches).toBe(2);
    expect(record.solvedThreads).toEqual(["R-1"]);
  });

  it("keeps the reviewer's own finding ids and order when the diff fits one prompt", async () => {
    const diff = writeSrc("src/small.js", 80);
    const agent = batchReviewer({
      "src/small.js": reply(false, [issue("R-3", "src/small.js", 1, "MARKER_ONE_3"), issue("R-1", "src/small.js", 2, "MARKER_ONE_1")]),
    });
    const record = await review(diff, agent);

    expect(agent.reviewTask).toHaveBeenCalledTimes(1);
    expect(record.batches).toBeUndefined();
    expect(record.issues.map((i) => i.id)).toEqual(["R-3", "R-1"]);
  });

  it("refuses kj solomon --finding when an older verdict has duplicate ids, and allows unique ids", async () => {
    const oldDiff = "diff --git a/src/a.js b/src/a.js\n+export const a = 1;\n";
    await saveVerdict(dir, oldDiff, {
      verdict: "rejected", reviewer: "codex",
      issues: [
        issue("R-1", "src/a.js", 10, "MARKER_OLD_DUP_1"),
        issue("R-1", "src/b.js", 20, "MARKER_OLD_DUP_2"),
        issue("R-2", "src/c.js", 30, "MARKER_OLD_UNIQUE"),
      ],
    });
    const arbiter = { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "ok" }) })) };
    let caught;
    try {
      await runSolomonArbitration({
        diff: oldDiff, position: "R-1 is wrong", config: solCfg, projectDir: dir,
        hostAgent: "claude", findingId: "R-1", createAgentFn: () => arbiter, detectAgents: agentsUp("claude", "codex", "gemini"),
      });
    } catch (err) { caught = err; }

    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toContain("R-1");
    expect(caught.message).toMatch(/more than one/i);
    expect(caught.message).toMatch(/src\/a\.js[^\n]*10/);
    expect(caught.message).toMatch(/src\/b\.js[^\n]*20/);
    expect(arbiter.reviewTask).not.toHaveBeenCalled();
    expect((await loadVerdict(dir, diffHash(oldDiff))).arbitration).toBeUndefined();

    const ok = await runSolomonArbitration({
      diff: oldDiff, position: "R-2 is cosmetic", config: solCfg, projectDir: dir,
      hostAgent: "claude", findingId: "R-2", createAgentFn: () => arbiter, detectAgents: agentsUp("claude", "codex", "gemini"),
    });
    expect(arbiter.reviewTask).toHaveBeenCalledTimes(1);
    expect(ok.ruling).toBe("approve");
    expect(ok.remaining).toEqual(["R-1", "R-1"]);
  });

  it("exposes renumbered ids in the retry brief and arbitrates only the selected new id in kj solomon", async () => {
    const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "init");
    writeSrc("src/a.js", 6500);
    writeSrc("src/b.js", 7000);
    git("add", "src/a.js", "src/b.js");
    const staged = git("diff", "--cached");

    const revAgent = batchReviewer({
      "src/a.js": reply(false, [issue("R-1", "src/a.js", 1, "MARKER_RETRY_B1_1"), issue("R-2", "src/a.js", 2, "MARKER_RETRY_B1_2")]),
      "src/b.js": reply(false, [issue("R-1", "src/b.js", 1, "MARKER_RETRY_B2_1")]),
    });
    await review(staged, revAgent);

    const run = async (cmd, args) => (cmd === "git"
      ? runCommand("git", args, { cwd: dir })
      : { exitCode: 1, stderr: "no pull requests found for branch", stdout: "" });
    const brief = await retryBrief({ projectDir: dir, logger: { warn: vi.fn() }, run });

    expect(brief.review.section).toMatch(/R-1[^\n]*MARKER_RETRY_B1_1/);
    expect(brief.review.section).toMatch(/R-2[^\n]*MARKER_RETRY_B1_2/);
    expect(brief.review.section).toMatch(/R-3[^\n]*MARKER_RETRY_B2_1/);

    const arbiter = { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "ok" }) })) };
    const res = await runSolomonArbitration({
      diff: staged, position: "R-3 is wrong", config: solCfg, projectDir: dir,
      hostAgent: "claude", findingId: "R-3", createAgentFn: () => arbiter, detectAgents: agentsUp("claude", "codex", "gemini"),
    });
    const prompt = arbiter.reviewTask.mock.calls[0][0].prompt;

    expect(arbiter.reviewTask).toHaveBeenCalledTimes(1);
    expect(prompt).toContain("R-3");
    expect(prompt).toContain("MARKER_RETRY_B2_1");
    expect(prompt).not.toContain("MARKER_RETRY_B1_1");
    expect(prompt).not.toContain("MARKER_RETRY_B1_2");
    expect(res.ruling).toBe("approve");
    expect(res.remaining).toEqual(["R-1", "R-2"]);
    expect((await checkVerdict(dir, staged)).ok).toBe(false);
  });
});
