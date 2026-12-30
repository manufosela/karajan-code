import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

it("kj test does not run its backup for quota in the echoed tester prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kj-hu6307-tester-"));
  const previousExit = process.exitCode;
  try {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
    git("init", "-q");
    writeFileSync(join(dir, "package.json"), '{"devDependencies":{"vitest":"^4"}}');
    git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
    const backup = { runTask: vi.fn(async () => ({ ok: false, error: "MARKER_BACKUP_CALLED" })) };
    const primary = { runTask: vi.fn(async ({ prompt }) => ({ ok: false, error: `OpenAI Codex v0.114.0\n--------\nuser\n${prompt}\nstream disconnected: invalid schema` })) };
    const card = { huId: "HU-6307", title: "usage limit quota", section: "Discuss usage limit and quota", acceptanceTests: [{ type: "gherkin", content: "Then quota is ignored" }] };
    const config = { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, tester: { provider: "codex", fallback: { provider: "agy" } } } };
    const deps = { resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), createAgent: vi.fn((provider) => provider === "codex" ? primary : backup), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn(), takeCard: vi.fn() };
    const result = await testAuthorCommand({ config, logger: createNoopLoggerWithContext(), flags: { card: card.huId }, deps });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("stream disconnected: invalid schema");
    expect(backup.runTask).not.toHaveBeenCalled();
  } finally {
    process.exitCode = previousExit;
    rmSync(dir, { recursive: true, force: true });
  }
});
