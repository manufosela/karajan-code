// HU-5688: listAgents exposes each role's own backup chain, in declared order.
import { describe, expect, it } from "vitest";
import { listAgents } from "../../src/commands/agents.js";

const rowFor = (rows, role) => rows.find((r) => r.role === role);

describe("listAgents backup chain (HU-5688)", () => {
  it("lists the declared chain in order and leaves roles without backup empty", () => {
    const rows = listAgents({
      roles: {
        reviewer: { provider: "codex", fallback: { provider: "agy", fallback: { provider: "opencode" } } },
        coder: { provider: "claude" },
      },
    });
    expect(rowFor(rows, "reviewer").backups).toEqual(["agy", "opencode"]);
    expect(rowFor(rows, "coder").backups).toEqual([]);
  });
});
