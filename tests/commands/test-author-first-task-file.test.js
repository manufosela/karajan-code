import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

let repo, notes, logger, deps, agent;
const card = { huId: "HU-7", title: "MARKER_CARD_TITLE", section: "## Card HU-7\nMARKER_CARD_STATEMENT", acceptanceTests: [{ type: "gherkin", content: "Then MARKER_CARD_CRITERION" }] };
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } });
const run = (taskFile) => testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", taskFile, brief: true }, deps });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-first-test-"));
  notes = mkdtempSync(join(tmpdir(), "kj-test-notes-"));
  logger = createNoopLoggerWithContext();
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "package.json"), "{}");
  git("add", "package.json");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  agent = { runTask: vi.fn(async () => ({ ok: false, error: "MARKER_STOP_AFTER_PROMPT", provider: "agy" })) };
  deps = { resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), createAgent: vi.fn(() => agent), resolveRagContext: vi.fn(async () => null), takeCard: vi.fn() };
});

afterEach(() => {
  process.exitCode = undefined;
  rmSync(repo, { recursive: true, force: true });
  rmSync(notes, { recursive: true, force: true });
});

describe("kj test --card --task-file on a first run (HU-6006)", () => {
  it("puts the orchestrating agent's note after the card and its criteria in the tester's prompt", async () => {
    const file = join(notes, "note.md");
    writeFileSync(file, "MARKER_NOTE_FIRST\nMARKER_NOTE_SECOND\n");
    await run(file);
    const prompt = agent.runTask.mock.calls[0]?.[0].prompt ?? "";
    expect(prompt).toContain("MARKER_CARD_STATEMENT");
    expect(prompt).toContain("MARKER_CARD_CRITERION");
    expect(prompt).toContain("MARKER_NOTE_FIRST\nMARKER_NOTE_SECOND");
    expect(prompt.indexOf("MARKER_CARD_STATEMENT")).toBeLessThan(prompt.indexOf("MARKER_CARD_CRITERION"));
    expect(prompt.indexOf("MARKER_CARD_CRITERION")).toBeLessThan(prompt.indexOf("MARKER_NOTE_FIRST"));
    expect(prompt).toMatch(/(?:orchestrat\w*|agent.{0,30}note|note.{0,30}agent)/i);
  });

  it("names a missing file and refuses before the tester starts", async () => {
    const file = join(notes, "MARKER_missing_note.md");
    const result = await run(file).catch((error) => ({ ok: false, error: error.message }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain(file);
    expect(agent.runTask).not.toHaveBeenCalled();
    expect(deps.createAgent).not.toHaveBeenCalled();
  });
});
