// HU-6284: scripts/install.js never registers a karajan-mcp server from a linked worktree (a lane).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const INSTALL_SCRIPT = path.resolve(import.meta.dirname, "..", "scripts", "install.js");

function setupRoot(rootDir, { worktree }) {
  fs.mkdirSync(path.join(rootDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "package.json"), JSON.stringify({ name: "kj-install-stub", version: "1.0.0" }));
  fs.writeFileSync(
    path.join(rootDir, "src", "cli.js"),
    'import fs from "node:fs";\nfs.writeFileSync("kj.config.yml", "coder: codex\\nreviewer: claude\\n  fallback_reviewer: codex\\n  max_iteration_minutes: 5\\n  host: http://localhost:9000\\n");\n',
  );
  if (worktree) fs.writeFileSync(path.join(rootDir, ".git"), "gitdir: /repo/.git/worktrees/lane\n");
  else fs.mkdirSync(path.join(rootDir, ".git"), { recursive: true });
}

function runInstaller({ cwd, home, kjHome, binDir }) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: home, PATH: `${binDir}:${process.env.PATH}` };
    for (const k of Object.keys(env)) if (k.startsWith("KJ_") || k.startsWith("KARAJAN_") || k === "CODEX_HOME") delete env[k];
    const args = [
      INSTALL_SCRIPT, "--non-interactive", "--kj-home", kjHome,
      "--link-global", "false", "--setup-mcp-claude", "true", "--setup-mcp-codex", "true",
      "--setup-chrome-devtools", "false", "--run-doctor", "false", "--run-tests", "false",
    ];
    const child = spawn("node", args, { cwd, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe.skipIf(process.platform === "win32")("scripts/install.js worktree guard — HU-6284", () => {
  let tmpRoot;
  let fakeHome;
  let binDir;

  beforeEach(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-install-wt-")));
    fakeHome = path.join(tmpRoot, "home");
    binDir = path.join(tmpRoot, "bin");
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    for (const cmd of ["docker", "curl"]) fs.writeFileSync(path.join(binDir, cmd), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("writes neither ~/.claude.json nor ~/.codex/config.toml from a linked worktree, prints one line naming the lane, and finishes install", async () => {
    const laneRoot = path.join(tmpRoot, "lane-root");
    const kjHome = path.join(tmpRoot, "kj-home");
    const claudeJson = path.join(fakeHome, ".claude.json");
    const codexToml = path.join(fakeHome, ".codex", "config.toml");
    const origClaude = '{"mcpServers":{"other":{"command":"node","args":["/other.js"]}}}\n';
    const origCodex = 'model = "gpt-5"\n';
    fs.writeFileSync(claudeJson, origClaude);
    fs.writeFileSync(codexToml, origCodex);
    setupRoot(laneRoot, { worktree: true });

    const res = await runInstaller({ cwd: laneRoot, home: fakeHome, kjHome, binDir });
    const laneLines = `${res.stdout}\n${res.stderr}`.split("\n").filter((l) => /not registered from a git worktree/i.test(l) && /lane/i.test(l));

    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Setup completed.");
    expect(laneLines).toHaveLength(1);
    expect(fs.readFileSync(claudeJson, "utf8")).toBe(origClaude);
    expect(fs.readFileSync(codexToml, "utf8")).toBe(origCodex);
    expect(JSON.parse(fs.readFileSync(path.join(fakeHome, ".karajan", "instances.json"), "utf8")).instances.default.kjHome).toBe(kjHome);
  });

  it("registers both Claude and Codex MCP from a normal root as before", async () => {
    const normalRoot = path.join(tmpRoot, "normal-root");
    setupRoot(normalRoot, { worktree: false });

    const res = await runInstaller({ cwd: normalRoot, home: fakeHome, kjHome: path.join(tmpRoot, "kj-home"), binDir });

    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Setup completed.");
    const claude = JSON.parse(fs.readFileSync(path.join(fakeHome, ".claude.json"), "utf8"));
    expect(claude.mcpServers["karajan-mcp"].args).toEqual([path.join(normalRoot, "src", "mcp", "server.js")]);
    expect(fs.readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8")).toContain(path.join(normalRoot, "src", "mcp", "server.js"));
  });
});
