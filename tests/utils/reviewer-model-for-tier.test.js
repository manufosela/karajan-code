// HU-5451: the config's reviewer_model_by_tier overlays kj's table without mutating it.
import { describe, expect, it } from "vitest";
import { overlayTable, REVIEWER_MODEL_BY_TIER, reviewerModelForTier } from "../../src/utils/model-selector.js";

describe("reviewerModelForTier with reviewer_model_by_tier (HU-5451)", () => {
  it("prefers the config's tier, keeps the defaults elsewhere and never mutates kj's table", () => {
    const byTier = { codex: { standard: "gpt-x-terra" }, agy: { deep: "gemini-x" } };
    const pick = (provider, tier) => reviewerModelForTier({ provider, tier, byTier });
    expect([pick("codex", "standard"), pick("codex", "deep"), pick("agy", "deep"), pick("agy", "trivial")])
      .toEqual(["gpt-x-terra", REVIEWER_MODEL_BY_TIER.codex.deep, "gemini-x", null]);
    expect(overlayTable(REVIEWER_MODEL_BY_TIER, null)).toEqual(REVIEWER_MODEL_BY_TIER);
    expect(REVIEWER_MODEL_BY_TIER.codex.standard).not.toBe("gpt-x-terra");
  });
});
