// HU-5655: the language-factor helpers the size judges share.
import { describe, expect, it } from "vitest";

import { annotateBudgetViolations, budgetNote, formatBudget, languageFactor } from "../../src/review/language-budget.js";
import { budgetedNet, weighedNet } from "../../src/review/loc-budget.js";

const policy = { invariants: [{ id: "loc-budget", kind: "diff-threshold", metric: "net_lines_added", max: 200 }, { id: "no-env", kind: "write" }] };

describe("languageFactor", () => {
  it("covers C/C++ headers and .htm, and falls back to 1 with no extension", () => {
    const files = ["include/a.h", "src/a.HPP", "site/index.htm", "Makefile", ".swift/notes"];
    expect(files.map(languageFactor)).toEqual([1.5, 1.5, 1.25, 1, 1]);
  });
});

describe("formatBudget and budgetNote", () => {
  it("prints whole numbers bare and fractions with at most two decimals", () => {
    expect([200, 200.5, 100 / 1.5].map(formatBudget)).toEqual(["200", "200.5", "66.67"]);
    expect(budgetNote(201, 201)).toBe("");
    expect(budgetNote(401, 200.5)).toBe(" (200.5 budget lines by language)");
  });
});

describe("annotateBudgetViolations", () => {
  const violations = [{ rule_id: "loc-budget", reason: "net_lines_added=225 supera el máximo 200" }, { rule_id: "no-env", reason: "write .env" }];

  it("names the raw lines only on the net_lines_added invariant", () => {
    const [budget, other] = annotateBudgetViolations(violations, policy, { raw: 450, budget: 225 });
    expect(budget.reason).toBe("net_lines_added=225 supera el máximo 200 (450 raw net lines of code weigh 225 budget lines by language)");
    expect(other.reason).toBe("write .env");
  });

  it("leaves the violations as they are when no language weighs differently", () => {
    expect(annotateBudgetViolations(violations, policy, { raw: 250, budget: 250 })).toBe(violations);
  });
});

describe("weighedNet next to budgetedNet", () => {
  it("weighs a whole number of units per line, so thirds add up exactly", () => {
    const numstat = "100\t0\tsrc/A.kt\n200\t0\tsrc/B.kt\n";
    expect(weighedNet(numstat)).toMatchObject({ codeNet: 300, codeBudget: 200, testBudget: 0 });
    expect(budgetedNet(numstat)).toEqual({ net: 300, codeNet: 300, testNet: 0, exempt: 0 });
  });
});
