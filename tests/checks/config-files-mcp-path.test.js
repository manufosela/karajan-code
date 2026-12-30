// KJC-BUG-0171 — kj doctor must SEE a karajan-mcp registration in
// ~/.claude.json whose server path no longer exists (the CONNECTION_CLOSED a
// temp-prefix verify install leaves behind) and repair it: re-point to this
// install's server, or drop a dead entry when the standalone binary has none.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as configFiles from "../../src/checks/config-files.js";
const { getConfigFileChecks, inLinkedWorktree, karajanMcpServerPath, repairKarajanMcpPath } = configFiles;
import { runChecks } from "../../src/checks/runner.js";
import { STATUS, STRATEGY } from "../../src/checks/types.js";

describe("stale karajan-mcp path check (KJC-BUG-0172)", () => {
  // The runner never remediates a WARN check whose strategy is PROMPT
  // (runner.js: WARN && PROMPT => don't remediate), so the repair was inert
  // under `kj doctor -y`. Re-pointing a dead entry to the current server is
  // deterministic and reversible, so the check must be AUTO to actually heal.
  it("is registered with strategy AUTO so kj doctor applies the repair", () => {
    const check = getConfigFileChecks().find((c) => c.name === "agent-config:karajan-mcp-path");
    expect(check).toBeDefined();
    expect(check.strategy).toBe(STRATEGY.AUTO);
    expect(typeof check.remediate).toBe("function");
  });
});

// KJC-BUG-0474 (#3128): a registration that points into a lane (a git worktree) works until the
// lane is removed, and meanwhile runs the lane's code in every session.
describe("inLinkedWorktree (KJC-BUG-0474)", () => {
  it("tells a file under a git worktree (its .git is a file) from one under a normal checkout", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-mcp-lane-"));
    try {
      const lane = path.join(root, "repo", ".kj", "worktrees", "HU-1-x");
      fs.mkdirSync(path.join(root, "repo", ".git"), { recursive: true });
      fs.mkdirSync(path.join(lane, "src", "mcp"), { recursive: true });
      fs.writeFileSync(path.join(lane, ".git"), "gitdir: ../../../.git/worktrees/HU-1-x\n");
      expect(inLinkedWorktree(path.join(lane, "src", "mcp", "server.js"))).toBe(true);
      expect(inLinkedWorktree(path.join(root, "repo", "src", "mcp", "server.js"))).toBe(false);
      expect(inLinkedWorktree(path.join(root, "elsewhere", "server.js"))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32")("remediate writes ~/.claude.json atomically (HU-5207)", () => {
  it("keeps the symlink and the mode, and leaves no temp file", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-mcp-repair-"));
    try {
      const real = path.join(root, "real.json");
      const claudeJsonPath = path.join(root, ".claude.json");
      fs.writeFileSync(real, JSON.stringify({ mcpServers: { "karajan-mcp": { args: ["/gone/src/mcp/server.js"] } } }));
      fs.chmodSync(real, 0o640);
      fs.symlinkSync(real, claudeJsonPath);
      const check = getConfigFileChecks().find((c) => c.name === "agent-config:karajan-mcp-path");

      const result = await check.remediate({ extra: { claudeJsonPath, correct: null } });

      expect(result.fixed).toBe(true);
      expect(fs.lstatSync(claudeJsonPath).isSymbolicLink()).toBe(true);
      expect(fs.statSync(real).mode & 0o777).toBe(0o640);
      expect(JSON.parse(fs.readFileSync(real, "utf8"))).toEqual({ mcpServers: {} });
      expect(fs.readdirSync(root).sort()).toEqual([".claude.json", "real.json"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("karajanMcpServerPath (KJC-BUG-0171)", () => {
  it("returns the registered mcp server path", () => {
    const cfg = { mcpServers: { "karajan-mcp": { command: "node", args: ["/tmp/x/src/mcp/server.js"], cwd: "/tmp/x" } } };
    expect(karajanMcpServerPath(cfg)).toBe("/tmp/x/src/mcp/server.js");
  });

  it("returns null when karajan-mcp is not registered or config is empty", () => {
    expect(karajanMcpServerPath({ mcpServers: { other: { args: ["/a/b.js"] } } })).toBeNull();
    expect(karajanMcpServerPath({})).toBeNull();
    expect(karajanMcpServerPath(null)).toBeNull();
  });
});

describe("repairKarajanMcpPath (KJC-BUG-0171)", () => {
  it("re-points a stale entry to the current server, preserving command/env", () => {
    const cfg = {
      mcpServers: { "karajan-mcp": { command: "node", args: ["/tmp/gone/src/mcp/server.js"], cwd: "/tmp/gone", env: { KJ_HOME: "/h" } } },
    };
    const action = repairKarajanMcpPath(cfg, "/opt/kj/src/mcp/server.js", (p) => p === "/opt/kj/src/mcp/server.js");
    expect(action).toBe("repointed");
    expect(cfg.mcpServers["karajan-mcp"].args).toEqual(["/opt/kj/src/mcp/server.js"]);
    expect(cfg.mcpServers["karajan-mcp"].cwd).toBe("/opt/kj");
    expect(cfg.mcpServers["karajan-mcp"].command).toBe("node");
    expect(cfg.mcpServers["karajan-mcp"].env).toEqual({ KJ_HOME: "/h" });
  });

  it("removes the dead entry when this install has no bundled server", () => {
    const cfg = { mcpServers: { "karajan-mcp": { args: ["/tmp/gone/src/mcp/server.js"] }, keep: { args: [] } } };
    const action = repairKarajanMcpPath(cfg, null, () => false);
    expect(action).toBe("removed");
    expect(cfg.mcpServers["karajan-mcp"]).toBeUndefined();
    expect(cfg.mcpServers.keep).toBeDefined();
  });

  it("returns null when there is nothing to repair", () => {
    expect(repairKarajanMcpPath({ mcpServers: {} }, "/x/src/mcp/server.js", () => true)).toBeNull();
  });
});

// HU-6284: a kj doctor running from a linked worktree never repairs ~/.claude.json, even for a dead non-lane entry.
describe("createStaleMcpPathCheck — HU-6284", () => {
  const savedHome = process.env.HOME;
  let tmpRoot, claudeJsonPath, installServer, noServerPath, laneServer, registeredLaneServer, deadNonLanePath;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kj-mcp-hu6284-"));
    const fakeHome = path.join(tmpRoot, "home");
    fs.mkdirSync(fakeHome, { recursive: true });
    process.env.HOME = fakeHome;
    claudeJsonPath = path.join(fakeHome, ".claude.json");
    installServer = path.join(tmpRoot, "installed-kj", "src", "mcp", "server.js");
    fs.mkdirSync(path.join(tmpRoot, "installed-kj", ".git"), { recursive: true });
    fs.mkdirSync(path.dirname(installServer), { recursive: true });
    fs.writeFileSync(installServer, "// installed\n");
    noServerPath = path.join(tmpRoot, "standalone-kj", "src", "mcp", "server.js");
    deadNonLanePath = path.join(tmpRoot, "gone-install", "src", "mcp", "server.js");
    const makeLane = (name) => {
      const dir = path.join(tmpRoot, "repo", ".kj", "worktrees", name);
      const srv = path.join(dir, "src", "mcp", "server.js");
      fs.mkdirSync(path.dirname(srv), { recursive: true });
      fs.writeFileSync(path.join(dir, ".git"), `gitdir: ../../../.git/worktrees/${name}\n`);
      fs.writeFileSync(srv, "// lane\n");
      return srv;
    };
    laneServer = makeLane("HU-6284");
    registeredLaneServer = makeLane("other-lane");
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const writeClaude = (serverPath) => {
    const raw = `${JSON.stringify({ mcpServers: { "karajan-mcp": { command: "node", args: [serverPath], env: { MARKER_KEEP: "1" } }, keep: { args: ["/k.js"] } } }, null, 2)}\n`;
    fs.writeFileSync(claudeJsonPath, raw);
    return raw;
  };

  it("warns without remediation and leaves ~/.claude.json untouched when path is dead and kj runs from a lane", async () => {
    expect(typeof configFiles.createStaleMcpPathCheck).toBe("function");
    const original = writeClaude(deadNonLanePath);
    const detected = await configFiles.createStaleMcpPathCheck({ correct: laneServer }).detect();
    const text = [detected.detail, detected.fix].filter(Boolean).join("\n");
    expect(detected.ok).toBe(false);
    expect(detected.severity).toBe("warn");
    expect(detected.extra).toBeUndefined();
    expect(text).toMatch(/no longer exists|dead/i);
    expect(text).toMatch(/installed kj/i);
    expect(text).toMatch(/not from a lane/i);
    const report = await runChecks([configFiles.createStaleMcpPathCheck({ correct: laneServer })], { config: {} });
    expect(report.checks[0].status).toBe(STATUS.WARN);
    expect(fs.readFileSync(claudeJsonPath, "utf8")).toBe(original);
  });

  it("re-points a dead entry when kj runs outside a lane and has a server", async () => {
    expect(typeof configFiles.createStaleMcpPathCheck).toBe("function");
    writeClaude(deadNonLanePath);
    const report = await runChecks([configFiles.createStaleMcpPathCheck({ correct: installServer })], { config: {} });
    expect(report.checks[0].status).toBe(STATUS.FIXED);
    expect(JSON.parse(fs.readFileSync(claudeJsonPath, "utf8")).mcpServers["karajan-mcp"].args).toEqual([installServer]);
  });

  it("removes a dead entry when kj runs outside a lane and has no server", async () => {
    expect(typeof configFiles.createStaleMcpPathCheck).toBe("function");
    writeClaude(deadNonLanePath);
    const report = await runChecks([configFiles.createStaleMcpPathCheck({ correct: noServerPath })], { config: {} });
    expect(report.checks[0].status).toBe(STATUS.FIXED);
    const updated = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8"));
    expect(updated.mcpServers["karajan-mcp"]).toBeUndefined();
    expect(updated.mcpServers.keep).toBeDefined();
  });

  it("warns without repairing when registered path is in a lane and kj runs from a lane", async () => {
    expect(typeof configFiles.createStaleMcpPathCheck).toBe("function");
    const original = writeClaude(registeredLaneServer);
    const detected = await configFiles.createStaleMcpPathCheck({ correct: laneServer }).detect();
    expect(detected.ok).toBe(false);
    expect(detected.severity).toBe("warn");
    expect(detected.extra).toBeUndefined();
    const report = await runChecks([configFiles.createStaleMcpPathCheck({ correct: laneServer })], { config: {} });
    expect(report.checks[0].status).toBe(STATUS.WARN);
    expect(fs.readFileSync(claudeJsonPath, "utf8")).toBe(original);
  });

  it("warns and repairs when registered path is in a lane and kj runs outside a lane", async () => {
    expect(typeof configFiles.createStaleMcpPathCheck).toBe("function");
    writeClaude(registeredLaneServer);
    const detected = await configFiles.createStaleMcpPathCheck({ correct: installServer }).detect();
    expect(detected.ok).toBe(false);
    expect(detected.severity).toBe("warn");
    const report = await runChecks([configFiles.createStaleMcpPathCheck({ correct: installServer })], { config: {} });
    expect(report.checks[0].status).toBe(STATUS.FIXED);
    expect(JSON.parse(fs.readFileSync(claudeJsonPath, "utf8")).mcpServers["karajan-mcp"].args).toEqual([installServer]);
  });
});
