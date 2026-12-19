// HU-5830: a test that is not about the order of a card's steps takes every step as legal, so it keeps checking what
// it checked. Use it as: vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
// Tests about the order (tests/commands/card-flow-steps.test.js, tests/hu/card-flow.test.js) use the real gate.
import { vi } from "vitest";

export const legalStepGate = () => ({
  assertStep: vi.fn(async ({ step }) => ({ legal: true, step })),
});
