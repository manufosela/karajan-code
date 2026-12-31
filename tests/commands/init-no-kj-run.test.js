// HU-5667 (#5664): kj init output and prompts never mention the retired kj run command.
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../src/hu/board-config.js", () => ({ readBoardConfig: vi.fn(async () => ({ backend: "local" })), setBoardBackend: vi.fn(async () => ({ file: ".karajan/board.yml" })) }));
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
  excludeUncommittedBlock: vi.fn(async () => ({ changed: false, added: [] })),
  PERSONAL_EXCLUDES: [],
}));

const SKIP_FLAGS = { harden: false, sonar: false, ollama: false, rtk: false, squeezr: false, qmd: false, rulesync: false };

const blankConfig = () => ({
  coder: "claude",
  reviewer: "codex",
  roles: { coder: { provider: null }, reviewer: { provider: null } },
  pipeline: { triage: {} },
  sonarqube: { enabled: false },
  development: { methodology: "tdd", require_test_changes: true },
});

function buildRecordingWizard() {
  const confirmPrompts = [];
  const selectPrompts = [];
  const askPrompts = [];
  const inputPrompts = [];

  const confirm = vi.fn(async (question) => {
    confirmPrompts.push(String(question));
    if (/HU Board/i.test(question)) return true;
    if (/auto-commit/i.test(question)) return true;
    return false;
  });

  const select = vi.fn(async (question, options = []) => {
    selectPrompts.push(String(question), ...options.map((o) => String(o?.label ?? "")));
    if (/default.*coder/i.test(question)) return "claude";
    if (/default.*reviewer/i.test(question)) return "codex";
    if (/board holds/i.test(question)) return "local";
    if (/methodology/i.test(question)) return "tdd";
    if (/language/i.test(question)) return "en";
    if (/bind host/i.test(question)) return "127.0.0.1";
    return options[0]?.value ?? "";
  });

  const ask = vi.fn(async (question) => {
    askPrompts.push(String(question));
    return "";
  });

  const input = vi.fn(async (question, def = "") => {
    inputPrompts.push(String(question));
    return def;
  });

  return {
    wizard: { confirm, select, ask, input, close: vi.fn() },
    confirmPrompts,
    selectPrompts,
    askPrompts,
    inputPrompts,
  };
}

function makeRecordingLogger() {
  const lines = [];
  const record = (...args) => lines.push(args.map(String).join(" "));
  return {
    lines,
    logger: { debug: vi.fn(), info: vi.fn(record), warn: vi.fn(record), error: vi.fn(record) },
  };
}

describe("kj init output and prompts never mention kj run (HU-5667)", () => {
  let initCommand, loadConfig, detectAvailableAgents, createWizard, isTTY;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ loadConfig } = await import("../../src/config.js"));
    ({ detectAvailableAgents } = await import("../../src/utils/agent-detect.js"));
    ({ createWizard, isTTY } = await import("../../src/utils/wizard.js"));
    ({ initCommand } = await import("../../src/commands/init.js"));
    isTTY.mockReturnValue(true);
    loadConfig.mockResolvedValue({ config: blankConfig(), exists: false });
    detectAvailableAgents.mockResolvedValue([
      { name: "claude", available: true, version: "2.0.0", install: "" },
      { name: "codex", available: true, version: "1.0.0", install: "" },
    ]);
  });

  async function runInteractiveInit({ scaffoldCi = false } = {}) {
    const rec = buildRecordingWizard();
    const { logger, lines } = makeRecordingLogger();
    createWizard.mockReturnValue(rec.wizard);
    await initCommand({ logger, flags: { ...SKIP_FLAGS, scaffoldCi } });
    const allText = [
      ...rec.confirmPrompts,
      ...rec.selectPrompts,
      ...rec.askPrompts,
      ...rec.inputPrompts,
      ...lines,
    ].join("\n");
    return { ...rec, logLines: lines, allText };
  }

  it("never mentions kj run in any interactive prompt, option label or output line", async () => {
    const { confirmPrompts, logLines, allText } = await runInteractiveInit({ scaffoldCi: true });
    expect(confirmPrompts.length).toBeGreaterThan(0);
    expect(logLines.length).toBeGreaterThan(0);
    expect(allText).not.toMatch(/\bkj\s+run\b/i);
  });

  it("HU Board status line says it starts with kj board start when enabled", async () => {
    const { logLines } = await runInteractiveInit();
    const huBoardLine = logLines.find((line) => /HU Board:/i.test(line));
    expect(huBoardLine).toBeDefined();
    expect(huBoardLine).toMatch(/kj board start/i);
    expect(huBoardLine).not.toMatch(/\bkj\s+run\b/i);
  });

  it("auto-commit prompt names v5 commands (kj code / kj review) instead of kj run", async () => {
    const { confirmPrompts } = await runInteractiveInit();
    const autoCommitPrompt = confirmPrompts.find((q) => /auto-commit/i.test(q));
    expect(autoCommitPrompt).toBeDefined();
    expect(autoCommitPrompt).toMatch(/\bkj\s+(?:code|review)\b/);
    expect(autoCommitPrompt).not.toMatch(/\bkj\s+run\b/i);
  });

  it("telemetry preview intro and JSON payload name v5 commands (kj code / kj review) instead of kj run", async () => {
    const { logLines } = await runInteractiveInit();
    const previewIntro = logLines.find((line) => /example.*payload|telemetry preview/i.test(line));
    const payloadLine = logLines.find((line) => line.includes('"event":"cli_command"'));
    expect(previewIntro).toBeDefined();
    expect(previewIntro).toMatch(/\bkj\s+(?:code|review)\b/);
    expect(previewIntro).not.toMatch(/\bkj\s+run\b/i);
    expect(payloadLine).toBeDefined();
    const payload = JSON.parse(payloadLine.trim());
    expect(["code", "review"]).toContain(payload.command);
  });

  it("CI gateway scaffold next steps never mention kj run", async () => {
    isTTY.mockReturnValue(false);
    const { logger, lines } = makeRecordingLogger();
    await initCommand({ logger, flags: { ...SKIP_FLAGS, noInteractive: true, scaffoldCi: true } });
    expect(lines.some((line) => /CI Gateway scaffolded/i.test(line))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/\bkj\s+run\b/i);
  });
});
