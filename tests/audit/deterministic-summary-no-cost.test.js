import { describe, expect, it } from "vitest";
import { formatDeterministicSummary } from "../../src/audit/deterministic-summary.js";

// HU-5413: on a subscription an audit is not billed, so the deterministic
// intro talks about tokens spent, never about a cost.
describe("formatDeterministicSummary intro (HU-5413)", () => {
  const intro = formatDeterministicSummary({}).split("\n")[2];

  it("says the collectors spend zero tokens and the LLM pass spends tokens", () => {
    expect(intro).toContain("They spend zero tokens");
    expect(intro).toContain("(which spends tokens)");
  });

  it("does not mention a cost", () => {
    expect(intro).not.toMatch(/\bcosts?\b|\$|USD/i);
  });
});
