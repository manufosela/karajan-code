import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_MAX_WAIT_HOURS, panelRoles, panelLines, proposeBackup, backupOptions, setBackup, proposePanel, askBackups, applySingleAgent, clearSingleAgent, pinPrimaries } from "../../src/commands/init-panel.js";
import { authorOf, sameAiMark } from "../../src/review/reviewer-backups.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { resolveRole, resolveTester } from "../../src/config/role-resolver.js";

const agents = ["claude", "codex", "agy", "opencode"].map((name) => ({ name, available: true }));
const role = { key: "reviewer", primary: "codex", bias: new Map([["claude", "coder"], ["agy", "host"]]) };
const logger = () => ({ info: vi.fn(), warn: vi.fn() });

describe("panel backups (HU-5945)", () => {
  it.each([2, 3].flatMap((count) => {
    const available = agents.slice(0, count);
    return available.flatMap(({ name: coder }) => available.flatMap(({ name: reviewer }) =>
      coder === reviewer ? [] : available.map(({ name: host }) => ({ available, coder, reviewer, host }))));
  }))("saves the shown roles with $available.length agents: coder=$coder reviewer=$reviewer host=$host", async ({ available, coder, reviewer, host }) => {
    const config = { roles: { coder: { provider: coder }, reviewer: { provider: reviewer } } };
    const roles = await panelRoles(config, available, host);
    proposePanel(config, roles, available, logger());
    const tester = resolveTester(config);
    expect(tester.refused).toBeUndefined();
    expect(tester.provider).not.toBe(coder);
    for (const role of roles) {
      expect(resolveRole(config, role.key).provider).toBe(role.primary);
      expect(config.roles[role.key].fallback.provider).not.toBe(role.primary);
    }
  });
  it("arbitrates with the primary shown and saved by the two-agent panel", async () => {
    const available = agents.slice(0, 2);
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" } } };
    const log = logger();
    const roles = await panelRoles(config, available, "claude");
    const shown = panelLines(roles, available).find((line) => line.includes("solomon:"));
    proposePanel(config, roles, available, log);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-panel-contract-"));
    const diff = "diff --git a/x.js b/x.js\n+const ok = true;\n";
    const calls = [];
    try {
      await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [{ id: "C1", severity: "medium", category: "style", description: "naming" }] });
      const result = await runSolomonArbitration({
        diff, position: "MARKER_PANEL_POSITION", config, logger: log, projectDir: dir, hostAgent: "claude",
        detectAgents: async () => available,
        createAgentFn: (provider) => {
          calls.push(provider);
          return { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_PANEL_RULING" }) })) };
        },
      });
      expect(shown).toMatch(/solomon: codex → claude/);
      expect(config.roles.solomon).toMatchObject({ provider: "codex", fallback: { provider: "claude" } });
      expect(calls).toEqual(["codex"]);
      expect(result.solomon).toBe("codex");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("pins the refused tester but leaves an already resolved role untouched", () => {
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, tester: { provider: "claude" } } };
    pinPrimaries(config, [{ key: "reviewer", primary: "codex" }, { key: "tester", primary: "agy" }]);
    expect(config.roles).toEqual({ coder: { provider: "claude" }, reviewer: { provider: "codex" }, tester: { provider: "agy" } });
  });
  it("marks only the reviewer backup that repeats the coder in panel lines", () => {
    const roles = [
      { key: "coder", primary: "claude", bias: new Map() },
      { key: "reviewer", primary: "codex", bias: new Map([["claude", "coder"]]) },
      { key: "planner", primary: "claude", bias: new Map() },
      { key: "tester", primary: "claude", bias: new Map([["claude", "coder"]]) },
      { key: "solomon", primary: "claude", bias: new Map([["claude", "host"]]) },
    ];
    expect(panelLines(roles, agents.slice(0, 2))).toEqual([
      "  coder: claude → codex",
      "  reviewer: codex → claude (same AI as the coder)",
      "  planner: claude → codex",
      "  tester: claude → codex",
      "  solomon: claude → codex",
    ]);
  });
  it("identifies the author and creates a same-AI mark only for a repeated agent", () => {
    expect(authorOf("claude", { hostAgent: "agy", coder: "claude" })).toBe("panel coder");
    expect(authorOf("agy", { hostAgent: "agy", coder: "claude" })).toBe("host");
    expect(authorOf("codex", { hostAgent: "agy", coder: "claude" })).toBeNull();
    expect(sameAiMark("claude", "panel coder")).toMatch(/claude.*coder/);
    expect(sameAiMark("codex", null)).toBeNull();
  });
  it("resolves all five roles and records the relevant repeated agents", async () => {
    const roles = await panelRoles({ coder: "claude", reviewer: "codex", roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, tester: { provider: "agy" }, solomon: { provider: "agy" } } }, agents, "opencode");
    expect(roles.map((r) => r.key)).toEqual(["coder", "reviewer", "planner", "tester", "solomon"]);
    expect(roles.find((r) => r.key === "reviewer").bias.get("claude")).toBe("coder");
    expect(roles.find((r) => r.key === "solomon").bias.get("codex")).toBe("reviewer");
  });
  it("proposes independent backups first and labels repeated agents without offering none or the primary", () => {
    expect(proposeBackup(role, agents)).toBe("opencode");
    expect(proposeBackup(role, agents.slice(0, 3))).toBe("claude");
    expect(proposeBackup(role, [{ name: "codex" }])).toBeNull();
    const options = backupOptions(role, agents);
    expect(options.map((o) => o.value)).toEqual(["opencode", "claude", "agy"]);
    expect(options.find((o) => o.value === "claude").label).toMatch(/coder.*same AI/i);
    expect(options.find((o) => o.value === "agy").label).toMatch(/host.*same AI/i);
  });
  it("persists a biased selection with a warning and proposes defaults for each role", () => {
    const config = { roles: {} }; const log = logger();
    setBackup(config, role, "claude", 4, log);
    expect(config.roles.reviewer.fallback).toEqual({ provider: "claude", max_wait_hours: 4 });
    expect(log.warn.mock.calls.flat().join(" ")).toMatch(/coder.*same AI/i);
    proposePanel(config, [role], agents, log);
    expect(config.roles.reviewer.fallback).toEqual({ provider: "opencode", max_wait_hours: DEFAULT_MAX_WAIT_HOURS });
    expect(DEFAULT_MAX_WAIT_HOURS).toBe(12);
  });
  it("refuses a proposed panel when a role has no available backup", () => {
    const config = { roles: {} };
    expect(() => proposePanel(config, [role], [{ name: "codex" }], logger())).toThrow(/backup/i);
  });
  it("requires a selection and saves a chosen backup with its wait", async () => {
    const config = {}; const log = logger();
    const wizard = { input: vi.fn().mockResolvedValue("3"), select: vi.fn().mockResolvedValue("claude") };
    await askBackups(wizard, agents, config, [role], log);
    expect(config.roles.reviewer.fallback).toEqual({ provider: "claude", max_wait_hours: 3 });
    wizard.select.mockResolvedValue("__none__");
    await expect(askBackups(wizard, agents, {}, [role], log)).rejects.toThrow(/backup|needs one/i);
  });
  it.each([["0", 0], ["-1", 4], ["MARKER_NOT_A_NUMBER", 4]])("validates wait %s before saving", async (input, expected) => {
    const config = {}; const log = logger();
    const wizard = { input: vi.fn().mockResolvedValueOnce(input).mockResolvedValue("4"), select: vi.fn().mockResolvedValue("claude") };
    await askBackups(wizard, agents, config, [role], log);
    expect(config.roles.reviewer.fallback.max_wait_hours).toBe(expected);
    expect(wizard.input).toHaveBeenCalledTimes(input === "0" ? 1 : 2);
  });
  it("refuses after three invalid waits without saving anything", async () => {
    const config = {}; const log = logger();
    const wizard = {
      input: vi.fn().mockResolvedValueOnce("-1").mockResolvedValueOnce("MARKER_NOT_A_NUMBER").mockResolvedValueOnce("")
        .mockRejectedValue(new Error("Unexpected fourth wait question")),
      select: vi.fn(),
    };
    await expect(askBackups(wizard, agents, config, [role], log)).rejects.toThrow(/wait must be a number of hours, 0 or more/i);
    expect(wizard.input).toHaveBeenCalledTimes(3);
    expect(wizard.select).not.toHaveBeenCalled();
    expect(config).toEqual({});
    expect(log.warn.mock.calls.flat().join(" ")).not.toMatch(/\bthe\s+the\s+wait\b/i);
  });
  it("warns that a single agent uses separate contexts and clears that mode when the panel changes", () => {
    const config = { panel: { existing: true } }; const log = logger();
    applySingleAgent(config, "claude", log);
    expect(config.panel).toEqual({ existing: true, single_agent: true });
    expect(log.warn.mock.calls.flat().join(" ")).toMatch(/context/i);
    expect(log.warn.mock.calls.flat().join(" ")).toMatch(/same AI/i);
    clearSingleAgent(config);
    expect(config.panel).toEqual({ existing: true });
  });
});
