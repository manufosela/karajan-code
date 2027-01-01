import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { readOnlyRoleRunner } from "../../src/brain/read-only-role.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
beforeEach(() => { vi.mocked(createAgent).mockReset(); vi.spyOn(console, "warn").mockImplementation(() => {}); });

describe("HU-6350 read-only roles", () => {
  it.each(["card-writer", "commiter", "pr-writer"])("passes configured limits to %s", async (role) => {
    const reviewTask = vi.fn(async () => ({ ok: true, output: "MARKER_RESULT" }));
    vi.mocked(createAgent).mockReturnValue({ reviewTask });
    await readOnlyRoleRunner({ session: { max_agent_silence_minutes: 2, max_iteration_minutes: 7 }, roles: { coder: { provider: "claude" } } }, role)({ prompt: "MARKER_PROMPT" });
    expect(reviewTask).toHaveBeenCalledWith(expect.objectContaining({ silenceTimeoutMs: 120000, timeoutMs: 420000 }));
  });

  it("retries a timed-out role with its backup and reports the duration without claiming quota", async () => {
    const calls = [];
    vi.mocked(createAgent).mockImplementation((provider) => ({ reviewTask: async () => {
      calls.push(provider);
      return provider === "claude" ? { ok: false, timedOut: true, error: "Timed out after 2 minutes without output" } : { ok: true, output: "MARKER_RESULT" };
    } }));
    const run = readOnlyRoleRunner({ session: { max_agent_silence_minutes: 2, max_iteration_minutes: 7 }, roles: { coder: { provider: "claude" }, commiter: { fallback: { provider: "codex" } } } }, "commiter");
    const result = await run({ prompt: "MARKER_PROMPT" });
    expect(result.provider).toBe("codex");
    expect(calls).toEqual(["claude", "codex"]);
    expect(vi.mocked(console.warn).mock.calls.flat().join("\n")).toMatch(/claude.*2.*(minute|min)/i);
    expect(vi.mocked(console.warn).mock.calls.flat().join("\n")).not.toMatch(/quota|rate limit/i);
  });
});
