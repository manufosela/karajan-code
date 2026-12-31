import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "MARKER_PROMPT") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());

const { createAgent } = await import("../../src/agents/index.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const { callLimits } = await import("../../src/agents/call-limits.js");

let repo, exitCode;
const card = { huId: "HU-6397", title: "MARKER_CARD", section: "MARKER_SECTION", acceptanceTests: [{ type: "gherkin", content: "MARKER_CRITERION" }] };
const session = { max_iteration_minutes: 15, max_total_minutes: 90, max_agent_silence_minutes: 10 };
const config = (limits) => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, tester: { provider: "codex" } }, session: limits });
const tester = async (limits) => {
  const runTask = vi.fn(async () => ({ ok: false, error: "MARKER_STOP" }));
  const deps = { resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), createAgent: vi.fn(() => ({ runTask })), resolveRagContext: vi.fn(async () => null), takeCard: vi.fn() };
  await testAuthorCommand({ config: config(limits), logger: createNoopLoggerWithContext(), flags: { card: card.huId, brief: true }, deps });
  return runTask.mock.calls[0]?.[0];
};
const coder = async (limits) => {
  const runTask = vi.fn(async () => ({ ok: true, output: "MARKER_RESULT", exitCode: 0 }));
  vi.mocked(createAgent).mockReturnValue({ runTask });
  await codeCommand({ task: "MARKER_TASK", config: config(limits), logger: createNoopLoggerWithContext(), flags: { brief: true } });
  return runTask.mock.calls[0]?.[0];
};
beforeEach(() => {
  exitCode = process.exitCode;
  repo = mkdtempSync(join(tmpdir(), "kj-hu6397-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "package.json"), "{}");
  git("add", "package.json"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});
afterEach(() => { process.exitCode = exitCode; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

describe("HU-6397 author call limits", () => {
  it("gives the CLI coder the total and silence limits", async () => {
    expect(await coder(session)).toMatchObject({ timeoutMs: 90 * 60_000, silenceTimeoutMs: 10 * 60_000 });
  });
  it("gives the CLI coder's backup the same limits after a timeout", async () => {
    const primary = vi.fn(async () => ({ ok: false, timedOut: true, leftRunning: false, error: "Timed out after 10 minutes without output" }));
    const backup = vi.fn(async () => ({ ok: true, output: "MARKER_RESULT", exitCode: 0 }));
    vi.mocked(createAgent).mockImplementation((provider) => ({ runTask: provider === "claude" ? primary : backup }));
    const cfg = config(session);
    cfg.roles.coder.fallback = { provider: "codex" };
    await codeCommand({ task: "MARKER_TASK", config: cfg, logger: createNoopLoggerWithContext(), flags: { brief: true } });
    expect(primary).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 90 * 60_000, silenceTimeoutMs: 10 * 60_000 }));
    expect(backup).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 90 * 60_000, silenceTimeoutMs: 10 * 60_000 }));
  });
  it("gives the tester the total and silence limits", async () => {
    expect(await tester(session)).toMatchObject({ timeoutMs: 90 * 60_000, silenceTimeoutMs: 10 * 60_000 });
  });
  it.each([undefined, 0, -1, NaN, Infinity, null, "90"])("defaults invalid total %s for the coder", async (invalid) => {
    expect(await coder({ ...session, max_total_minutes: invalid, max_agent_silence_minutes: 0 })).toMatchObject({ timeoutMs: 120 * 60_000, silenceTimeoutMs: 20 * 60_000 });
  });
  it.each([undefined, 0, -1, NaN, Infinity, null, "90"])("defaults invalid total %s for the tester", async (invalid) => {
    expect(await tester({ ...session, max_total_minutes: invalid, max_agent_silence_minutes: 0 })).toMatchObject({ timeoutMs: 120 * 60_000, silenceTimeoutMs: 20 * 60_000 });
  });
  it("keeps iteration limits for ordinary one-shot calls", () => {
    expect(callLimits({ session })).toEqual({ timeoutMs: 15 * 60_000, silenceTimeoutMs: 10 * 60_000 });
  });
});
