// KJC-TSK-0657: `kj install-tools` covers the FULL stack — a fresh machine
// must end 100% operational in one pass. rtk, squeezr and qmd (previously
// init-only) join the tool list, reusing the init installers.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/utils/rtk-install.js", () => ({ installRtk: vi.fn() }));
vi.mock("../src/utils/squeezr-install.js", () => ({ installSqueezr: vi.fn() }));
vi.mock("../src/utils/qmd-install.js", () => ({ installQmd: vi.fn() }));
vi.mock("../src/utils/agent-detect.js", async (importOriginal) => ({
  ...(await importOriginal()),
  checkBinary: vi.fn(async () => ({ ok: false })),
}));

import { installToolsCommand, __test } from "../src/commands/install-tools.js";
import { checkBinary } from "../src/utils/agent-detect.js";
import { clearBinCache } from "../src/agents/resolve-bin.js";
import { resetPackageManagerCache } from "../src/utils/install-hints.js";
import { installRtk } from "../src/utils/rtk-install.js";
import { installSqueezr } from "../src/utils/squeezr-install.js";
import { installQmd } from "../src/utils/qmd-install.js";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe("full-stack tool list", () => {
  it("ALL_TOOLS includes rtk, squeezr and qmd", () => {
    expect(__test.ALL_TOOLS).toEqual(expect.arrayContaining(["rtk", "squeezr", "qmd"]));
  });

  it("--only accepts the three new names", () => {
    expect(__test.parseOnlyList("rtk,squeezr,qmd")).toEqual(["rtk", "squeezr", "qmd"]);
  });
});

describe("optimizer installs via the init installers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("installs rtk/squeezr/qmd with --only and --yes", async () => {
    installRtk.mockResolvedValue({ ok: true, version: "1.0", error: null });
    installSqueezr.mockResolvedValue({ ok: true, version: "1.0", error: null });
    installQmd.mockResolvedValue({ ok: true, version: "1.0", error: null });
    const { results } = await installToolsCommand({ only: "rtk,squeezr,qmd", yes: true, logger });
    expect(installRtk).toHaveBeenCalledOnce();
    expect(installSqueezr).toHaveBeenCalledOnce();
    expect(installQmd).toHaveBeenCalledOnce();
    expect(results.map((r) => r.action)).toEqual(["installed", "installed", "installed"]);
  });

  it("a failing installer reports failed with the error, not a crash", async () => {
    installRtk.mockResolvedValue({ ok: false, version: null, error: "cargo missing" });
    const { results } = await installToolsCommand({ only: "rtk", yes: true, logger });
    expect(results[0]).toMatchObject({ tool: "rtk", action: "failed", error: "cargo missing" });
  });

  it("dry-run plans without invoking installers", async () => {
    const { results } = await installToolsCommand({ only: "rtk,squeezr", dryRun: true, logger });
    expect(installRtk).not.toHaveBeenCalled();
    expect(installSqueezr).not.toHaveBeenCalled();
    expect(results.every((r) => r.action === "planned")).toBe(true);
  });
});

function findHostBin(name) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* continue */ }
  }
  return null;
}

describe("agent-cli PATH wrappers for provisioned Node (HU-6167)", () => {
  let prevHome;
  let prevPath;
  let prevInstallDir;
  let sandboxRoot;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevPath = process.env.PATH;
    prevInstallDir = process.env.KJ_INSTALL_DIR;
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevInstallDir === undefined) delete process.env.KJ_INSTALL_DIR;
    else process.env.KJ_INSTALL_DIR = prevInstallDir;
    checkBinary.mockImplementation(async () => ({ ok: false }));
    resetPackageManagerCache();
    clearBinCache();
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  function setupAgentCliEnv({ provisioned = true, preinstalledInNode = false } = {}) {
    sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "kj-agent-cli-path-"));
    const home = path.join(sandboxRoot, "home");
    const installDir = path.join(home, ".local", "bin");
    const sysBin = path.join(sandboxRoot, "sys-bin");
    const npmBin = provisioned ? path.join(home, ".karajan", "node", "bin") : path.join(sandboxRoot, "user-node", "bin");
    mkdirSync(installDir, { recursive: true });
    mkdirSync(sysBin, { recursive: true });
    mkdirSync(npmBin, { recursive: true });

    for (const tool of ["sh", "env", "chmod", "mkdir"]) {
      const real = findHostBin(tool);
      if (real) symlinkSync(real, path.join(sysBin, tool));
    }
    symlinkSync(process.execPath, path.join(npmBin, "node"));
    if (provisioned) {
      writeFileSync(path.join(installDir, "kj"), `#!/bin/sh\nexport PATH="${npmBin}:$PATH"\nexec "${npmBin}/kj" "$@"\n`, { mode: 0o755 });
    }
    const writeFakeBin = (name) => writeFileSync(
      path.join(npmBin, name),
      `#!/usr/bin/env node\nconsole.log(JSON.stringify({ bin: "${name}", argv: process.argv.slice(2) }));\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\n`,
      { mode: 0o755 },
    );
    if (preinstalledInNode) {
      writeFakeBin("claude");
      writeFakeBin("codex");
    }
    const fakeNpm = `#!/bin/sh
set -eu
for arg in "$@"; do
  case "$arg" in
    --version) echo "10.0.0"; exit 0 ;;
    @anthropic-ai/claude-code) bin="claude" ;;
    @openai/codex) bin="codex" ;;
  esac
done
if [ -n "\${bin:-}" ]; then
  printf '#!/usr/bin/env node\\nconsole.log(JSON.stringify({ bin: "%s", argv: process.argv.slice(2) }));\\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\\n' "$bin" >"${npmBin}/$bin"
  chmod +x "${npmBin}/$bin"
fi
`;
    writeFileSync(path.join(npmBin, "npm"), fakeNpm, { mode: 0o755 });

    process.env.HOME = home;
    delete process.env.KJ_INSTALL_DIR;
    process.env.PATH = `${npmBin}:${installDir}:${sysBin}`;
    resetPackageManagerCache();
    clearBinCache();

    checkBinary.mockImplementation(async (name) => {
      for (const dir of (process.env.PATH || "").split(path.delimiter)) {
        if (!dir) continue;
        const candidate = path.join(dir, name);
        try {
          accessSync(candidate, constants.X_OK);
          return { ok: true, found: true, version: "1.0.0", path: candidate };
        } catch { /* continue */ }
      }
      return { ok: false, found: false, version: "", path: name };
    });

    const runInNormalShell = (cmd, args = [], extraEnv = {}) => spawnSync(
      path.join(sysBin, "sh"),
      ["-c", `${cmd} "$@"`, "_", ...args],
      { env: { HOME: home, PATH: `${installDir}:${sysBin}`, ...extraEnv }, encoding: "utf8" },
    );

    return { home, installDir, npmBin, sysBin, writeFakeBin, runInNormalShell };
  }

  it("makes claude and codex runnable from a normal shell after kj install-tools --only agent-cli", async () => {
    const env = setupAgentCliEnv({ provisioned: true });
    const { results, exitCode } = await installToolsCommand({ only: "agent-cli", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(results[0]).toMatchObject({ tool: "agent-cli", action: "installed" });

    for (const cmd of ["claude", "codex"]) {
      const res = env.runInNormalShell(cmd, ["MARKER_ARG_HU6167", "with space"], { MARKER_EXIT_CODE: "9" });
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(9);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6167", "with space"] });
    }
  });

  it("never overwrites a claude or codex the user already had in the install folder", async () => {
    const env = setupAgentCliEnv({ provisioned: true });
    env.writeFakeBin("claude");
    const userClaude = path.join(env.installDir, "claude");
    writeFileSync(userClaude, "#!/bin/sh\necho MARKER_USER_CLAUDE_HU6167\n", { mode: 0o755 });

    await installToolsCommand({ only: "agent-cli", yes: true, logger });

    expect(readFileSync(userClaude, "utf8")).toContain("MARKER_USER_CLAUDE_HU6167");
    const codexRes = env.runInNormalShell("codex", ["MARKER_ARG_HU6167"]);
    expect(codexRes.status, codexRes.stderr).toBe(0);
    expect(JSON.parse(codexRes.stdout)).toEqual({ bin: "codex", argv: ["MARKER_ARG_HU6167"] });
  });

  it("writes nothing to the install folder on a machine with the user's own Node", async () => {
    const env = setupAgentCliEnv({ provisioned: false });
    const { results, exitCode } = await installToolsCommand({ only: "agent-cli", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(results[0]).toMatchObject({ tool: "agent-cli", action: "installed" });
    expect(existsSync(path.join(env.installDir, "claude"))).toBe(false);
    expect(existsSync(path.join(env.installDir, "codex"))).toBe(false);
  });

  it("ignores stale claude and codex left in ~/.karajan/node/bin when the user's own Node is first on PATH", async () => {
    const env = setupAgentCliEnv({ provisioned: false });
    const staleNodeBin = path.join(env.home, ".karajan", "node", "bin");
    mkdirSync(staleNodeBin, { recursive: true });
    for (const cmd of ["node", "claude", "codex"]) {
      writeFileSync(path.join(staleNodeBin, cmd), "#!/bin/sh\necho MARKER_STALE_HU6167\n", { mode: 0o755 });
    }

    const { results, exitCode } = await installToolsCommand({ only: "agent-cli", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(results[0]).toMatchObject({ tool: "agent-cli", action: "installed" });
    expect(existsSync(path.join(env.installDir, "claude"))).toBe(false);
    expect(existsSync(path.join(env.installDir, "codex"))).toBe(false);
  });

  it("leaves claude and codex reachable when they were already in ~/.karajan/node/bin", async () => {
    const env = setupAgentCliEnv({ provisioned: true, preinstalledInNode: true });
    const { exitCode } = await installToolsCommand({ only: "agent-cli", yes: true, logger });
    expect(exitCode).toBe(0);

    for (const cmd of ["claude", "codex"]) {
      const res = env.runInNormalShell(cmd, ["MARKER_ARG_HU6167"]);
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6167"] });
    }
  });
});
