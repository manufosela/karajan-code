// HU-5688: kj init offers a backup for the tester, the reviewer and Solomon as it already
// does for the coder, never proposing the coder's agent for the tester or the reviewer,
// nor the host or reviewer for Solomon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultModelTiers } from "../../src/utils/model-selector.js";
import { resolveRole, resolveTester } from "../../src/config/role-resolver.js";

vi.mock("../../src/config.js", async (orig) => ({
  ...(await orig()),
  getConfigPath: vi.fn(() => "/fake/.karajan/kj.config.yml"),
  getProjectConfigPath: vi.fn(() => "/fake/project/.karajan/kj.config.yml"),
  loadConfig: vi.fn(),
  writeConfig: vi.fn(),
}));
vi.mock("../../src/utils/fs.js", () => ({ exists: vi.fn(async () => false), ensureDir: vi.fn(async () => undefined) }));
vi.mock("../../src/utils/paths.js", async (orig) => ({ ...(await orig()), getKarajanHome: vi.fn(() => "/fake/.karajan") }));
vi.mock("node:fs/promises", () => ({
  default: {
    writeFile: vi.fn(async () => undefined),
    readFile: vi.fn(async () => { throw new Error("not found"); }),
    appendFile: vi.fn(async () => undefined),
    mkdir: vi.fn(async () => undefined),
  },
}));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectAvailableAgents: vi.fn() }));
vi.mock("../../src/utils/wizard.js", () => ({ createWizard: vi.fn(), isTTY: vi.fn(() => true) }));
vi.mock("../../src/utils/team-repo.js", () => ({ isTeamRepo: vi.fn(() => false), teamAdoptions: vi.fn(() => []) }));
vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/commands/init-coder-rules.js", () => ({ ensureCoderRules: vi.fn(async () => undefined) }));
vi.mock("../../src/utils/stack-detect.js", () => ({ detectProjectStack: vi.fn(async () => ({ frameworks: [], language: null, suggestions: { skills: [] } })) }));
vi.mock("../../src/utils/telemetry.js", async (orig) => ({ ...(await orig()), sendTelemetryEvent: vi.fn(async () => undefined) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn(async () => undefined) }));
vi.mock("../../src/harden/phone-sign.js", () => ({ isPhoneEnrolled: vi.fn(() => true) }));
vi.mock("../../src/harden/manual-steps.js", () => ({ printManualSteps: vi.fn(async () => undefined) }));
vi.mock("../../src/environment/contract-commit.js", () => ({ contractChanges: vi.fn(() => []) }));
vi.mock("../../src/checks/repo-state.js", () => ({ defaultBranchProblem: vi.fn(() => null) }));
vi.mock("../../src/gates/summary.js", () => ({ rulesAtClose: vi.fn(() => []) }));
vi.mock("../../src/review/gate-gitignore.js", () => ({
  ensureContractBlockPresent: vi.fn(async () => ({ changed: false })),
  ensureGateTrackable: vi.fn(async () => ({ changed: false })),
  excludeLocalArtifacts: vi.fn(async () => undefined),
  PERSONAL_EXCLUDES: [],
}));

const HOST_ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "GEMINI_CLI", "OPENCODE"];
const SKIP_FLAGS = { harden: false, sonar: false, ollama: false, rtk: false, squeezr: false, qmd: false, rulesync: false };
const agentList = (...names) => names.map((name) => ({ name, available: true, version: "1.0.0", install: "" }));
const blankConfig = (roles = {}) => ({
  coder: "claude",
  reviewer: "codex",
  roles: { coder: { provider: null }, reviewer: { provider: null }, tester: { provider: null }, solomon: { provider: null }, ...roles },
  pipeline: { triage: {} },
  sonarqube: { enabled: false },
  development: { methodology: "tdd", require_test_changes: true },
});

function buildWizard(answers) {
  const selectCalls = [];
  const select = vi.fn(async (question, options) => {
    selectCalls.push({ question, options });
    if (/default.*coder/i.test(question)) return answers.coder;
    if (/default.*reviewer/i.test(question)) return answers.reviewer;
    if (/fallback|backup/i.test(question)) {
      for (const [role, value] of Object.entries(answers.fallbacks ?? {})) {
        if (new RegExp(`\\b${role}\\b`, "i").test(question)) return value;
      }
      return "__none__";
    }
    if (/^\s*tester\b/i.test(question)) return answers.tester ?? "__default__";
    if (/^\s*solomon\b/i.test(question)) return answers.solomon ?? "__default__";
    if (/methodology/i.test(question)) return "tdd";
    if (/language/i.test(question)) return "en";
    return "__default__";
  });
  const confirm = vi.fn(async (q) => /proposal/i.test(q) ? !answers.custom : /advanced agent routing|fallback|backup/i.test(q));
  const input = vi.fn(async (q, def = "") => (/hour|wait/i.test(q) ? String(answers.maxHours ?? "12") : def));
  return { wizard: { select, confirm, input, ask: vi.fn(async () => ""), close: vi.fn() }, selectCalls };
}

function proposedProviders(selectCalls, role) {
  const prompt = selectCalls.find(({ question }) => /fallback|backup/i.test(question) && new RegExp(`\\b${role}\\b`, "i").test(question));
  return prompt ? prompt.options.map((o) => o.value).filter((v) => v !== "__none__") : [];
}

describe("kj init backup offers for tester, reviewer and Solomon (HU-5688)", () => {
  let initCommand, loadConfig, writeConfig, detectAvailableAgents, createWizard, isTTY, savedHostEnv;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    savedHostEnv = Object.fromEntries(HOST_ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of HOST_ENV_KEYS) delete process.env[k];
    ({ loadConfig, writeConfig } = await import("../../src/config.js"));
    ({ detectAvailableAgents } = await import("../../src/utils/agent-detect.js"));
    ({ createWizard, isTTY } = await import("../../src/utils/wizard.js"));
    ({ initCommand } = await import("../../src/commands/init.js"));
    isTTY.mockReturnValue(true);
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedHostEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function runInit({ agents, hostEnv = {}, roles = {}, panel, answers }) {
    Object.assign(process.env, hostEnv);
    detectAvailableAgents.mockResolvedValue(agentList(...agents));
    loadConfig.mockImplementation(async () => ({ config: { ...blankConfig(roles), ...(panel ? { panel } : {}) }, exists: Boolean(panel) }));
    const { wizard, selectCalls } = buildWizard(answers);
    createWizard.mockReturnValue(wizard);
    const error = await initCommand({ logger, flags: SKIP_FLAGS }).catch((e) => e);
    return { selectCalls, wizard, written: writeConfig.mock.calls.at(-1)?.[1], error };
  }

  it("accepts one default proposal covering every role, even without advanced routing", async () => {
    const { written } = await runInit({
      agents: ["claude", "codex", "agy", "opencode"],
      answers: { coder: "claude", reviewer: "codex" },
    });
    expect(["coder", "reviewer", "tester", "planner", "solomon"].map((role) => written.roles[role]?.fallback?.provider)).toEqual(
      expect.arrayContaining([expect.any(String), expect.any(String), expect.any(String), expect.any(String), expect.any(String)]),
    );
    expect(written.panel?.single_agent).toBeUndefined();
  });

  it.each([false, true])("saves the displayed primary agents after proposal or custom backups (custom: %s)", async (custom) => {
    const fallbacks = { coder: "codex", reviewer: "opencode", planner: "codex", tester: "opencode", solomon: "opencode" };
    const { written } = await runInit({
      agents: ["claude", "codex", "agy", "opencode"], hostEnv: { CLAUDECODE: "1" },
      answers: { custom, coder: "claude", reviewer: "codex", fallbacks },
    });
    const keys = ["coder", "reviewer", "planner", "tester", "solomon"];
    const displayed = Object.fromEntries(logger.info.mock.calls.flat().map(String).flatMap((line) => {
      const match = line.match(/\b(coder|reviewer|planner|tester|solomon):\s*(\w+)\s*→/i);
      return match ? [[match[1].toLowerCase(), match[2]]] : [];
    }));
    expect(keys.map((key) => displayed[key])).toEqual(["claude", "codex", "claude", "agy", "agy"]);
    expect(keys.map((key) => resolveRole(written, key).provider)).toEqual(keys.map((key) => displayed[key]));
    expect(resolveTester(written)).toMatchObject({ provider: "agy" });
    expect(written.roles.planner?.provider).toBeUndefined();
  });

  it("drops another agent's prefixed model without a provider in single-agent mode", async () => {
    const { written } = await runInit({ agents: ["claude"], roles: { planner: { model: "codex/gpt-5.4" } }, answers: {} });
    expect(written.roles.planner.model).toBeUndefined();
    expect(resolveRole(written, "planner").provider).toBe("claude");
  });

  it("warns and records single-agent mode when only one agent is installed", async () => {
    const { written } = await runInit({ agents: ["claude"], answers: {} });
    expect(written.panel?.single_agent).toBe(true);
    const warning = logger.warn.mock.calls.flat().join(" ");
    expect(warning).toMatch(/claude/i);
    expect(warning).toMatch(/writ|cod/i);
    expect(warning).toMatch(/review/i);
  });

  it("removes unavailable providers and backups on a single-agent re-run", async () => {
    const keys = ["coder", "reviewer", "planner", "tester", "solomon"];
    const roles = Object.fromEntries(keys.map((key) => [key, { provider: "codex", fallback: { provider: "claude", model: "MARKER_OTHER_MODEL", fallback: { provider: "agy" } } }]));
    const { written } = await runInit({ agents: ["claude"], roles, answers: {} });
    expect(keys.map((key) => resolveRole(written, key).provider)).toEqual(keys.map(() => "claude"));
    expect(keys.map((key) => written.roles[key]?.fallback)).toEqual(keys.map(() => undefined));
  });

  it("shows each proposed role and backup and identifies repeated agents before asking", async () => {
    const { wizard, written } = await runInit({ agents: ["claude", "codex"], hostEnv: { CLAUDECODE: "1" }, answers: { coder: "claude", reviewer: "codex" } });
    const { panelRoles } = await import("../../src/commands/init-panel.js");
    const roles = await panelRoles(written, agentList("claude", "codex"), "claude");
    const question = wizard.confirm.mock.calls.find(([q]) => /proposal/i.test(q))?.[0] ?? "";
    const atQuestion = wizard.confirm.mock.invocationCallOrder.find((_, i) => /proposal/i.test(wizard.confirm.mock.calls[i][0]));
    const before = [...logger.info.mock.calls.map((c, i) => [logger.info.mock.invocationCallOrder[i], c[0]]), ...logger.warn.mock.calls.map((c, i) => [logger.warn.mock.invocationCallOrder[i], c[0]])].filter(([order]) => order < atQuestion).map(([, message]) => message).join("\n") + `\n${question}`;
    for (const { key, primary } of roles) {
      const line = before.split("\n").find((text) => new RegExp(`\\b${key}\\b`, "i").test(text) && text.includes(written.roles[key].fallback.provider)) ?? "";
      expect(line).toContain(written.roles[key].fallback.provider);
      expect(line).toContain(primary);
    }
    expect(before).toMatch(/reviewer[^\n]*claude[^\n]*(?:coder|same AI|repeat)/i);
    expect(before).not.toMatch(/independent AI per role/i);
  });

  it.each(["claude", "codex"])("chooses distinct coder and reviewer models for single-agent %s", async (agent) => {
    const unknown = await runInit({ agents: ["opencode"], answers: {} });
    expect(unknown.written.roles.coder.model).toBeUndefined();
    expect(unknown.written.roles.reviewer.model).toBeUndefined();
    const { written } = await runInit({ agents: [agent], answers: {} });
    const models = getDefaultModelTiers()[agent];
    expect(written.roles.coder.model).toBeUndefined();
    expect(Object.values(models)).toContain(written.roles.reviewer.model);
    expect(written.roles.reviewer.model).not.toBe(models.medium);
  });

  it("offers and saves each role's chosen backup and wait, never its own agent or no fallback", async () => {
    const choices = { coder: "codex", reviewer: "opencode", planner: "codex", tester: "opencode", solomon: "opencode" };
    const { selectCalls, written } = await runInit({ agents: ["claude", "codex", "agy", "opencode"], hostEnv: { CLAUDECODE: "1" }, answers: { custom: true, coder: "claude", reviewer: "codex", tester: "agy", solomon: "agy", maxHours: 6, fallbacks: choices } });
    for (const [role, own] of Object.entries({ coder: "claude", reviewer: "codex", planner: "claude", tester: "agy", solomon: "agy" })) {
      const prompt = selectCalls.find(({ question }) => /fallback|backup/i.test(question) && new RegExp(`\\b${role}\\b`, "i").test(question));
      expect(prompt?.options.map((option) => option.value)).not.toContain(own);
      expect(prompt?.options.map((option) => option.value)).not.toContain("__none__");
      expect(written?.roles?.[role]?.fallback).toEqual({ provider: choices[role], max_wait_hours: 6 });
    }
  });

  it("proposes independent agents for reviewer, tester and Solomon", async () => {
    const { written } = await runInit({ agents: ["claude", "codex", "agy", "opencode"], hostEnv: { CLAUDECODE: "1" }, answers: { coder: "claude", reviewer: "codex", tester: "agy", solomon: "agy" } });
    expect(written?.roles?.reviewer?.fallback?.provider).toBe("agy");
    expect(written?.roles?.tester?.fallback?.provider).toBe("codex");
    expect(written?.roles?.solomon?.fallback?.provider).toBe("opencode");
  });

  it("labels the coder as reviewer's backup and warns that verdicts are marked", async () => {
    const { selectCalls, written } = await runInit({ agents: ["claude", "codex"], hostEnv: { CLAUDECODE: "1" }, answers: { custom: true, coder: "claude", reviewer: "codex", fallbacks: { coder: "codex", reviewer: "claude", planner: "codex", tester: "claude", solomon: "claude" } } });
    const option = selectCalls.find(({ question }) => /(?:fallback|backup).*reviewer/i.test(question))?.options.find((o) => o.value === "claude");
    expect(option?.label ?? "").toMatch(/coder/i);
    expect(written?.roles?.reviewer?.fallback?.provider).toBe("claude");
    expect(logger.warn.mock.calls.flat().join(" ")).toMatch(/verdict.*mark|mark.*verdict/i);
  });

  it("refuses to write when a role has no backup", async () => {
    const { error } = await runInit({ agents: ["claude", "codex"], answers: { custom: true, coder: "claude", reviewer: "codex", fallbacks: { coder: "codex", reviewer: "__none__", planner: "codex", tester: "claude", solomon: "claude" } } });
    expect(String(error ?? logger.error.mock.calls.flat().join(" "))).toMatch(/reviewer/i);
    expect(writeConfig).not.toHaveBeenCalled();
  });

  it("clears single-agent mode and replaces a backup equal to its role on re-run", async () => {
    const { written } = await runInit({ agents: ["claude", "codex"], panel: { single_agent: true }, roles: { reviewer: { provider: "codex", fallback: { provider: "codex" } } }, answers: { coder: "claude", reviewer: "codex" } });
    expect(written?.panel?.single_agent).toBeUndefined();
    expect(written?.roles?.reviewer?.fallback?.provider).toBe("claude");
  });
});
