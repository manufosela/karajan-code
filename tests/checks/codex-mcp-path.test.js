// HU-6166: kj doctor warns when a Codex config karajan-mcp path does not exist,
// respecting CODEX_HOME, and stays silent on missing file, no entry, or live path.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  codexKarajanMcpServerPath,
  createCodexMcpPathCheck,
  getConfigFileChecks,
} from "../../src/checks/config-files.js";
import { runChecks } from "../../src/checks/runner.js";
import { STATUS, STRATEGY } from "../../src/checks/types.js";

function codexTomlWithMcp(serverPath, name = "karajan-mcp") {
  return `[mcp_servers."${name}"]\ncommand = "node"\nargs = ['${serverPath}']\n`;
}

async function runConfigWarnings() {
  const report = await runChecks(getConfigFileChecks(), { config: {} }, { mode: "check-only" });
  return report.checks.filter((c) => c.status === STATUS.WARN);
}

describe("kj doctor Codex karajan-mcp path check — HU-6166", () => {
  const savedHome = process.env.HOME;
  const savedCodexHome = process.env.CODEX_HOME;
  let tmpRoot;
  let fakeHome;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kj-codex-mcp-"));
    fakeHome = path.join(tmpRoot, "home");
    fs.mkdirSync(fakeHome, { recursive: true });
    process.env.HOME = fakeHome;
    delete process.env.CODEX_HOME;
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedCodexHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("warns and names both the config file and missing server path in ~/.codex/config.toml", async () => {
    const missingServer = path.join(tmpRoot, "missing-node", "src", "mcp", "server.js");
    const codexFile = path.join(fakeHome, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(codexFile, codexTomlWithMcp(missingServer));

    const warnings = await runConfigWarnings();
    expect(warnings).toHaveLength(1);
    const text = [warnings[0].label, warnings[0].detail, warnings[0].fix].filter(Boolean).join("\n");
    expect(text).toContain(missingServer);
    expect(text).toContain("config.toml");
    expect(text).toContain(".codex");
  });

  it("respects CODEX_HOME when locating config.toml", async () => {
    const customCodexDir = path.join(tmpRoot, "custom-codex");
    const customFile = path.join(customCodexDir, "config.toml");
    const missingServer = path.join(tmpRoot, "gone", "src", "mcp", "server.js");
    const liveDefault = path.join(tmpRoot, "default-live", "src", "mcp", "server.js");
    fs.mkdirSync(path.dirname(liveDefault), { recursive: true });
    fs.writeFileSync(liveDefault, "// live\n");
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".codex", "config.toml"), codexTomlWithMcp(liveDefault));
    fs.mkdirSync(customCodexDir, { recursive: true });
    fs.writeFileSync(customFile, codexTomlWithMcp(missingServer));
    process.env.CODEX_HOME = customCodexDir;

    const warnings = await runConfigWarnings();
    expect(warnings).toHaveLength(1);
    const text = [warnings[0].label, warnings[0].detail, warnings[0].fix].filter(Boolean).join("\n");
    expect(text).toContain(customFile);
    expect(text).toContain(missingServer);
  });

  it("gives no warning when config.toml is missing, has no karajan-mcp entry, or points to a live path", async () => {
    expect(await runConfigWarnings()).toEqual([]);

    const codexFile = path.join(fakeHome, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(codexFile, codexTomlWithMcp(path.join(tmpRoot, "other-missing.js"), "other-mcp"));
    expect(await runConfigWarnings()).toEqual([]);

    const liveServer = path.join(tmpRoot, "live", "src", "mcp", "server.js");
    fs.mkdirSync(path.dirname(liveServer), { recursive: true });
    fs.writeFileSync(liveServer, "// live\n");
    fs.writeFileSync(codexFile, codexTomlWithMcp(liveServer));
    expect(await runConfigWarnings()).toEqual([]);
  });
});

describe("codexKarajanMcpServerPath — HU-6166", () => {
  it("extracts the registered karajan-mcp server path from valid TOML", () => {
    const serverPath = "/home/user/.karajan/node/lib/node_modules/karajan-code/src/mcp/server.js";
    expect(codexKarajanMcpServerPath(codexTomlWithMcp(serverPath))).toBe(serverPath);
  });

  it("returns null when karajan-mcp is absent, has no mcp/server.js arg, or TOML is invalid", () => {
    expect(codexKarajanMcpServerPath(codexTomlWithMcp("/tmp/other/mcp/server.js", "other"))).toBeNull();
    expect(codexKarajanMcpServerPath('[mcp_servers."karajan-mcp"]\ncommand = "node"\nargs = ["other.js"]\n')).toBeNull();
    expect(codexKarajanMcpServerPath("not valid toml [[[")).toBeNull();
  });
});

describe("createCodexMcpPathCheck — HU-6166", () => {
  it("exposes check metadata and skips unparseable config.toml", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kj-codex-check-"));
    try {
      const customToml = path.join(tmpRoot, "config.toml");
      fs.writeFileSync(customToml, "not valid toml [[[");
      const check = createCodexMcpPathCheck({ env: { CODEX_HOME: tmpRoot }, home: "/nowhere" });
      expect(check.name).toBe("agent-config:codex-karajan-mcp-path");
      expect(check.strategy).toBe(STRATEGY.MANUAL);
      expect(check.label).toContain(customToml);
      expect(await check.detect()).toMatchObject({ ok: true, severity: "info" });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
