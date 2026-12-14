// HU-5688: kj agents list shows each role's backup chain next to its provider.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config.js", async (orig) => ({ ...(await orig()), loadProjectConfig: vi.fn(async () => null) }));

const { agentsCommand } = await import("../../src/commands/agents.js");

const rowFor = (lines, role) => lines.find((line) => new RegExp(`^${role}\\s+`).test(line)) ?? "";

describe("kj agents list shows each role's backup chain next to its provider (HU-5688)", () => {
  let logSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  async function renderList(config, subcommand = "list") {
    logSpy.mockClear();
    await agentsCommand({ config, subcommand });
    return logSpy.mock.calls.map((args) => args.join(" "));
  }

  it("prints each configured single-link backup right after that role's provider and before its scope", async () => {
    const lines = await renderList({
      roles: {
        coder: { provider: "claude", model: "opus", fallback: { provider: "codex" } },
        reviewer: { provider: "codex", fallback: { provider: "opencode" } },
        tester: { provider: "agy", fallback: { provider: "gemini" } },
        solomon: { provider: "agy", fallback: { provider: "kimi" } },
        security: { provider: "claude" },
      },
    });
    const [coder, reviewer, tester, solomon, security] = ["coder", "reviewer", "tester", "solomon", "security"].map((r) => rowFor(lines, r));

    expect(coder.indexOf("claude")).toBeGreaterThan(-1);
    expect(coder.indexOf("codex")).toBeGreaterThan(coder.indexOf("claude"));
    expect(coder.indexOf("global")).toBeGreaterThan(coder.indexOf("codex"));
    expect(reviewer.indexOf("codex")).toBeGreaterThan(-1);
    expect(reviewer.indexOf("opencode")).toBeGreaterThan(reviewer.indexOf("codex"));
    expect(reviewer.indexOf("global")).toBeGreaterThan(reviewer.indexOf("opencode"));
    expect(tester.indexOf("agy")).toBeGreaterThan(-1);
    expect(tester.indexOf("gemini")).toBeGreaterThan(tester.indexOf("agy"));
    expect(tester.indexOf("global")).toBeGreaterThan(tester.indexOf("gemini"));
    expect(solomon.indexOf("agy")).toBeGreaterThan(-1);
    expect(solomon.indexOf("kimi")).toBeGreaterThan(solomon.indexOf("agy"));
    expect(solomon.indexOf("global")).toBeGreaterThan(solomon.indexOf("kimi"));
    expect(security).toContain("claude");
    expect(security).not.toMatch(/\b(codex|opencode|gemini|kimi)\b/);
  });

  it("prints multi-link backup chains in declared order next to the provider", async () => {
    const lines = await renderList({
      roles: {
        coder: { provider: "claude" },
        reviewer: {
          provider: "codex",
          model: "o3",
          fallback: { provider: "agy", model: "MARKER_MODEL_HU5688", fallback: { provider: "opencode", fallback: { provider: "kimi" } } },
        },
        solomon: { provider: "agy", fallback: { provider: "opencode", fallback: { provider: "kimi" } } },
      },
    });
    const reviewer = rowFor(lines, "reviewer");
    const solomon = rowFor(lines, "solomon");

    expect(reviewer.indexOf("codex")).toBeGreaterThan(-1);
    expect(reviewer.indexOf("agy")).toBeGreaterThan(reviewer.indexOf("codex"));
    expect(reviewer.indexOf("opencode")).toBeGreaterThan(reviewer.indexOf("agy"));
    expect(reviewer.indexOf("kimi")).toBeGreaterThan(reviewer.indexOf("opencode"));
    expect(reviewer.indexOf("global")).toBeGreaterThan(reviewer.indexOf("kimi"));
    expect(solomon.indexOf("agy")).toBeGreaterThan(-1);
    expect(solomon.indexOf("opencode")).toBeGreaterThan(solomon.indexOf("agy"));
    expect(solomon.indexOf("kimi")).toBeGreaterThan(solomon.indexOf("opencode"));
    expect(solomon.indexOf("global")).toBeGreaterThan(solomon.indexOf("kimi"));
  });

  it("keeps each role's own backup chain when tester inherits Solomon's provider, and works for default list subcommand", async () => {
    const lines = await renderList({
      roles: {
        coder: { provider: "claude" },
        reviewer: { provider: "codex" },
        solomon: { provider: "agy", fallback: { provider: "kimi" } },
        tester: { provider: null, fallback: { provider: "opencode" } },
      },
    }, undefined);
    const tester = rowFor(lines, "tester");
    const solomon = rowFor(lines, "solomon");

    expect(tester.indexOf("agy")).toBeGreaterThan(-1);
    expect(tester.indexOf("opencode")).toBeGreaterThan(tester.indexOf("agy"));
    expect(tester.indexOf("global")).toBeGreaterThan(tester.indexOf("opencode"));
    expect(tester).not.toContain("kimi");
    expect(solomon.indexOf("agy")).toBeGreaterThan(-1);
    expect(solomon.indexOf("kimi")).toBeGreaterThan(solomon.indexOf("agy"));
    expect(solomon.indexOf("global")).toBeGreaterThan(solomon.indexOf("kimi"));
    expect(solomon).not.toContain("opencode");
  });
});
