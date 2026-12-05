import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// HU-5413: on a subscription an audit is not billed, so kj audit docs do not mention an audit cost.
const root = new URL("../../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const docs = "apps/landing/docs/src/content/docs/";

describe.each([
  "handbook/commands/audit.mdx",
  "es/handbook/commands/audit.mdx",
])("kj audit handbook %s (HU-5413)", (page) => {
  it("does not mention an audit cost (excluding the basal cost metric)", () => {
    const text = read(`${docs}${page}`).replaceAll(/basal cost/gi, "");
    expect(text).not.toMatch(/\bcost[eo]?s?\b/i);
    expect(text).not.toMatch(/\bUSD\b/i);
  });
});

describe.each([
  "architecture/feature-tour.mdx",
  "es/architecture/feature-tour.mdx",
])("feature tour %s (HU-5413)", (page) => {
  it("audit usage card does not mention an audit cost", () => {
    const cards = [...read(`${docs}${page}`).matchAll(/<Card\b[^>]*>[\s\S]*?<\/Card>/g)].map((m) => m[0]);
    const auditUsageCard = cards.find((card) => card.includes("## LLM Usage"));
    expect(auditUsageCard).toBeDefined();
    expect(auditUsageCard).not.toMatch(/\bcost[eo]?s?\b/i);
    expect(auditUsageCard).not.toMatch(/\bUSD\b/i);
  });
});
