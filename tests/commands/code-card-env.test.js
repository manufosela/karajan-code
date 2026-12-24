import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/config.js", () => ({ resolveRole: vi.fn((config, role) => ({ provider: config.roles[role].provider })) }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn().mockReturnValue("MARKER_PROMPT"), buildCoderPromptLayout: async () => ({ stable: "MARKER_PROMPT", volatile: "" }) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async ({ ref }) => ref ? { huId: ref, external: true, section: `## Card ${ref}` } : null) }));
vi.mock("../../src/hu/board-sync.js", () => ({ syncStep: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("node:fs/promises", () => ({ default: { readFile: vi.fn().mockResolvedValue("MARKER_RULES") } }));

let repo, agent;
const config = () => ({ projectDir: repo, roles: { coder: { provider: "codex" } }, coder_rules: ".karajan/coder-rules.md", development: { methodology: "tdd" } });
beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "kj-hu6091-code-"));
  agent = { runTask: vi.fn().mockResolvedValue({ ok: true, output: "MARKER_DONE", exitCode: 0 }) };
  const { createAgent } = await import("../../src/agents/index.js");
  createAgent.mockReturnValue(agent);
});
afterEach(() => { vi.clearAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it("passes the requested card and coder role in the coder environment", async () => {
  const { codeCommand } = await import("../../src/commands/code.js");
  await codeCommand({ task: "MARKER_TASK", config: config(), logger: createNoopLoggerWithContext(), flags: { card: "HU-7" } });
  expect(agent.runTask).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ KJ_CARD: "HU-7", KJ_POLICY_ROLE: "coder" }) }));
});
it("does not set a card in the coder environment without --card", async () => {
  const { codeCommand } = await import("../../src/commands/code.js");
  await codeCommand({ task: "MARKER_TASK", config: config(), logger: createNoopLoggerWithContext() });
  expect(agent.runTask).toHaveBeenCalledTimes(1);
  expect(agent.runTask.mock.calls[0][0].env ?? {}).not.toHaveProperty("KJ_CARD");
});
