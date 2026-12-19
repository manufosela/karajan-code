import { describe, expect, it, vi, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

// AuditRole.collectDeterministic() + executeWithDeterministic() drive
// auditCommand post KJC-TSK-0364 (two-phase). The legacy execute()
// convenience is kept for back-compat with MCP/pipeline callers.
// Mocking all three keeps the CLI test focused on argument flow and
// output formatting; AuditRole's own contract has its own test suite.
const executeMock = vi.fn();
const collectMock = vi.fn();
const executeWithDetMock = vi.fn();

vi.mock("../../src/roles/audit-role.js", () => ({
  AuditRole: class {
    constructor(opts) { this.opts = opts; }
    async execute(input) { return executeMock(input); }
    async collectDeterministic(input) { return collectMock(input); }
    async executeWithDeterministic(input, ctx) { return executeWithDetMock(input, ctx); }
  },
}));

vi.mock("../../src/agents/availability.js", () => ({
  assertAgentsAvailable: vi.fn(),
  filterAvailableAgents: vi.fn(async (names) => names),
}));

vi.mock("../../src/config.js", () => ({
  resolveRole: vi.fn((config, role) => ({
    provider: config.roles?.[role]?.provider || role,
  })),
}));

vi.mock("../../src/utils/cli-progress.js", () => ({
  createCliProgressReporter: vi.fn(() => ({
    onOutput: vi.fn(),
    finish: vi.fn(),
  })),
}));

vi.mock("../../src/utils/cli-run-log.js", () => ({
  withCliRunLog: vi.fn(async (_name, _opts, fn) => {
    const runLog = { logText: vi.fn(), logEvent: vi.fn(), close: vi.fn() };
    return fn({ runLog, forwardProgress: vi.fn() });
  }),
}));

// Harness stage runs Docker; stub it out so CLI tests stay hermetic.
vi.mock("../../src/audit/harness-section.js", () => ({
  runHarnessSection: vi.fn(async () => ({ ok: true, skipped: true, reason: "disabled" })),
  formatHarnessSection: vi.fn(() => ""),
  harnessSummaryForJson: vi.fn(() => null),
}));

// KJC-BUG-0361: without a projectDir, auditCommand records the run in
// process.cwd() — the real repo's .karajan/audit-history.db. Every run here
// goes to a throwaway directory instead.
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-audit-cmd-"));
afterAll(() => fs.rmSync(projectDir, { recursive: true, force: true }));

function makeConfig(overrides = {}) {
  return {
    projectDir,
    roles: { audit: { provider: "claude" } },
    ...overrides,
  };
}

const noopLogger = createNoopLoggerWithContext();

const successResult = {
  ok: true,
  result: {
    summary: { overallHealth: "fair", totalFindings: 3, critical: 0, high: 1, medium: 1, low: 1 },
    dimensions: {
      security: { score: "B", findings: [] },
      codeQuality: { score: "C", findings: [] },
      performance: { score: "A", findings: [] },
      architecture: { score: "B", findings: [] },
      testing: { score: "C", findings: [] },
    },
    topRecommendations: [],
    textSummary: "Fair health",
    provider: "claude",
  },
  summary: "Overall health: fair. 3 findings (1 high, 1 medium, 1 low)",
};

describe("commands/audit (post KJC-TSK-0357 — uses AuditRole)", () => {
  let filterAvailableAgents;

  beforeEach(async () => {
    vi.resetAllMocks();
    executeMock.mockResolvedValue(successResult);
    collectMock.mockResolvedValue({ projectDir: "/tmp", basalCost: null, growthDelta: null, stack: null, sonarFindings: null, webperf: null });
    executeWithDetMock.mockResolvedValue(successResult);

    const avail = await import("../../src/agents/availability.js");
    filterAvailableAgents = avail.filterAvailableAgents;
  });

  it("checks audit provider availability before invoking the role", async () => {
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit codebase", config: makeConfig(), logger: noopLogger });

    expect(filterAvailableAgents).toHaveBeenCalledWith(["claude", "codex", "gemini"]);
  });

  it("invokes AuditRole.executeWithDeterministic with the task verbatim", async () => {
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit codebase", config: makeConfig(), logger: noopLogger });

    expect(executeWithDetMock).toHaveBeenCalledWith(
      expect.objectContaining({ task: "audit codebase" }),
      expect.any(Object)
    );
  });

  it("forwards --dimensions to AuditRole (parseDimensions runs inside the role)", async () => {
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit codebase", config: makeConfig(), logger: noopLogger, dimensions: "security,testing" });

    expect(executeWithDetMock).toHaveBeenCalledWith(
      expect.objectContaining({ dimensions: "security,testing" }),
      expect.any(Object)
    );
  });

  // HU-5869 (ADR 0088): --security always runs the AI pass, restricted to the security dimension, never asking.
  it("--security runs the AI pass on the security dimension only, without prompting", async () => {
    const promptFn = vi.fn(async () => false);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger, dimensions: "all", security: true, promptFn });

    expect(promptFn).not.toHaveBeenCalled();
    expect(collectMock).toHaveBeenCalledWith(expect.objectContaining({ securityOnly: true, noAiSlop: true, dimensions: "security" }));
    expect(executeWithDetMock).toHaveBeenCalledWith(expect.objectContaining({ dimensions: "security", securityOnly: true }), expect.any(Object));
  });

  it("--security still runs the AI pass when --deterministic-only is also given", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger, security: true, deterministicOnly: true });

    expect(executeWithDetMock).toHaveBeenCalledTimes(1);
  });

  // HU-5869: the collector findings must reach the --security report, not only the kept structured JSON.
  const runSecurityReport = async (flags) => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-audit-sec-"));
    const reportFile = path.join(dir, flags.json ? "out.json" : "out.md");
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig({ projectDir: dir }), logger: noopLogger, reportFile, ...flags });
    const stdout = spy.mock.calls.map((c) => c[0]).join("\n");
    const reportsDir = path.join(dir, ".karajan", "audit-reports");
    const keptMd = fs.readFileSync(path.join(reportsDir, fs.readdirSync(reportsDir).find((f) => f.endsWith(".md"))), "utf8");
    const written = fs.readFileSync(reportFile, "utf8");
    spy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
    return { stdout, keptMd, written };
  };

  it("--security prints and writes the deterministic summary followed by the AI report", async () => {
    const { stdout, keptMd, written } = await runSecurityReport({ security: true });
    for (const md of [stdout, keptMd, written]) expect(md).toMatch(/## Deterministic Findings[\s\S]*## Codebase Health Report/);
  });

  it("--security --json carries the collector findings under deterministic next to the AI result", async () => {
    const detCtx = { projectDir: "/tmp", injectionFindings: { available: true, findings: [{ file: "a.md", severity: "high" }] } };
    collectMock.mockResolvedValue(detCtx);
    const { stdout, written } = await runSecurityReport({ security: true, json: true });
    for (const raw of [stdout, written]) {
      const payload = JSON.parse(raw);
      expect(payload.deterministic).toEqual(detCtx);
      expect(payload.summary).toEqual(expect.objectContaining({ overallHealth: "fair" }));
    }
  });

  it("a plain audit keeps its output without the deterministic summary or field", async () => {
    const { stdout, written } = await runSecurityReport({ yes: true });
    expect(stdout).not.toContain("## Deterministic Findings");
    expect(written).not.toContain("## Deterministic Findings");
    const { stdout: jsonOut } = await runSecurityReport({ json: true });
    expect(JSON.parse(jsonOut)).not.toHaveProperty("deterministic");
  });

  it("--security fails loudly when no audit agent is installed", async () => {
    filterAvailableAgents.mockResolvedValue([]);
    const avail = await import("../../src/agents/availability.js");
    avail.assertAgentsAvailable.mockRejectedValue(new Error("Missing required AI agent CLI: claude"));
    const { auditCommand } = await import("../../src/commands/audit.js");
    await expect(auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger, security: true })).rejects.toThrow("Missing required AI agent CLI");
    expect(executeWithDetMock).not.toHaveBeenCalled();
  });

  it("falls back to a default task when none is provided", async () => {
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ config: makeConfig(), logger: noopLogger });

    expect(executeWithDetMock).toHaveBeenCalledWith(
      expect.objectContaining({ task: "Analyze the full codebase" }),
      expect.any(Object)
    );
  });

  it("throws when every audit provider returns ok=false", async () => {
    executeWithDetMock.mockResolvedValue({
      ok: false,
      result: { error: "agent error", provider: "claude" },
      summary: "Audit failed: agent error",
    });

    const { auditCommand } = await import("../../src/commands/audit.js");
    await expect(
      auditCommand({ task: "bad task", config: makeConfig(), logger: noopLogger })
    ).rejects.toThrow("agent error");
  });

  it("outputs JSON when --json flag is set", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger, json: true });

    expect(spy).toHaveBeenCalledWith(expect.stringContaining("overallHealth"));
    spy.mockRestore();
  });

  it("formats the report when JSON is off", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger });

    const allOutput = spy.mock.calls.map(c => c[0]).join("\n");
    expect(allOutput).toContain("## Codebase Health Report");
    expect(allOutput).toContain("**Overall Health:** fair");
    spy.mockRestore();
  });

  it("falls back to printing roleResult.summary when LLM output is unstructured", async () => {
    executeWithDetMock.mockResolvedValueOnce({
      ok: true,
      result: { raw: "free-form text from the LLM", provider: "claude" },
      summary: "Audit complete (unstructured output)",
    });

    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig(), logger: noopLogger });

    const allOutput = spy.mock.calls.map(c => c[0]).join("\n");
    expect(allOutput).toContain("free-form text from the LLM");
    spy.mockRestore();
  });

  // HU-5363: every run keeps its md + json pair in the project, and the history row points to the json.
  const runKept = async (flags) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-audit-keep-"));
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({ task: "audit", config: makeConfig({ projectDir: dir }), logger: noopLogger, ...flags(dir) });
    return { dir, reportsDir: path.join(dir, ".karajan", "audit-reports") };
  };
  it.each([
    ["full", {}],
    ["security", { security: true }],
    ["deterministic", { deterministicOnly: true }],
  ])("a %s run keeps its report in .karajan/audit-reports and the history points to the json", async (mode, flags) => {
    const { dir, reportsDir } = await runKept(() => flags);
    const files = fs.readdirSync(reportsDir);
    const json = files.find((f) => f.endsWith(".json"));
    expect(files).toContain(json.replace(/\.json$/, ".md"));
    const structured = JSON.parse(fs.readFileSync(path.join(reportsDir, json), "utf8"));
    expect(structured).toEqual(expect.objectContaining({ mode, at: expect.any(String), summary: expect.any(Object), findings: expect.any(Array) }));
    const { openAuditHistoryDb } = await import("../../src/audit/audit-history.js");
    const db = openAuditHistoryDb(dir);
    expect(db.prepare("SELECT raw_report_path FROM audits").get().raw_report_path).toBe(path.join(reportsDir, json));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("with --json the kept .md and a Markdown --report-file are the markdown report, the kept .json the structured one", async () => {
    const { dir, reportsDir } = await runKept((d) => ({ json: true, reportFile: path.join(d, "out.md") }));
    const read = (ext) => fs.readFileSync(path.join(reportsDir, fs.readdirSync(reportsDir).find((f) => f.endsWith(ext))), "utf8");
    for (const md of [read(".md"), fs.readFileSync(path.join(dir, "out.md"), "utf8")]) expect(md).toMatch(/## Codebase Health Report(?![\s\S]*"harnessScore")/);
    expect(JSON.parse(read(".json"))).toEqual(expect.objectContaining({ mode: "full", summary: expect.objectContaining({ overallHealth: "fair" }) }));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("commands/audit — CLI/MCP parity (KJC-TSK-0357)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    executeMock.mockResolvedValue(successResult);
    collectMock.mockResolvedValue({ projectDir: "/tmp", basalCost: null, growthDelta: null, stack: null, sonarFindings: null, webperf: null });
    executeWithDetMock.mockResolvedValue(successResult);
  });

  it("CLI auditCommand and MCP direct-handler both reach AuditRole with the same input shape", async () => {
    // CLI path: invoke auditCommand and capture what it passed to executeWithDeterministic().
    const { auditCommand } = await import("../../src/commands/audit.js");
    await auditCommand({
      task: "Analyze the full codebase",
      config: makeConfig(),
      logger: noopLogger,
      dimensions: "all",
    });
    const cliArgs = executeWithDetMock.mock.calls[executeWithDetMock.mock.calls.length - 1][0];

    // MCP path: instantiate AuditRole directly the same way direct-handlers
    // does (see src/mcp/handlers/direct-handlers.js — `new AuditRole(...)`)
    // and invoke execute() with the same input shape. The MCP path uses the
    // legacy execute() convenience which internally calls
    // collectDeterministic() then executeWithDeterministic().
    executeMock.mockClear();
    const { AuditRole } = await import("../../src/roles/audit-role.js");
    const mcpRole = new AuditRole({ config: makeConfig(), logger: noopLogger });
    await mcpRole.execute({
      task: "Analyze the full codebase",
      dimensions: "all",
    });
    const mcpArgs = executeMock.mock.calls[executeMock.mock.calls.length - 1][0];

    // Parity: both routes pass equivalent task + dimensions. CLI also
    // attaches an onOutput callback for terminal progress (MCP forwards
    // events differently) and a noSonar boolean from the --no-sonar flag
    // (MCP clients toggle the same control via the AuditRole input
    // directly when they want it). Strip both before comparing the
    // structural shape that drives the prompt.
    const { onOutput: _cliOnOutput, noSonar: _cliNoSonar, noOsv: _cliNoOsv, noSemgrep: _cliNoSemgrep, noAiSlop: _cliNoAiSlop, ...cliCore } = cliArgs;
    const { onOutput: _mcpOnOutput, noSonar: _mcpNoSonar, noOsv: _mcpNoOsv, noSemgrep: _mcpNoSemgrep, noAiSlop: _mcpNoAiSlop, ...mcpCore } = mcpArgs;
    expect(cliCore).toEqual(mcpCore);
  });
});
