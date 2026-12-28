// HU-6240: kj init without a terminal saves the default panel with backups, so kj test finds a tester.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectAvailableAgents: vi.fn(),
  detectHostAgent: vi.fn(() => null),
}));
vi.mock("../../src/utils/wizard.js", () => ({ isTTY: vi.fn(() => false), createWizard: vi.fn() }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());

import { initCommand } from "../../src/commands/init.js";
import { applyDefaultPanel, applySingleAgent, panelLines, panelRoles, proposePanel, warnRefusedTester } from "../../src/commands/init-panel.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { loadConfig } from "../../src/config/loader.js";
import { DEFAULTS } from "../../src/config/defaults.js";
import { resolveRole, resolveTester } from "../../src/config/role-resolver.js";
import { detectAvailableAgents, detectHostAgent, KNOWN_AGENTS } from "../../src/utils/agent-detect.js";
import { createWizard, isTTY } from "../../src/utils/wizard.js";

const BASE_FLAGS = { harden: false, ollama: false, rtk: false, squeezr: false, qmd: false, rulesync: false, sonar: false };
const agentList = (...names) => names.map((name) => ({ name, available: true, version: "1.0.0", install: `install ${name}` }));
const makeLogger = () => {
  const entries = { info: [], warn: [], error: [] };
  const push = (level) => (msg) => entries[level].push(String(msg));
  return { logger: { debug: () => {}, info: push("info"), warn: push("warn"), error: push("error") }, entries };
};

let tmp, home, projectDir, origCwd;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: projectDir, stdio: "pipe" });
const writeText = (rel, text) => {
  const full = path.join(projectDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, "utf8");
  return full;
};

beforeEach(() => {
  origCwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-init-no-tty-"));
  home = path.join(tmp, "home");
  projectDir = path.join(tmp, "project");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  process.chdir(projectDir);
  vi.stubEnv("KARAJAN_HOME", home);
  vi.clearAllMocks();
  isTTY.mockReturnValue(false);
  detectHostAgent.mockReturnValue(null);
});

afterEach(() => {
  process.exitCode = undefined;
  process.chdir(origCwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("kj init without a terminal (HU-6240)", () => {
  it("saves the proposed panel with backups for claude, codex and agy and prints it", async () => {
    const available = agentList("claude", "codex", "agy");
    detectAvailableAgents.mockResolvedValue(available);
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: BASE_FLAGS });

    const saved = yaml.load(fs.readFileSync(path.join(home, "kj.config.yml"), "utf8"));
    const expected = structuredClone(DEFAULTS);
    expected.coder = "claude";
    expected.reviewer = "codex";
    expected.roles.coder.provider = "claude";
    expected.roles.reviewer.provider = "codex";
    const expectedRoles = await panelRoles(expected, available, null);
    proposePanel(expected, expectedRoles, available, { info: () => {}, warn: () => {} });

    expect(createWizard).not.toHaveBeenCalled();
    for (const role of expectedRoles) {
      expect(resolveRole(saved, role.key).provider).toBe(role.primary);
      expect(saved.roles[role.key]?.fallback?.provider).toBe(expected.roles[role.key].fallback.provider);
      expect(saved.roles[role.key]?.fallback?.provider).not.toBe(role.primary);
    }
    expect(saved.panel?.single_agent).toBeUndefined();
    const infoText = entries.info.join("\n");
    for (const line of panelLines(expectedRoles, available)) expect(infoText).toContain(line);
  });

  it("treats --no-interactive in a terminal like no terminal and picks host/default agents", async () => {
    isTTY.mockReturnValue(true);
    detectHostAgent.mockReturnValue("agy");
    detectAvailableAgents.mockResolvedValue(agentList("codex", "agy"));
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: { ...BASE_FLAGS, noInteractive: true } });

    const saved = yaml.load(fs.readFileSync(path.join(home, "kj.config.yml"), "utf8"));
    expect(createWizard).not.toHaveBeenCalled();
    expect(saved.coder).toBe("agy");
    expect(saved.reviewer).toBe("codex");
    expect(saved.roles.tester.provider).toBe("codex");
    expect(saved.roles.tester.fallback.provider).toBe("agy");
    expect(entries.info.join("\n")).toContain("coder: agy → codex");
  });

  it("keeps --json stdout to one summary object and logs the panel through stderr", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { logger } = makeLogger();

    await initCommand({ logger, flags: { ...BASE_FLAGS, json: true } });

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(logSpy.mock.calls[0][0])).toMatchObject({ ok: true, interactive: false });
    expect(errSpy.mock.calls.flat().join("\n")).toContain("coder: claude → codex");
  });

  it("saves the single-agent panel of applySingleAgent and prints the wizard warning when one agent is installed", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("codex"));
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: BASE_FLAGS });

    const saved = yaml.load(fs.readFileSync(path.join(home, "kj.config.yml"), "utf8"));
    const expected = structuredClone(DEFAULTS);
    expected.coder = "codex";
    expected.reviewer = "codex";
    const expectedWarn = [];
    applySingleAgent(expected, "codex", { info: () => {}, warn: (m) => expectedWarn.push(String(m)) });

    expect(saved.coder).toBe("codex");
    expect(saved.reviewer).toBe("codex");
    expect(saved.panel?.single_agent).toBe(true);
    expect(saved.roles.reviewer.model).toBe(expected.roles.reviewer.model);
    const warnText = entries.warn.join("\n");
    for (const line of expectedWarn) expect(warnText).toContain(line);
  });

  it("says no agent was found, names how to install each one, and does not fail when none are installed", async () => {
    detectAvailableAgents.mockResolvedValue(KNOWN_AGENTS.map((a) => ({ ...a, available: false, version: null })));
    const { logger, entries } = makeLogger();

    await expect(initCommand({ logger, flags: BASE_FLAGS })).resolves.toBeUndefined();

    expect(process.exitCode).toBeUndefined();
    const warnText = entries.warn.join("\n");
    expect(warnText).toMatch(/no .*agent/i);
    for (const agent of KNOWN_AGENTS) {
      expect(warnText).toContain(agent.name);
      expect(warnText).toContain(agent.install);
    }
  });

  it("leaves an existing kj config file byte for byte as it was", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex", "agy"));
    const cfgPath = path.join(home, "kj.config.yml");
    fs.writeFileSync(cfgPath, "# MARKER_EXISTING_CONFIG_HU6240\ncoder: claude\nreviewer: codex\nroles:\n  tester:\n    provider: agy\n", "utf8");
    const before = fs.readFileSync(cfgPath);
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: BASE_FLAGS });

    expect(fs.readFileSync(cfgPath).equals(before)).toBe(true);
    expect(entries.warn.join("\n")).not.toMatch(/tester.*coder|unresolved/i);
  });

  it("warns once about a coder-or-unresolved tester, names kj init Reconfigure?, and leaves the config unchanged", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex", "agy"));
    const cfgPath = path.join(home, "kj.config.yml");
    fs.writeFileSync(cfgPath, "# MARKER_REFUSED_TESTER_HU6240\ncoder: claude\nreviewer: codex\nroles:\n  tester:\n    provider: claude\n", "utf8");
    const before = fs.readFileSync(cfgPath);
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: BASE_FLAGS });

    const combined = [...entries.warn, ...entries.info];
    const testerRefusals = combined.filter((line) => /tester/i.test(line) && /(?:coder|unresolved|no agent)/i.test(line));
    expect(fs.readFileSync(cfgPath).equals(before)).toBe(true);
    expect(testerRefusals).toHaveLength(1);
    expect(combined.join("\n")).toMatch(/kj init/i);
    expect(combined.join("\n")).toMatch(/Reconfigure\?/i);
  });

  it("writes no panel into a team repo's shared config and keeps the team's rules untouched", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex", "agy"));
    git("init", "-q");
    const policyPath = writeText(".karajan/policy.yml", "# MARKER_TEAM_POLICY_HU6240\nversion: 1\n");
    const rulesPath = writeText(".karajan/rules.yml", "# MARKER_TEAM_RULES_HU6240\nrules: []\n");
    const sharedPath = writeText(".karajan/kj.config.yml", "# MARKER_TEAM_CFG_HU6240\ncoder: claude\nreviewer: codex\n");
    git("add", "-A");
    git("commit", "-qm", "team");
    const [policyBefore, rulesBefore, sharedBefore] = [policyPath, rulesPath, sharedPath].map((p) => fs.readFileSync(p));
    const { logger } = makeLogger();

    await initCommand({ logger, flags: BASE_FLAGS });

    expect(fs.readFileSync(sharedPath).equals(sharedBefore)).toBe(true);
    expect(yaml.load(fs.readFileSync(sharedPath, "utf8"))?.panel).toBeUndefined();
    expect(fs.readFileSync(rulesPath).equals(rulesBefore)).toBe(true);
    expect(fs.readFileSync(policyPath).equals(policyBefore)).toBe(true);
  });

  it("lets kj test --card resolve a non-coder tester without refusing for the panel", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex"));
    git("init", "-q");
    writeText("src/a.js", "export const a = 1;\n");
    writeText(".gitignore", ".karajan/\n.kj/\n");
    git("add", "-A");
    git("commit", "-qm", "init");

    await initCommand({ logger: makeLogger().logger, flags: BASE_FLAGS });
    git("add", "-A");
    git("commit", "-qm", "after-init");

    const { config } = await loadConfig(projectDir);
    const deps = {
      resolveCardContext: vi.fn(async () => ({ huId: "HU-6240", title: "panel", section: "## Card HU-6240", acceptanceTests: [{ type: "gherkin", content: "Then tester resolves" }] })),
      assertAgentsAvailable: vi.fn(async () => undefined),
      createAgent: vi.fn((provider) => ({ runTask: vi.fn(async () => { writeText("tests/panel.test.js", "import { it } from 'vitest';\n"); return { ok: true, output: "done", exitCode: 0, provider }; }) })),
      resolveRagContext: vi.fn(async () => null),
      pinnedCommands: vi.fn(async () => ({})),
      runTestFiles: vi.fn(),
      takeCard: vi.fn(async () => undefined),
    };
    const result = await testAuthorCommand({ config: { ...config, projectDir }, logger: makeLogger().logger, flags: { card: "HU-6240" }, deps });

    expect(resolveTester(config)).toMatchObject({ provider: "codex" });
    expect(resolveTester(config).refused).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(deps.createAgent.mock.calls[0][0]).toBe("codex");
    expect(deps.createAgent.mock.calls[0][0]).not.toBe(config.coder);
  });

  const writeGlobalPanel = (tester = "agy") => {
    const globalPath = path.join(home, "kj.config.yml");
    const cfg = {
      coder: "codex",
      reviewer: "claude",
      roles: {
        coder: { provider: "codex", fallback: { provider: "agy", max_wait_hours: 3 } },
        reviewer: { provider: "claude", fallback: { provider: "codex", max_wait_hours: 3 } },
        planner: { fallback: { provider: "claude", max_wait_hours: 3 } },
        tester: { provider: tester, fallback: { provider: "claude", max_wait_hours: 3 } },
        solomon: { provider: "agy", fallback: { provider: "claude", max_wait_hours: 3 } },
      },
    };
    fs.writeFileSync(globalPath, `# MARKER_GLOBAL_PANEL_HU6240\n${yaml.dump(cfg)}`, "utf8");
    return { globalPath, before: fs.readFileSync(globalPath), roles: cfg.roles };
  };

  it("keeps the user's global panel when --local runs without a terminal and no project config exists", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex", "agy"));
    detectHostAgent.mockReturnValue("claude");
    const { globalPath, before, roles } = writeGlobalPanel("agy");
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: { ...BASE_FLAGS, local: true } });

    const { config: resolved } = await loadConfig(projectDir);
    expect(fs.readFileSync(globalPath).equals(before)).toBe(true);
    expect(resolved.coder).toBe("codex");
    expect(resolved.reviewer).toBe("claude");
    expect(resolveRole(resolved, "coder").provider).toBe("codex");
    expect(resolveRole(resolved, "reviewer").provider).toBe("claude");
    expect(resolveTester(resolved).provider).toBe("agy");
    for (const [key, role] of Object.entries(roles)) expect(resolved.roles[key].fallback).toEqual(role.fallback);
    expect(entries.info.join("\n")).not.toMatch(/Proposed panel/i);
  });

  it("keeps the global panel and warns once when --local runs without a terminal and global tester is the coder", async () => {
    detectAvailableAgents.mockResolvedValue(agentList("claude", "codex", "agy"));
    detectHostAgent.mockReturnValue("claude");
    const { globalPath, before, roles } = writeGlobalPanel("codex");
    const { logger, entries } = makeLogger();

    await initCommand({ logger, flags: { ...BASE_FLAGS, local: true } });

    const { config: resolved } = await loadConfig(projectDir);
    const combined = [...entries.warn, ...entries.info];
    const testerRefusals = combined.filter((line) => /tester/i.test(line) && /(?:coder|unresolved|no agent)/i.test(line));
    expect(fs.readFileSync(globalPath).equals(before)).toBe(true);
    expect(resolved.coder).toBe("codex");
    expect(resolved.reviewer).toBe("claude");
    expect(resolved.roles.tester.provider).toBe("codex");
    for (const [key, role] of Object.entries(roles)) expect(resolved.roles[key].fallback).toEqual(role.fallback);
    expect(entries.info.join("\n")).not.toMatch(/Proposed panel/i);
    expect(testerRefusals).toHaveLength(1);
    expect(combined.join("\n")).toMatch(/kj init/i);
    expect(combined.join("\n")).toMatch(/Reconfigure\?/i);
  });
});

describe("applyDefaultPanel and warnRefusedTester (HU-6240)", () => {
  it("applyDefaultPanel picks host and another installed agent, clears single_agent, logs and saves backups", async () => {
    const available = agentList("codex", "agy", "claude");
    const config = { ...structuredClone(DEFAULTS), panel: { single_agent: true } };
    const { logger, entries } = makeLogger();

    await applyDefaultPanel(config, available, "agy", logger);

    expect(config.coder).toBe("agy");
    expect(config.reviewer).toBe("codex");
    expect(config.roles.coder.provider).toBe("agy");
    expect(config.roles.reviewer.provider).toBe("codex");
    expect(config.panel.single_agent).toBeUndefined();
    expect(resolveTester(config).provider).not.toBe("agy");
    expect(resolveTester(config).refused).toBeUndefined();
    for (const key of ["coder", "reviewer", "planner", "tester", "solomon"]) {
      expect(config.roles[key].fallback?.provider).toBeTruthy();
      expect(config.roles[key].fallback?.provider).not.toBe(resolveRole(config, key).provider);
    }
    expect(entries.info.join("\n")).toContain("Proposed panel (agent → backup):");
    expect(entries.info.join("\n")).toContain("coder: agy →");
  });

  it("applyDefaultPanel falls back to first installed when host and config.coder are absent", async () => {
    const available = agentList("agy", "opencode");
    const config = { coder: "claude", reviewer: "codex", roles: {} };
    const { logger } = makeLogger();

    await applyDefaultPanel(config, available, null, logger);

    expect(config.coder).toBe("agy");
    expect(config.reviewer).toBe("opencode");
    expect(config.roles.coder.provider).toBe("agy");
    expect(config.roles.reviewer.provider).toBe("opencode");
  });

  it("applyDefaultPanel saves the single-agent panel and warns when only one agent is installed", async () => {
    const config = structuredClone(DEFAULTS);
    const { logger, entries } = makeLogger();

    await applyDefaultPanel(config, agentList("codex"), null, logger);

    expect(config.coder).toBe("codex");
    expect(config.reviewer).toBe("codex");
    expect(config.panel?.single_agent).toBe(true);
    expect(entries.warn.join("\n")).toMatch(/Only codex is installed/i);
    expect(entries.warn.join("\n")).toMatch(/same AI/i);
  });

  it("warnRefusedTester warns once with the fixing command when tester is coder or unresolved", () => {
    const sameLogger = makeLogger();
    const sameResult = warnRefusedTester({ coder: "claude", reviewer: "codex", roles: { tester: { provider: "claude" } } }, sameLogger.logger);
    expect(sameResult).toBe(true);
    expect(sameLogger.entries.warn).toHaveLength(1);
    expect(sameLogger.entries.warn[0]).toMatch(/kj test cannot find a tester/i);
    expect(sameLogger.entries.warn[0]).toMatch(/coder/i);
    expect(sameLogger.entries.warn[0]).toMatch(/kj init.*Reconfigure\?/i);

    const missingLogger = makeLogger();
    const missingResult = warnRefusedTester({ roles: {} }, missingLogger.logger);
    expect(missingResult).toBe(true);
    expect(missingLogger.entries.warn).toHaveLength(1);
    expect(missingLogger.entries.warn[0]).toMatch(/no agent resolves for the tester/i);
    expect(missingLogger.entries.warn[0]).toMatch(/kj init.*Reconfigure\?/i);
  });

  it("warnRefusedTester returns false without warning for a valid or single-agent panel", () => {
    const validLogger = makeLogger();
    expect(warnRefusedTester({ coder: "claude", reviewer: "codex", roles: { tester: { provider: "agy" } } }, validLogger.logger)).toBe(false);
    expect(validLogger.entries.warn).toHaveLength(0);

    const singleLogger = makeLogger();
    expect(warnRefusedTester({ coder: "claude", panel: { single_agent: true }, roles: { tester: { provider: "claude" } } }, singleLogger.logger)).toBe(false);
    expect(singleLogger.entries.warn).toHaveLength(0);
  });
});
