// HU-5688: each backup offer names the agent its role runs on, resolved as the role's own command resolves it,
// and never proposes that agent nor one its run would skip as a backup.
import { describe, expect, it, vi } from "vitest";
import { __test__ } from "../../src/commands/init.js";

const agents = (...names) => names.map((name) => ({ name, available: true, version: "1.0.0" }));
const panel = (roles = {}) => ({ coder: "claude", reviewer: "codex", roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, ...roles } });

/** Every backup question asked, by role: the agent it names and the agents it offers. */
async function offers(config, installed, host) {
  const asked = {};
  const select = vi.fn(async (question, options) => {
    const [, role, primary] = /Fallback for (\w+) when (\S+) runs out/.exec(question);
    asked[role] = { primary, offered: options.map((o) => o.value).filter((v) => v !== "__none__") };
    return options[0]?.value;
  });
  const wizard = { select, confirm: vi.fn(async () => true), input: vi.fn(async () => "12") };
  await __test__.askFallbackChain(wizard, agents(...installed), config, { info: vi.fn(), warn: vi.fn() }, host);
  return asked;
}

describe("kj init backup offers name the agent each role runs on (HU-5688)", () => {
  it("a tester inheriting Solomon's agent: names it, and offers neither it nor the coder's", async () => {
    const { tester } = await offers(panel({ solomon: { provider: "agy" } }), ["claude", "codex", "gemini", "agy"], "claude");
    expect(tester).toEqual({ primary: "agy", offered: ["codex", "gemini", "claude"] });
  });

  it("Solomon unset: names the third AI kj solomon picks, and asks nothing for a tester that would be the coder", async () => {
    const asked = await offers(panel(), ["claude", "codex", "gemini", "opencode"], "claude");
    expect(asked.solomon).toEqual({ primary: "gemini", offered: ["opencode", "claude", "codex"] });
    expect(asked.tester).toBeDefined();
  });

  it("a planner on its own agent: names it, and never offers it as its own backup", async () => {
    const { planner } = await offers(panel({ planner: { provider: "gemini" } }), ["claude", "codex", "gemini"], "claude");
    expect(planner).toEqual({ primary: "gemini", offered: ["claude", "codex"] });
  });

  it("never offers the host as the reviewer's backup", async () => {
    const { reviewer } = await offers(panel(), ["claude", "codex", "gemini", "opencode"], "gemini");
    expect(reviewer).toEqual({ primary: "codex", offered: ["opencode", "claude", "gemini"] });
  });

  it("re-running init drops a saved backup the role can no longer take", async () => {
    const stale = { fallback: { provider: "claude" } };
    const config = panel({ reviewer: { provider: "codex", ...stale }, tester: { ...stale } });
    expect(Object.keys(await offers(config, ["claude", "codex"], "claude"))).toEqual(["coder", "reviewer", "planner", "tester", "solomon"]);
    expect(config.roles.reviewer.fallback.provider).toBe("claude");
    expect(config.roles.tester.fallback.provider).toBeDefined();
  });
});
