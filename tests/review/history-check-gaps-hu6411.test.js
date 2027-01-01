import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { loadVerdict } from "../../src/review/verdict-store.js";
import { batchDiff } from "../../src/review/diff-batches.js";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";

let dir;
const config = { roles: { reviewer: { provider: "codex" }, solomon: { provider: "gemini" } } };
const agents = async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true }));
const issue = (extra = {}) => ({ id: "R-1", severity: "high", category: "correctness", file: "src/a.js", line: 1, description: "MARKER_DEFECT", suggested_fix: "Fix it", ...extra });
const diffOf = (file, body) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${body}\n`;
const own = diffOf("src/a.js", "@@ -1 +1 @@\n-MARKER_ORIGINAL\n+MARKER_BROKEN");
const later = diffOf("src/a.js", "@@ -1 +1 @@\n-MARKER_BROKEN\n+MARKER_ORIGINAL\n@@ -50 +50 @@\n-MARKER_BEFORE\n+MARKER_AFTER");
const verdict = (issues) => JSON.stringify({ approved: issues.length === 0, blocking_issues: issues, non_blocking_suggestions: [], summary: "MARKER_REVIEW", confidence: 0.9 });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6411-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src/a.js"), `MARKER_ORIGINAL\n${"padding\n".repeat(48)}MARKER_AFTER\n`);
  fs.writeFileSync(path.join(dir, "src/b.js"), "MARKER_OTHER\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function review({ finding = issue(), state = "history", reason = "MARKER_REASON", laterDiff = later, netIncludesRestore = false, ownDiff = own, extraNet = "" } = {}) {
  const a = diffOf("src/a.js", `@@ -${netIncludesRestore ? "1,50 +1,50" : "50 +50"} @@\n${netIncludesRestore ? " MARKER_ORIGINAL\n" : ""}-MARKER_BEFORE\n+MARKER_AFTER\n+${"a".repeat(6500)}`);
  const b = diffOf("src/b.js", `@@ -1 +1 @@\n-MARKER_OLD\n+MARKER_OTHER\n+${"b".repeat(7000)}`);
  const diff = a + extraNet + b;
  const ask = vi.fn(async ({ prompt }) => {
    if (prompt.includes('"checks"')) return state === "failed" ? { ok: false, error: "MARKER_FAILURE" } : { ok: true, output: state === "unreadable" ? "MARKER_UNREADABLE" : JSON.stringify({ checks: [{ index: 0, state, ...(reason == null ? {} : { reason }) }] }) };
    return { ok: true, output: verdict(prompt.includes("diff --git a/src/a.js b/src/a.js") ? [finding] : []) };
  });
  const record = await runOneShotReview({ diff, config, projectDir: dir, hostAgent: "claude", createAgentFn: () => ({ reviewTask: ask }), detectAgents: agents, history: { own: ownDiff, later: async () => laterDiff }, range: { from: "MARKER_FROM", to: "MARKER_TO" } });
  return { record, saved: await loadVerdict(dir, record.diffHash), ask, diff };
}

describe("HU-6411 final state checks in batched range verdicts", () => {
  it.each([
    ["binary", "assets/marker.png", "Binary files a/assets/marker.png and b/assets/marker.png differ"],
    ["generated", "dist/marker.js", "# dist/marker.js: generated file, +300 -0 lines, contents left out of this prompt"],
  ])("checks when the same %s summary appears in all three diffs", async (_kind, file, summary) => {
    const omitted = diffOf(file, summary);
    const { saved, ask, diff } = await review({ state: "gone", ownDiff: own + omitted, extraNet: omitted, laterDiff: diffOf("src/a.js", "@@ -50 +50 @@\n-MARKER_BEFORE\n+MARKER_AFTER") + omitted });
    const plan = batchDiff(diff, { limit: DIFF_CLIP_CHARS, maxBatches: 10 });
    expect(plan.batches.some((batch) => batch.files.includes("src/a.js") && batch.files.includes(file))).toBe(true);
    expect(plan.coverage.unreviewed).not.toContain(file);
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(true);
    expect(saved.verdict).toBe("approved");
    expect(JSON.stringify(saved)).toContain("MARKER_REASON");
  });

  it("checks when a generated summary hides a line removed by a later full diff", async () => {
    const omitted = diffOf("dist/marker.js", "# dist/marker.js: generated file, +300 -0 lines, contents left out of this prompt");
    const removal = diffOf("dist/marker.js", "@@ -1 +0,0 @@\n-MARKER_GENERATED");
    const { saved, ask, diff } = await review({ state: "gone", ownDiff: own + omitted, extraNet: omitted, laterDiff: diffOf("src/a.js", "@@ -50 +50 @@\n-MARKER_BEFORE\n+MARKER_AFTER") + removal });
    const plan = batchDiff(diff, { limit: DIFF_CLIP_CHARS, maxBatches: 10 });
    expect(plan.batches.some((batch) => batch.files.includes("src/a.js") && batch.files.includes("dist/marker.js"))).toBe(true);
    expect(plan.coverage.unreviewed).not.toContain("dist/marker.js");
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(true);
    expect(saved.verdict).toBe("approved");
    expect(JSON.stringify(saved)).toContain("MARKER_REASON");
  });

  it("does not check an untouched binary when all later changes are shown", async () => {
    const binary = diffOf("assets/marker.png", "Binary files a/assets/marker.png and b/assets/marker.png differ");
    const laterShown = diffOf("src/a.js", "@@ -50 +50 @@\n-MARKER_BEFORE\n+MARKER_AFTER");
    const { saved, ask, diff } = await review({ finding: issue({ line: 50 }), ownDiff: own + binary, extraNet: binary, laterDiff: laterShown });
    const plan = batchDiff(diff, { limit: DIFF_CLIP_CHARS, maxBatches: 10 });
    expect(plan.batches.some((batch) => batch.files.includes("src/a.js") && batch.files.includes("assets/marker.png"))).toBe(true);
    expect(plan.coverage.unreviewed).not.toContain("assets/marker.png");
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(false);
    expect(saved.verdict).toBe("rejected");
    expect(saved.issues).toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT" })]));
  });
  it.each([
    ["another file", { file: "src/other.js", line: 99 }],
    ["no file", { file: null, line: null }],
    ["the old path of a renamed file", { file: "src/old.js", line: 99 }],
  ])("retains a history finding naming %s among blocking issues", async (_label, fields) => {
    const renamed = diffOf("src/old.js", "similarity index 100%\nrename from src/old.js\nrename to src/new.js");
    const { saved, ask } = await review({ finding: issue(fields), laterDiff: later + renamed });
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(true);
    expect(saved.verdict).toBe("rejected");
    expect(saved.issues).toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT" })]));
    expect(saved.unanchored).not.toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT" })]));
  });

  it("refuses arbitration of a recorded history finding and leaves the range rejected", async () => {
    const { saved, diff } = await review({ finding: issue({ line: 50 }), laterDiff: later + diffOf("src/b.js", "@@ -1 +1 @@\n-MARKER_OLD\n+MARKER_OTHER") });
    const arbiter = vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_RULING" }) }));
    const result = await runSolomonArbitration({ diff, position: "MARKER_POSITION", config, projectDir: dir, findingId: saved.issues[0]?.id, hostAgent: "claude", detectAgents: agents, createAgentFn: () => ({ reviewTask: arbiter }) });
    const after = await loadVerdict(dir, saved.diffHash);
    expect(result.ruling).toBe("reject");
    expect(arbiter).not.toHaveBeenCalled();
    expect(after.verdict).toBe("rejected");
  });

  it("checks a restored line even when the batch contains the whole net diff of the later changed file", async () => {
    const { saved, ask } = await review({ state: "gone" });
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(true);
    expect(saved.verdict).toBe("approved");
    expect(JSON.stringify(saved)).toContain("MARKER_DEFECT");
    expect(JSON.stringify(saved)).toContain("MARKER_REASON");
  });

  it.each([["missing", null], ["empty", ""]])("keeps gone without a %s reason blocking and unchecked", async (_label, reason) => {
    const { saved } = await review({ finding: issue({ file: "src/other.js" }), state: "gone", reason });
    expect(saved.verdict).toBe("rejected");
    expect(saved.issues).toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT", unchecked: expect.any(String) })]));
  });

  it("does not ask for a check when the net diff shows the later changes whole", async () => {
    const laterShown = diffOf("src/a.js", "@@ -50 +50 @@\n-MARKER_BEFORE\n+MARKER_AFTER");
    const { saved, ask } = await review({ finding: issue({ line: 50 }), laterDiff: laterShown });
    expect(ask.mock.calls.some(([{ prompt }]) => prompt.includes('"checks"'))).toBe(false);
    expect(saved.verdict).toBe("rejected");
    expect(saved.issues).toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT" })]));
  });

  it.each(["failed", "unreadable"])("keeps a restored-line finding unchecked when the check is %s", async (state) => {
    const { saved } = await review({ state });
    expect(saved.verdict).toBe("rejected");
    expect(saved.issues).toEqual(expect.arrayContaining([expect.objectContaining({ description: "MARKER_DEFECT", unchecked: expect.any(String) })]));
  });

  it("keeps a present finding's category and allows arbitration", async () => {
    const { saved, diff } = await review({ finding: issue({ line: 50 }), state: "present", laterDiff: later + diffOf("src/b.js", "@@ -1 +1 @@\n-MARKER_OLD\n+MARKER_OTHER") });
    const arbiter = vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_RULING" }) }));
    expect(saved.issues[0].category).toBe("correctness");
    await runSolomonArbitration({ diff, position: "MARKER_POSITION", config, projectDir: dir, findingId: saved.issues[0].id, hostAgent: "claude", detectAgents: agents, createAgentFn: () => ({ reviewTask: arbiter }) });
    expect(arbiter).toHaveBeenCalled();
  });
});
