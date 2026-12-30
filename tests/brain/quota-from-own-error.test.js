import { expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { readOnlyRoleRunner } from "../../src/brain/read-only-role.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));

it("does not switch a read-only role for quota words in the echoed prompt", async () => {
  const backup = { reviewTask: vi.fn(async () => ({ ok: true, output: "MARKER_BACKUP" })) };
  vi.mocked(createAgent).mockImplementation((provider) => provider === "codex" ? { reviewTask: async ({ prompt }) => ({ ok: false, error: `OpenAI Codex v0.114.0\n--------\nuser\n${prompt}\nstream disconnected: invalid schema` }) } : backup);
  const run = readOnlyRoleRunner({ roles: { coder: { provider: "claude" }, commiter: { provider: "codex", fallback: { provider: "agy" } } } }, "commiter");
  const result = await run({ prompt: "Discuss usage limit and quota" }).catch((e) => e);
  expect(backup.reviewTask).not.toHaveBeenCalled();
  expect(result.message).toContain("stream disconnected: invalid schema");
});
