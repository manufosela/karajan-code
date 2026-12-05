// HU-5414: a reviewer_options.model pin (honoured by resolveRole) wins over the card tier too.
import { it, expect } from "vitest";
import { reviewerModelFromCard } from "../../src/commands/review-gate.js";

const deepCard = { ref: "HU-1", tier: "deep" };
const configWith = (pin) => ({ reviewer: "codex", roles: { reviewer: { provider: "codex", model: null } }, reviewer_options: { model: pin } });

it("keeps a reviewer_options.model pin on a deep card, else applies the tier model", async () => {
  const pinned = await reviewerModelFromCard({ config: configWith("gpt-6.1-terra"), projectDir: "/nope", card: deepCard });
  expect(pinned.roles.reviewer.model).toBeNull();
  const tiered = await reviewerModelFromCard({ config: configWith(null), projectDir: "/nope", card: deepCard });
  expect(tiered.roles.reviewer.model).toBe("gpt-6.2-sol");
});
