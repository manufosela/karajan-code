// HU-5805: the card's criteria get stable ids AC1..ACn, and an evaluation stands only when A and B are each assessed on every one.
import { describe, expect, it } from "vitest";
import { isEvaluation, numberedCriteria } from "../../src/tournament/design.js";

const evaluation = (coverage) => ({ verdict: "A", equivalent: false, tipping_factor: "A is easier to revert", open_decisions: [], criteria_coverage: coverage,
  risks: { A: [], B: ["a migration"] }, complexity: { A: "low", B: "low" }, reversibility: { A: "easy", B: "hard" }, testing: { A: "unit tests", B: "unit tests" } });

describe("the card's criterion ids (HU-5805)", () => {
  it("numbers the criteria one per line in the card's order, skipping blank lines and trimming CRLF", () => expect(numberedCriteria({
    acceptanceTests: [{ content: "Given a\r\n\r\n  Given b  " }, { content: "Given c" }] })).toEqual([["AC1", "Given a"], ["AC2", "Given b"], ["AC3", "Given c"]]));
  it("gives a card with no criteria no ids", () => expect(numberedCriteria({ acceptanceTests: null })).toEqual([]));
  it("accepts an evaluation that assesses every id for both, whatever extra ids it adds", () => expect(isEvaluation(evaluation({
    A: { AC1: "full", AC2: "full", AC9: "extra" }, B: { AC1: "full", AC2: "partial" } }), ["AC1", "AC2"])).toBe(true));
  it.each([
    ["a whitespace-only assessment", { A: { AC1: "full", AC2: "full" }, B: { AC1: "full", AC2: "   " } }],
    ["a criterion A leaves out", { A: { AC1: "full" }, B: { AC1: "full", AC2: "full" } }],
    ["an assessment that is not text", { A: { AC1: "full", AC2: { trim: "x" } }, B: { AC1: "full", AC2: "full" } }],
  ])("refuses an evaluation with %s", (_label, coverage) => expect(isEvaluation(evaluation(coverage), ["AC1", "AC2"])).toBe(false));
});
