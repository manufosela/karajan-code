// HU-5688: kj init offers a backup for the tester, the reviewer and Solomon as it already
// does for the coder, never proposing the coder's agent for the tester or the reviewer,
// nor the host or reviewer for Solomon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  const confirm = vi.fn(async (q) => /advanced agent routing|fallback|backup/i.test(q));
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

  async function runInit({ agents, hostEnv = {}, roles = {}, answers }) {
    Object.assign(process.env, hostEnv);
    detectAvailableAgents.mockResolvedValue(agentList(...agents));
    loadConfig.mockImplementation(async () => ({ config: blankConfig(roles), exists: false }));
    const { wizard, selectCalls } = buildWizard(answers);
    createWizard.mockReturnValue(wizard);
    await initCommand({ logger, flags: SKIP_FLAGS });
    return { selectCalls, written: writeConfig.mock.calls.at(-1)?.[1] };
  }

  it("offers backups for coder, reviewer, tester and Solomon, persists them, and excludes disallowed agents", async () => {
    const { selectCalls, written } = await runInit({
      agents: ["claude", "codex", "gemini", "opencode", "agy"],
      hostEnv: { CLAUDECODE: "1" },
      answers: {
        coder: "claude", reviewer: "codex", tester: "agy", solomon: "agy", maxHours: 6,
        fallbacks: { coder: "codex", reviewer: "opencode", tester: "gemini", solomon: "opencode" },
      },
    });
    const coderOpts = proposedProviders(selectCalls, "coder");
    const reviewerOpts = proposedProviders(selectCalls, "reviewer");
    const testerOpts = proposedProviders(selectCalls, "tester");
    const solomonOpts = proposedProviders(selectCalls, "solomon");

    expect(coderOpts).not.toContain("claude");
    expect(coderOpts).toContain("codex");
    expect(reviewerOpts).not.toContain("codex");
    expect(reviewerOpts).not.toContain("claude");
    expect(reviewerOpts).toContain("opencode");
    expect(testerOpts).not.toContain("agy");
    expect(testerOpts).not.toContain("claude");
    expect(testerOpts).toContain("gemini");
    expect(solomonOpts).not.toContain("agy");
    expect(solomonOpts).not.toContain("claude");
    expect(solomonOpts).not.toContain("codex");
    expect(solomonOpts).toContain("opencode");
    expect(written.roles.coder.fallback).toEqual({ provider: "codex", max_wait_hours: 6 });
    expect(written.roles.reviewer.fallback).toEqual({ provider: "opencode", max_wait_hours: 6 });
    expect(written.roles.tester.fallback).toEqual({ provider: "gemini", max_wait_hours: 6 });
    expect(written.roles.solomon.fallback).toEqual({ provider: "opencode", max_wait_hours: 6 });
  });

  it("excludes the detected host (distinct from coder) and reviewer when offering Solomon's backup", async () => {
    const { selectCalls, written } = await runInit({
      agents: ["claude", "codex", "gemini", "opencode", "agy"],
      hostEnv: { GEMINI_CLI: "1" },
      answers: {
        coder: "claude", reviewer: "codex", tester: "agy", solomon: "agy",
        fallbacks: { coder: "codex", reviewer: "opencode", tester: "opencode", solomon: "opencode" },
      },
    });
    const solomonOpts = proposedProviders(selectCalls, "solomon");
    const testerOpts = proposedProviders(selectCalls, "tester");
    const reviewerOpts = proposedProviders(selectCalls, "reviewer");

    expect(solomonOpts).not.toContain("gemini");
    expect(solomonOpts).not.toContain("codex");
    expect(solomonOpts).not.toContain("agy");
    expect(solomonOpts).toContain("opencode");
    expect(testerOpts).not.toContain("claude");
    expect(reviewerOpts).not.toContain("claude");
    expect(written.roles.solomon.fallback).toEqual({ provider: "opencode", max_wait_hours: 12 });
  });

  it("still offers a backup for tester (never proposing coder or Solomon) when tester inherits Solomon's agent", async () => {
    const { selectCalls, written } = await runInit({
      agents: ["claude", "codex", "opencode", "agy"],
      hostEnv: { CLAUDECODE: "1" },
      answers: {
        coder: "claude", reviewer: "codex", tester: "__default__", solomon: "agy",
        fallbacks: { coder: "codex", reviewer: "opencode", tester: "opencode", solomon: "opencode" },
      },
    });
    const testerOpts = proposedProviders(selectCalls, "tester");

    expect(testerOpts).not.toContain("claude");
    expect(testerOpts).not.toContain("agy");
    expect(testerOpts).toContain("opencode");
    expect(written.roles.tester.fallback).toEqual({ provider: "opencode", max_wait_hours: 12 });
  });

  it("never proposes disallowed agents even when only two agents are installed", async () => {
    const { selectCalls } = await runInit({
      agents: ["claude", "codex"],
      hostEnv: { CLAUDECODE: "1" },
      answers: { coder: "claude", reviewer: "codex", tester: "__default__", solomon: "__default__", fallbacks: { coder: "codex" } },
    });
    const coderOpts = proposedProviders(selectCalls, "coder");
    const reviewerOpts = proposedProviders(selectCalls, "reviewer");
    const testerOpts = proposedProviders(selectCalls, "tester");
    const solomonOpts = proposedProviders(selectCalls, "solomon");

    expect(coderOpts).toEqual(["codex"]);
    expect(reviewerOpts).not.toContain("claude");
    expect(reviewerOpts).not.toContain("codex");
    expect(testerOpts).not.toContain("claude");
    expect(solomonOpts).not.toContain("claude");
    expect(solomonOpts).not.toContain("codex");
  });

  it("clears existing fallbacks for reviewer, tester and Solomon when the user declines each backup", async () => {
    const { written } = await runInit({
      agents: ["claude", "codex", "gemini", "opencode", "agy"],
      hostEnv: { CLAUDECODE: "1" },
      roles: {
        coder: { provider: null, fallback: { provider: "codex", max_wait_hours: 12 } },
        reviewer: { provider: null, fallback: { provider: "opencode", max_wait_hours: 12 } },
        tester: { provider: null, fallback: { provider: "gemini", max_wait_hours: 12 } },
        solomon: { provider: null, fallback: { provider: "opencode", max_wait_hours: 12 } },
      },
      answers: {
        coder: "claude", reviewer: "codex", tester: "agy", solomon: "agy",
        fallbacks: { coder: "__none__", reviewer: "__none__", tester: "__none__", solomon: "__none__" },
      },
    });

    expect(written.roles.coder.fallback).toBeUndefined();
    expect(written.roles.reviewer.fallback).toBeUndefined();
    expect(written.roles.tester.fallback).toBeUndefined();
    expect(written.roles.solomon.fallback).toBeUndefined();
  });
});
