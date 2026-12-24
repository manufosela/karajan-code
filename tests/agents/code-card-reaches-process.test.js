import { describe, expect, it } from "vitest";
import { ClaudeAgent } from "../../src/agents/claude-agent.js";
import { buildMockEnvironment } from "../support/infrastructure-mocks.js";

describe("Claude coder card environment", () => {
  it.each([
    ["without output callback", undefined],
    ["with output callback", () => {}]
  ])("passes the card and role to the process %s", async (_label, onOutput) => {
    const { env, runner } = buildMockEnvironment();
    const agent = new ClaudeAgent("claude", { roles: {} }, {}, env);

    await agent.runTask({
      prompt: "MARKER_CODE_HU7",
      role: "coder",
      env: { KJ_POLICY_ROLE: "coder", KJ_CARD: "HU-7" },
      ...(onOutput ? { onOutput } : {})
    });

    expect(runner.lastCall.command).toMatch(/claude/);
    expect(runner.lastCall.options.env).toEqual(expect.objectContaining({
      KJ_CARD: "HU-7",
      KJ_POLICY_ROLE: "coder"
    }));
  });
});
