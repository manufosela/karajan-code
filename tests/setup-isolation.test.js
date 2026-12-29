// HU-2598: a shell that exports KARAJAN_HOME or KJ_HOME must not point the
// suite at the developer's real ~/.karajan.
// HU-6285: every worker gets an isolated HOME / USERPROFILE inside tmpdir so
// no test reads or writes the real ~/.claude.json or ~/.codex/config.toml.
// Each test file gets a worker home of its own from tests/setup.js and nobody
// removes it until the run ends: tests/global-setup.js removes the per-run
// folder (karajan-vitest-run-*) that holds them at teardown.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

describe("tests/setup.js home isolation", () => {
  let shellHome;
  let envBefore;

  beforeEach(() => {
    shellHome = mkdtempSync(join(tmpdir(), "kj-shell-home-"));
    envBefore = { ...process.env };
  });

  // Re-running setup.js rewrites env (GIT_CONFIG_COUNT, …): restore all of it.
  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);
    rmSync(shellHome, { recursive: true, force: true });
  });

  it("drops KARAJAN_HOME and KJ_HOME exported before setup runs", async () => {
    process.env.KARAJAN_HOME = shellHome;
    process.env.KJ_HOME = shellHome;
    vi.resetModules();
    await import("./setup.js");
    const { getKarajanHome } = await import("../src/utils/paths.js");
    expect(process.env.KARAJAN_HOME).toBeUndefined();
    expect(process.env.KJ_HOME).toBeUndefined();
    expect(getKarajanHome()).not.toBe(shellHome);
    expect(getKarajanHome().startsWith(tmpdir())).toBe(true);
  });

  it("drops CODEX_HOME and CLAUDE_CONFIG_DIR exported before setup runs, while keeping overrides set afterwards", async () => {
    process.env.CODEX_HOME = shellHome;
    process.env.CLAUDE_CONFIG_DIR = shellHome;
    vi.resetModules();
    await import("./setup.js");

    expect(process.env.CODEX_HOME).toBeUndefined();
    expect(process.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    const childVars = JSON.parse(execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify([process.env.CODEX_HOME ?? null, process.env.CLAUDE_CONFIG_DIR ?? null]))"],
      { encoding: "utf8" },
    ));
    expect(childVars).toEqual([null, null]);

    const { codexHome, claudeConfigFile } = await import("../src/utils/agent-home.js");
    expect(codexHome()).toBe(join(homedir(), ".codex"));
    expect(claudeConfigFile()).toBe(join(homedir(), ".claude.json"));

    process.env.CODEX_HOME = shellHome;
    process.env.CLAUDE_CONFIG_DIR = shellHome;
    expect(process.env.CODEX_HOME).toBe(shellHome);
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(shellHome);
    expect(codexHome()).toBe(shellHome);
    expect(claudeConfigFile()).toBe(join(shellHome, ".claude.json"));
  });

  it("points HOME, USERPROFILE and os.homedir() at a per-worker dir inside tmpdir while keeping npm_config_cache outside it", async () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    expect(realHome).toBeTruthy();
    expect(homedir()).not.toBe(realHome);
    expect(homedir().startsWith(tmpdir())).toBe(true);
    expect(basename(dirname(homedir()))).toMatch(/^karajan-vitest-run-/);
    expect(process.env.HOME).toBe(homedir());
    expect(process.env.USERPROFILE).toBe(homedir());

    delete process.env.npm_config_cache;
    vi.resetModules();
    await import("./setup.js");
    expect(process.env.npm_config_cache).toBe(join(realHome, ".npm"));
    expect(homedir().startsWith(tmpdir())).toBe(true);
  });

  it("leaves the real ~/.claude.json and ~/.codex/config.toml untouched when a test writes under os.homedir()", () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    const realClaude = join(realHome, ".claude.json");
    const realCodex = join(realHome, ".codex", "config.toml");

    const workerClaude = join(homedir(), ".claude.json");
    const workerCodex = join(homedir(), ".codex", "config.toml");
    expect(workerClaude).not.toBe(realClaude);
    expect(workerCodex).not.toBe(realCodex);
    expect(relative(realHome, workerClaude).startsWith("..")).toBe(true);
    expect(relative(realHome, workerCodex).startsWith("..")).toBe(true);
    expect(workerClaude.startsWith(tmpdir())).toBe(true);
    expect(workerCodex.startsWith(tmpdir())).toBe(true);

    try {
      writeFileSync(workerClaude, JSON.stringify({ marker: "MARKER_CLAUDE_HU6285" }), "utf8");
      mkdirSync(join(homedir(), ".codex"), { recursive: true });
      writeFileSync(workerCodex, 'marker = "MARKER_CODEX_HU6285"\n', "utf8");

      expect(existsSync(workerClaude)).toBe(true);
      expect(existsSync(workerCodex)).toBe(true);
      expect(readFileSync(workerClaude, "utf8")).toContain("MARKER_CLAUDE_HU6285");
      expect(readFileSync(workerCodex, "utf8")).toContain("MARKER_CODEX_HU6285");
    } finally {
      rmSync(workerClaude, { force: true });
      rmSync(join(homedir(), ".codex"), { recursive: true, force: true });
    }
  });

  it("propagates the isolated home to child node processes inheriting process.env and lets explicit HOME overrides win", () => {
    const childHome = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(require('node:os').homedir())"],
      { encoding: "utf8" },
    );
    expect(childHome).toBe(homedir());
    expect(childHome).not.toBe(process.env.KJ_TEST_REAL_HOME);
    expect(childHome.startsWith(tmpdir())).toBe(true);

    const explicitHome = join(shellHome, "explicit-home");
    mkdirSync(explicitHome, { recursive: true });
    const overriddenHome = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(require('node:os').homedir())"],
      { encoding: "utf8", env: { ...process.env, HOME: explicitHome, USERPROFILE: explicitHome } },
    );
    expect(overriddenHome).toBe(explicitHome);
  });

  it("isolates doctor config-file checks to the worker home's .claude.json and .codex/config.toml", async () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    const workerClaude = join(homedir(), ".claude.json");
    const workerCodexDir = join(homedir(), ".codex");
    const workerCodex = join(workerCodexDir, "config.toml");
    expect(relative(realHome, workerClaude).startsWith("..")).toBe(true);
    expect(relative(realHome, workerCodex).startsWith("..")).toBe(true);
    expect(workerClaude.startsWith(tmpdir())).toBe(true);
    expect(workerCodex.startsWith(tmpdir())).toBe(true);

    // Use a temporary folder with a .git directory so repair works the same
    // whether the suite runs from a linked worktree lane or a normal checkout.
    const fakeCheckout = join(shellHome, "checkout");
    mkdirSync(join(fakeCheckout, ".git"), { recursive: true });
    const correctServer = join(fakeCheckout, "src", "mcp", "server.js");
    mkdirSync(dirname(correctServer), { recursive: true });
    writeFileSync(correctServer, "// MARKER_SERVER_HU6285\n", "utf8");

    const deadServer = join(shellHome, "missing", "mcp", "server.js");
    try {
      writeFileSync(
        workerClaude,
        JSON.stringify({ mcpServers: { "karajan-mcp": { command: "node", args: [deadServer] } } }),
        "utf8",
      );
      mkdirSync(workerCodexDir, { recursive: true });
      writeFileSync(workerCodex, `[mcp_servers."karajan-mcp"]\ncommand = "node"\nargs = ["${deadServer}"]\n`, "utf8");

      const { createStaleMcpPathCheck, createCodexMcpPathCheck } = await import("../src/checks/config-files.js");
      const staleClaudeCheck = createStaleMcpPathCheck({ correct: correctServer });
      const codexMcpCheck = createCodexMcpPathCheck();

      const claudeFinding = await staleClaudeCheck.detect();
      expect(claudeFinding.ok).toBe(false);
      expect(claudeFinding.extra?.claudeJsonPath).toBe(workerClaude);
      const repair = await staleClaudeCheck.remediate({ extra: claudeFinding.extra });
      expect(repair.fixed).toBe(true);
      expect(readFileSync(workerClaude, "utf8")).not.toContain(deadServer);
      expect(readFileSync(workerClaude, "utf8")).toContain(correctServer);

      const codexFinding = await codexMcpCheck.detect();
      expect(codexFinding.ok).toBe(false);
      expect(codexFinding.detail).toContain(deadServer);
    } finally {
      rmSync(workerClaude, { force: true });
      rmSync(workerCodexDir, { recursive: true, force: true });
    }
  });
});
