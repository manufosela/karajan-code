import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
// HU-3533 (KJC-TSK-1445): kj code writes a card with the model of its tier, and with --brief the
// agent that called it gets only the end of the coder's answer, so its own context stays small.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/review/retry-findings.js", () => ({
  rejectedReview: vi.fn(async () => ({ reviewer: "codex", count: 1, section: "## The review rejected the previous attempt\n- [high] a.js:1: a is never validated" })),
}));

const { createAgent } = await import("../../src/agents/index.js");
const { buildCoderPrompt } = await import("../../src/prompts/coder.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { takeCard } = await import("../../src/hu/take-card.js");
const { codeCommand } = await import("../../src/commands/code.js");

let repo;
let printed;
const logger = createNoopLoggerWithContext();
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, development: { methodology: "tdd" } });
const card = (tier) => ({ huId: "HU-9", title: "t", section: "s", acceptanceTests: null, external: false, tier, coderModel: null });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-code-tier-"));
  printed = [];
  vi.spyOn(console, "log").mockImplementation((m) => printed.push(String(m)));
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join("\n");
  createAgent.mockReturnValue({ runTask: vi.fn(async () => ({ ok: true, output, exitCode: 0 })) });
});
afterEach(() => { vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

describe("kj code --card with a tier", () => {
  it("creates the coder with the model of the card's tier", async () => {
    resolveCardContext.mockResolvedValue(card("trivial"));
    const r = await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9" } });
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.haiku, effort: "low" });
    expect(r.route).toMatchObject({ model: CLAUDE_NEWEST.haiku });
  });

  // KJC-TSK-1880 (ADR 0073): the card is in progress before the coder works it.
  it("takes the card before the coder runs, and a card it cannot take stops the coder", async () => {
    resolveCardContext.mockResolvedValue(card("trivial"));
    await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9" } });
    expect(takeCard.mock.calls.at(-1)[0]).toMatchObject({ card: { huId: "HU-9" }, config: { projectDir: repo } });
    expect(takeCard.mock.invocationCallOrder.at(-1)).toBeLessThan(createAgent.mock.invocationCallOrder.at(-1));
    takeCard.mockRejectedValueOnce(new Error("HU-9 is done"));
    createAgent.mockClear();
    await expect(codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9" } })).rejects.toThrow(/HU-9 is done/);
    expect(createAgent).not.toHaveBeenCalled();
  });

  // KJC-BUG-0512 (HU-3551): a config with no projectDir crashed reading the card's board.
  it("reads the card from the directory it runs in when the config carries no projectDir", async () => {
    resolveCardContext.mockResolvedValue(card("trivial"));
    const { projectDir: _none, ...withoutDir } = config();
    // The cwd is stubbed to a temp folder so the activity trace stays out of the checkout (KJC-BUG-0539).
    vi.spyOn(process, "cwd").mockReturnValue(repo);
    await codeCommand({ task: "t", config: withoutDir, logger, flags: { card: "HU-9" } });
    expect(resolveCardContext.mock.calls.at(-1)[0]).toMatchObject({ projectDir: repo, ref: "HU-9" });
  });

  // KJC-TSK-1450: the card already says what to do; the agent does not write the task again.
  it("takes the card's title as the task when none is written, and still refuses with neither", async () => {
    resolveCardContext.mockResolvedValue({ ...card("trivial"), title: "Add slugify" });
    await codeCommand({ task: null, config: config(), logger, flags: { card: "HU-9" } });
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("Add slugify");
    resolveCardContext.mockResolvedValue(null);
    await expect(codeCommand({ task: null, config: config(), logger, flags: {} })).rejects.toThrow(/No task provided/);
  });

  it("a written task wins over the card's title", async () => {
    resolveCardContext.mockResolvedValue({ ...card("trivial"), title: "Add slugify" });
    await codeCommand({ task: "Write the slug tests first", config: config(), logger, flags: { card: "HU-9" } });
    const sent = buildCoderPrompt.mock.calls.at(-1)[0].task;
    expect(sent).toContain("Write the slug tests first");
    expect(sent).not.toContain("null");
  });

  it("keeps the declared coder model for a card with no tier", async () => {
    resolveCardContext.mockResolvedValue(card(null));
    const r = await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9" } });
    expect(createAgent.mock.calls.at(-1)[1].roles.coder.model).toBeUndefined();
    expect(r.route).toBeNull();
  });

  it("with --retry hands the coder the review's findings and climbs to the most capable model", async () => {
    resolveCardContext.mockResolvedValue(card("trivial"));
    const r = await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9", retry: true } });
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.opus, effort: "max" });
    expect(buildCoderPrompt.mock.calls.at(-1)[0].task).toContain("a is never validated");
    expect(r.route).toMatchObject({ model: CLAUDE_NEWEST.opus });
  });

  it.each(["claude", "aider"])("reports the actual deep-card default for %s", async (provider) => {
    resolveCardContext.mockResolvedValue(card("deep"));
    logger.info.mockClear();
    const cfg = { ...config(), coder: provider, roles: { coder: { provider } } };
    await codeCommand({ task: "t", config: cfg, logger, flags: { card: "HU-9" } });
    const line = logger.info.mock.calls.map(([message]) => String(message)).find((message) => message.includes("starting... model:"));
    expect(line).toBeDefined();
    expect(line).not.toContain("the usual model and effort");
    if (provider === "claude") {
      expect(line).toContain(CLAUDE_NEWEST.opus);
      expect(line).toMatch(/effort\s*[:=]?\s*(?:default|low|medium|high|max)/i);
    } else {
      expect(line).toMatch(/(?:agent|aider|cli).*(?:own |its )?default|default.*(?:agent|aider|cli)/i);
    }
  });

  it("with --brief prints only the end of the coder's answer and says how much was left out", async () => {
    resolveCardContext.mockResolvedValue(card("standard"));
    await codeCommand({ task: "t", config: config(), logger, flags: { card: "HU-9", brief: true } });
    const out = printed.join("\n");
    expect(out).toContain("line 50");
    expect(out).not.toMatch(/^line 1$/m);
    expect(out).toMatch(/20 earlier line\(s\) left out/);
  });
});
