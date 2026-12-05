// HU-5292: the trust-boundary inventory reaches the user, in the summary and the structured result.
import { describe, it, expect } from "vitest";
import { formatDeterministicSummary } from "../../src/audit/deterministic-summary.js";
import { structuredResult } from "../../src/roles/audit-role.js";

const at = (kind, line) => ({ kind, file: "src/server.js", line, snippet: "x" });
const boundaries = [1, 2, 3, 4, 5].map((n) => at("subprocess", n)).concat(at("network-listener", 40));
const trustBoundaries = { available: true, scanned: 12, boundaries, byKind: { subprocess: 5, "network-listener": 1 } };
describe("trust boundaries in the summary and the structured result", () => {
  it("shows files scanned, total, a count per kind with at most 3 locations each, and when not available", () => {
    const md = formatDeterministicSummary({ trustBoundaries });
    expect(md).toContain("### Trust boundaries\n- Files scanned: 12\n- Boundaries: 6");
    expect(md).toContain("  - subprocess (5): src/server.js:1, src/server.js:2, src/server.js:3 ... and 2 more");
    expect(md).toContain("  - network-listener (1): src/server.js:40");
    expect(md).not.toMatch(/src\/server\.js:[45]\b/);
    expect(formatDeterministicSummary({ trustBoundaries: { ...trustBoundaries, unreadableCount: 2 } })).toContain("- Not read: 2 (inventory incomplete)");
    expect(formatDeterministicSummary({ trustBoundaries: { available: false, reason: "no dir" } })).toContain("### Trust boundaries\n- Status: not available — no dir");
    expect(formatDeterministicSummary({})).not.toContain("Trust boundaries");
  });

  it("structuredResult carries the inventory when it ran, and omits it when it did not", () => {
    const parsed = { summary: {}, dimensions: {}, topRecommendations: [] };
    expect(structuredResult(parsed, { trustBoundaries }, "codex").trustBoundaries).toBe(trustBoundaries);
    expect(structuredResult(parsed, { trustBoundaries: { available: false } }, "codex").trustBoundaries).toBeUndefined();
  });

  it("structuredResult keeps the dimensions the AI reviewed (HU-5367)", () => {
    expect(structuredResult({ summary: {}, dimensions: {}, reviewed: ["design"] }, {}, "codex").reviewed).toEqual(["design"]);
  });
});
