// HU-5830: a test that is not about the order of a card's steps takes every step as legal (HU-5834: the rest of the gate
// stays real). Use it as: vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
// Tests about the order (tests/commands/card-flow-steps.test.js, tests/hu/card-flow.test.js) use the real gate.
import { vi } from "vitest";

export const legalStepGate = async () => ({ ...(await vi.importActual("../../src/hu/step-gate.js")),
  assertStep: vi.fn(async ({ step }) => ({ legal: true, step })),
});
