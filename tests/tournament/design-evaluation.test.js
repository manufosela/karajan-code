// HU-5805: kj decides only on an evaluation that compares A and B on every axis of its shape, each typed.
import { describe, expect, it } from "vitest";
import { isEvaluation } from "../../src/tournament/design.js";
const side = (A, B) => ({ A, B });
const reply = (over) => ({ verdict: "B", equivalent: false, tipping_factor: "B needs no migration", open_decisions: [],
  criteria_coverage: side({ AC1: "full" }, { AC1: "full" }), risks: side(["a migration"], []), complexity: side("low", "low"),
  reversibility: side("hard", "easy"), testing: side("unit tests", ["unit tests", "an e2e run"]), ...over });

describe("the evaluator's reply shape (HU-5805)", () => {
  it("is accepted as declared, with how each is tested as prose or as a list", () => expect(isEvaluation(reply())).toBe(true));
  it("is accepted for an equivalent verdict, which needs no tipping factor", () => expect(isEvaluation(reply({ verdict: "equivalent", equivalent: true, tipping_factor: "" }))).toBe(true));
  it("is accepted with required criterion ids when both A and B cover each", () => expect(isEvaluation(reply(), ["AC1"])).toBe(true));
  it.each([
    ["an axis that compares A only", { complexity: { A: "low" } }],
    ["risks given as prose", { risks: side("a migration", []) }],
    ["criteria coverage given as prose", { criteria_coverage: side("all of them", { AC1: "full" }) }],
    ["a testing entry that is not text", { testing: side("unit tests", 3) }],
    ["a winner whose tipping factor is blank", { tipping_factor: "  " }],
    ["empty criteria_coverage when AC1 is required", { criteria_coverage: side({}, {}) }, ["AC1"]],
    ["blank B coverage for required AC1", { criteria_coverage: side({ AC1: "full" }, { AC1: "" }) }, ["AC1"]],
  ])("is refused with %s", (_label, over, ids) => expect(ids ? isEvaluation(reply(over), ids) : isEvaluation(reply(over))).toBe(false));
});
