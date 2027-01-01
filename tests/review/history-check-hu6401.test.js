import { describe, expect, it, vi } from "vitest";
import { CLOSE, OPEN } from "../../src/review/finding-verifier.js";
import { settleHistory, wholeFiles } from "../../src/review/history-check.js";

const own = ["diff --git a/src/value.js b/src/value.js", "--- a/src/value.js", "+++ b/src/value.js", "@@ -1 +1 @@", "-MARKER_OLD", "+MARKER_BROKEN"].join("\n");
const later = own.replace("MARKER_BROKEN", "MARKER_FIXED");
const finding = { file: "src/value.js", line: 1, severity: "high", category: "correctness", description: "MARKER_DEFECT" };
const rejected = (issue = finding) => ({ approved: false, blocking_issues: [issue], non_blocking_suggestions: [], summary: "MARKER_REVIEW" });
const context = (ask, whole = []) => ({ whole, history: { own, later: async () => later }, ask });
const answer = (state) => ({ ok: true, output: JSON.stringify({ checks: [{ index: 0, state, reason: "MARKER_REASON" }] }) });

describe("HU-6401 batch history checks", () => {
  it("exports the closing delimiter used to protect the history-check prompt", async () => {
    const ask = vi.fn().mockResolvedValue(answer("gone"));
    await settleHistory(rejected(), context(ask));
    const prompt = ask.mock.calls[0][0];
    expect(CLOSE).toBe("<<<END_UNTRUSTED_FINDING>>>");
    expect(prompt).toContain(OPEN);
    expect(prompt).toContain(CLOSE);
    expect(prompt).toContain("MARKER_BROKEN");
    expect(prompt).toContain("MARKER_FIXED");
  });

  it("wholeFiles excludes split and unreviewed files", () => {
    const batch = { files: ["src/whole.js", "src/split.js", "src/omitted.js"] };
    const other = { files: ["src/split.js"] };
    expect(wholeFiles(batch, { batches: [batch, other], coverage: { unreviewed: ["src/omitted.js"] } })).toEqual(["src/whole.js"]);
  });

  it("settleHistory converts a fixed defect into a note before joining verdicts", async () => {
    const result = await settleHistory(rejected(), context(async () => answer("gone")));
    expect(result.verdict.approved).toBe(true);
    expect(result.verdict.blocking_issues).toEqual([]);
    expect(result.verdict.non_blocking_suggestions.join(" ")).toContain("MARKER_DEFECT");
  });

  it.each(["present", "history"])("settleHistory keeps %s findings blocking", async (state) => {
    const result = await settleHistory(rejected(), context(async () => answer(state)));
    expect(result.verdict.approved).toBe(false);
    expect(result.verdict.blocking_issues).toContainEqual(finding);
  });

  it.each(["failed", "unreadable"])("settleHistory keeps a %s check blocking and marks it unchecked", async (failure) => {
    const ask = failure === "failed" ? async () => { throw new Error("MARKER_CHECK_FAILED"); } : async () => ({ ok: true, output: "MARKER_UNREADABLE" });
    const result = await settleHistory(rejected(), context(ask));
    expect(result.verdict.approved).toBe(false);
    expect(result.verdict.blocking_issues[0]).toMatchObject({ description: "MARKER_DEFECT", unchecked: expect.any(String) });
  });

  it("does not ask again when the batch already shows the whole final file", async () => {
    const ask = vi.fn();
    const result = await settleHistory(rejected(), context(ask, ["src/value.js"]));
    expect(ask).not.toHaveBeenCalled();
    expect(result.verdict.blocking_issues).toEqual([finding]);
  });

  it("checks a fix in another file even when later changes exceed 12000 characters", async () => {
    const laterAcrossFiles = [
      later,
      "diff --git a/src/callee.js b/src/callee.js",
      "--- a/src/callee.js",
      "+++ b/src/callee.js",
      "@@ -1 +1,2 @@",
      `+${"MARKER_PADDING ".repeat(900)}`,
      "+MARKER_CROSS_FILE_FIX",
    ].join("\n");
    const ask = vi.fn().mockResolvedValue(answer("gone"));
    const result = await settleHistory(rejected(), {
      whole: ["src/value.js"],
      history: { own, later: async () => laterAcrossFiles },
      ask,
    });
    expect(laterAcrossFiles.length).toBeGreaterThan(12000);
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][0]).toContain("diff --git a/src/callee.js b/src/callee.js");
    expect(ask.mock.calls[0][0]).toContain("MARKER_CROSS_FILE_FIX");
    expect(result.verdict.approved).toBe(true);
    expect(result.verdict.blocking_issues).toEqual([]);
    expect(result.verdict.non_blocking_suggestions.join(" ")).toContain("MARKER_DEFECT");
  });

  it("keeps a removed history-exposure security finding blocking even if the check says gone", async () => {
    const exposure = { ...finding, category: "security", description: "MARKER_CREDENTIAL exposed in history" };
    const result = await settleHistory(rejected(exposure), context(async () => answer("gone")));
    expect(result.verdict.approved).toBe(false);
    expect(result.verdict.blocking_issues).toContainEqual(exposure);
  });
});
