import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn(async () => ({ ok: false, error: "MARKER_HARDEN_FAILED" })) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectAvailableAgents: vi.fn(async () => []) }));
vi.mock("../../src/utils/wizard.js", () => ({ isTTY: vi.fn(() => false), createWizard: vi.fn() }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn(async () => {}) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn(async () => {}) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn(async () => {}) }));
import { initCommand } from "../../src/commands/init.js";

let dir, previous;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-init-failure-")); previous = process.cwd(); process.chdir(dir);
  vi.stubEnv("HOME", dir); vi.stubEnv("KARAJAN_HOME", path.join(dir, "home")); vi.stubEnv("ATRIL_USER_ROOT", path.join(dir, "atril"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: dir });
  git("init", "-q", "-b", "main"); git("config", "core.hooksPath", ".git/hooks"); fs.mkdirSync(".karajan"); fs.writeFileSync(".karajan/review-gate", "enabled\n");
  git("add", ".karajan/review-gate"); git("commit", "-qm", "chore: initial"); git("checkout", "-qb", "work");
  fs.writeFileSync(".git/hooks/pre-commit", "#!/bin/sh\nkj review --check || exit\n", { mode: 0o755 });
});
afterEach(() => { process.chdir(previous); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

it.each([false, true])("reports a failed harden truthfully in JSON mode %s", async (json) => {
  const lines = []; const log = (line) => lines.push(String(line));
  const stdout = vi.spyOn(console, "log").mockImplementation(log);
  await initCommand({ logger: { info: log, warn: log, error: log, debug: log }, flags: { json, noInteractive: true, ollama: false, rtk: false, squeezr: false, qmd: false, sonar: false, rulesync: false } });
  expect(process.exitCode).toBe(1);
  if (json) {
    expect(stdout).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stdout.mock.calls[0][0]).reviewGate).toMatchObject({ on: false, reason: expect.stringContaining("MARKER_HARDEN_FAILED"), command: "kj harden" });
  } else {
    const output = lines.join("\n");
    expect(output).toMatch(/EXCEPT the quality harness/i);
    expect(output).toContain("MARKER_HARDEN_FAILED");
    expect(output).not.toMatch(/review gate on|Karajan is set up in this project/i);
  }
});
