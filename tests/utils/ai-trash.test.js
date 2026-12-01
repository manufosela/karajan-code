// detectAiTrash + installAiTrashHook tests (KJC-TSK-0391).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));

import { USER_HOOK_COMMAND } from "../../packages/ai-trash/src/install.js";
import { getAiTrashChecks } from "../../src/checks/ai-trash.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { runCommand } from "../../src/utils/process.js";
import { detectAiTrash, installAiTrashHook, setupAiTrash } from "../../src/utils/ai-trash.js";

function silentLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

describe("detectAiTrash", () => {
  beforeEach(() => runCommand.mockReset());

  it("returns available when kj-trash --help exits 0", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: "usage: kj-trash ...", stderr: "" });
    const res = await detectAiTrash();
    expect(res.available).toBe(true);
  });

  it("returns available when kj-trash --help exits 2 (help-as-error idiom)", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "" });
    const res = await detectAiTrash();
    expect(res.available).toBe(true);
  });

  it("returns unavailable when runCommand rejects (binary not on PATH)", async () => {
    runCommand.mockRejectedValueOnce(new Error("ENOENT"));
    const res = await detectAiTrash();
    expect(res.available).toBe(false);
    expect(res.version).toBeNull();
  });
});

describe("installAiTrashHook", () => {
  beforeEach(() => runCommand.mockReset());

  it("reports ok+mutated when stdout indicates fresh install", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: "kj-trash: installed -> /home/u/.claude/settings.json\n", stderr: "" });
    const res = await installAiTrashHook(silentLogger());
    expect(res.ok).toBe(true);
    expect(res.mutated).toBe(true);
  });

  it("reports ok+not-mutated when hook already present (idempotent)", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: "kj-trash: already installed -> /home/u/.claude/settings.json\n", stderr: "" });
    const res = await installAiTrashHook(silentLogger());
    expect(res.ok).toBe(true);
    expect(res.mutated).toBe(false);
  });

  it("reports failure when kj-trash exits non-zero", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "kj-trash: install requires --claude-code\n" });
    const res = await installAiTrashHook(silentLogger());
    expect(res.ok).toBe(false);
    expect(res.error).toContain("--claude-code");
  });

  it("reports failure when runCommand throws (binary missing mid-install)", async () => {
    runCommand.mockRejectedValueOnce(new Error("ENOENT: kj-trash"));
    const res = await installAiTrashHook(silentLogger());
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ENOENT/);
  });
});

// HU-5206: the hook is opt-in and per project.
describe("setupAiTrash", () => {
  let home;
  const userSettings = () => path.join(home, ".claude", "settings.json");
  const setup = (flags, over = {}) => setupAiTrash({ flags, interactive: false, confirm: vi.fn(), logger: silentLogger(), projectDir: "/p", ...over });

  beforeEach(() => {
    runCommand.mockReset();
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "kj-trash: installed -> x\n", stderr: "" });
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-ai-trash-home-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([{}, { aiTrash: false }])("with %o installs nothing, writes nothing and says how in one line", async (flags) => {
    const logger = silentLogger();
    await setup(flags, { logger });
    expect(runCommand).not.toHaveBeenCalled();
    expect(fs.readdirSync(home)).toEqual([]);
    expect(logger.info.mock.calls).toEqual([[expect.stringContaining("kj-trash install --claude-code")]]);
  });

  it("--ai-trash installs it in the project, without asking", async () => {
    const confirm = vi.fn();
    await setup({ aiTrash: true }, { interactive: true, confirm });
    expect(confirm).not.toHaveBeenCalled();
    expect(runCommand).toHaveBeenCalledWith("kj-trash", ["install", "--claude-code"], expect.objectContaining({ cwd: "/p" }));
  });

  it.each([[true, 1], [false, 0]])("the interactive wizard asks, and %s decides", async (answer, installs) => {
    await setup({}, { interactive: true, confirm: async () => answer });
    expect(runCommand).toHaveBeenCalledTimes(installs);
  });

  it("stops an existing global hook from blocking, and never removes it", async () => {
    fs.mkdirSync(path.dirname(userSettings()));
    fs.writeFileSync(userSettings(), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "kj-trash hook" }] }] } }));
    await setup({});
    expect(JSON.parse(fs.readFileSync(userSettings(), "utf8")).hooks.PreToolUse[0].hooks).toEqual([{ type: "command", command: USER_HOOK_COMMAND }]);
  });

  it("kj doctor does not count its absence as a problem", async () => {
    runCommand.mockRejectedValue(new Error("ENOENT"));
    const [check] = getAiTrashChecks();
    expect(await check.detect()).toMatchObject({ ok: true, detail: expect.stringContaining("opt-in") });
  });

  it("kj init and kj go accept --ai-trash and --no-ai-trash", () => {
    const program = new Command();
    registerPipeline(program, { pkgVersion: "test" });
    registerMeta(program, { pkgVersion: "test" });
    for (const name of ["init", "go"]) {
      const command = program.commands.find((c) => c.name() === name);
      const parse = (...args) => { command.parseOptions(args); return command.opts().aiTrash; };
      expect([parse(), parse("--ai-trash"), parse("--no-ai-trash")]).toEqual([undefined, true, false]);
    }
  });
});
