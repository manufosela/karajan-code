import { describe, expect, it } from "vitest";
import { SIDES, otherSide, CANNOT_FIX_RULE, cannotFixIn, cannotFixProblem, refusalsOf, refusedByBoth, refusedSince, reasonsText } from "../../src/hu/cannot-fix.js";

describe("HU-6393 cannot-fix answers", () => {
  it("tells each side how to hand over one thread without changing files", () => {
    expect(SIDES).toEqual(["tester", "coder"]);
    expect(otherSide("tester")).toBe("coder");
    expect(otherSide("coder")).toBe("tester");
    expect(CANNOT_FIX_RULE).toMatch(/change no file/i);
    expect(CANNOT_FIX_RULE).toMatch(/cannotFix/);
    expect(CANNOT_FIX_RULE).toMatch(/reason/i);
  });

  it("reads an answer and preserves missing fields for validation", () => {
    expect(cannotFixIn('{"cannotFix":{"finding":" MARKER_THREAD ","reason":" MARKER_REASON "}}')).toEqual({ finding: "MARKER_THREAD", reason: "MARKER_REASON" });
    expect(cannotFixIn('{"cannotFix":{"finding":"MARKER_THREAD"}}')).toEqual({ finding: "MARKER_THREAD", reason: "" });
    expect(cannotFixIn("MARKER_NO_ANSWER")).toBeNull();
  });

  it("accepts only a reasoned answer for a handed thread with no changed files", () => {
    const context = { side: "tester", handed: new Set(["MARKER_THREAD"]), changed: [] };
    expect(cannotFixProblem({ finding: "MARKER_THREAD", reason: "MARKER_REASON" }, context)).toBeNull();
    expect(cannotFixProblem({ finding: "MARKER_THREAD", reason: "MARKER_REASON" }, { ...context, changed: ["MARKER_FILE"] })).toMatch(/file changes.*MARKER_FILE/i);
    expect(cannotFixProblem({ finding: "MARKER_OTHER", reason: "MARKER_REASON" }, context)).toMatch(/MARKER_OTHER.*handed/i);
    expect(cannotFixProblem({ finding: "MARKER_THREAD", reason: "" }, context)).toMatch(/no reason/i);
  });

  it("keeps each side's latest reason for only the named thread and detects two refusals", () => {
    const events = [
      { cannotFix: { finding: "MARKER_THREAD", side: "tester", reason: "MARKER_OLD" } },
      { cannotFix: { finding: "MARKER_OTHER", side: "coder", reason: "MARKER_OTHER_REASON" } },
      { cannotFix: { finding: "MARKER_THREAD", side: "tester", reason: "MARKER_NEW" } },
      { cannotFix: { finding: "MARKER_THREAD", side: "coder", reason: "MARKER_CODER" } },
    ];
    const refusals = refusalsOf(events, "MARKER_THREAD");
    expect(refusals).toEqual({ tester: { reason: "MARKER_NEW", at: 2 }, coder: { reason: "MARKER_CODER", at: 3 } });
    expect(refusedByBoth(refusals)).toBeTruthy();
    expect(refusedByBoth(refusalsOf(events, "MARKER_OTHER"))).toBeFalsy();
    expect(reasonsText(refusals)).toContain("MARKER_NEW");
    expect(reasonsText(refusals)).toContain("MARKER_CODER");
    expect(reasonsText(refusals)).not.toContain("MARKER_OTHER_REASON");
  });

  it("only treats an answer after the hand-over as a refusal of that hand-over", () => {
    const refusals = { tester: { reason: "MARKER_REASON", at: 2 } };
    expect(refusedSince(refusals, { side: "tester", at: 1 })).toBe(true);
    expect(refusedSince(refusals, { side: "tester", at: 2 })).toBe(false);
    expect(refusedSince(refusals, { side: "coder", at: 1 })).toBe(false);
  });
});
