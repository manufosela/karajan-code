// HU-6191: `kj init` installs qmd and squeezr with npm on the provisioned Node;
// both must be reachable from a normal login shell via wrappers in the install
// folder without overwriting existing files or writing wrappers on user Node.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config.js", async (orig) => ({
  ...(await orig()),
  loadConfig: vi.fn(async () => ({
    config: {
      coder: "claude",
      reviewer: "codex",
      review_mode: "standard",
      roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" } },
      pipeline: {},
      sonarqube: { enabled: false },
      development: { methodology: "tdd" },
    },
    exists: false,
  })),
  writeConfig: vi.fn(async () => ({ strippedSecrets: [] })),
}));
vi.mock("../../src/utils/wizard.js", () => ({ createWizard: vi.fn(), isTTY: vi.fn(() => false) }));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectAvailableAgents: vi.fn(async () => [{ name: "claude", available: true, version: "1.0.0" }]),
  detectHostAgent: vi.fn(() => "claude"),
}));
vi.mock("../../src/utils/rtk-detect.js", () => ({ detectRtk: vi.fn(async () => ({ available: true, version: "1.0.0" })) }));
vi.mock("../../src/utils/rtk-install.js", () => ({ installRtk: vi.fn(async () => ({ ok: true, version: "1.0.0", error: null })) }));
vi.mock("../../src/utils/qmd-collection.js", () => ({ registerQmdCollections: vi.fn(async () => {}) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn(async () => {}) }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/commands/init-coder-rules.js", () => ({ ensureCoderRules: vi.fn(async () => {}) }));
vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../src/utils/rulesync.js", async (orig) => ({ ...(await orig()), detectRulesync: vi.fn(() => false) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn(async () => {}) }));
vi.mock("../../src/utils/team-repo.js", () => ({ isTeamRepo: vi.fn(() => false), teamAdoptions: vi.fn(() => []) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(), sendTelemetryEvent: vi.fn(async () => {}) }));

import { initCommand } from "../../src/commands/init.js";
import { clearBinCache } from "../../src/agents/resolve-bin.js";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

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

describe("kj init PATH wrappers for qmd and squeezr (HU-6191)", () => {
  let prevHome;
  let prevPath;
  let prevInstallDir;
  let prevNvmDir;
  let prevCwd;
  let sandboxRoot;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevPath = process.env.PATH;
    prevInstallDir = process.env.KJ_INSTALL_DIR;
    prevNvmDir = process.env.NVM_DIR;
    prevCwd = process.cwd();
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevInstallDir === undefined) delete process.env.KJ_INSTALL_DIR;
    else process.env.KJ_INSTALL_DIR = prevInstallDir;
    if (prevNvmDir === undefined) delete process.env.NVM_DIR;
    else process.env.NVM_DIR = prevNvmDir;
    clearBinCache();
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  function setupInitSandbox({ provisioned = true, preinstalled = [] } = {}) {
    sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "kj-hu6191-init-"));
    const home = path.join(sandboxRoot, "home");
    const projectDir = path.join(sandboxRoot, "project");
    const installDir = path.join(home, ".local", "bin");
    const sysBin = path.join(sandboxRoot, "sys-bin");
    const provisionedBin = path.join(home, ".karajan", "node", "bin");
    const userBin = path.join(sandboxRoot, "user-node", "bin");
    const activeBin = provisioned ? provisionedBin : userBin;

    mkdirSync(home, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(installDir, { recursive: true });
    mkdirSync(sysBin, { recursive: true });
    mkdirSync(activeBin, { recursive: true });

    for (const tool of ["sh", "env", "chmod", "mkdir"]) {
      const real = findHostBin(tool);
      if (real) symlinkSync(real, path.join(sysBin, tool));
    }
    symlinkSync(process.execPath, path.join(activeBin, "node"));
    if (provisioned) {
      writeFileSync(path.join(installDir, "kj"), `#!/bin/sh\nexport PATH="${provisionedBin}:$PATH"\nexec "${provisionedBin}/kj" "$@"\n`, { mode: 0o755 });
    }

    const writeFakeBin = (dir, name) => writeFileSync(
      path.join(dir, name),
      `#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args[0] === "--version") { console.log("1.0.0"); process.exit(0); }\nconsole.log(JSON.stringify({ bin: "${name}", argv: args }));\n`,
      { mode: 0o755 },
    );
    for (const name of preinstalled) writeFakeBin(activeBin, name);

    const fakeNpm = `#!/bin/sh
set -eu
for arg in "$@"; do
  case "$arg" in
    @tobilu/qmd) bin="qmd" ;;
    squeezr-ai) bin="squeezr" ;;
  esac
done
if [ -n "\${bin:-}" ]; then
  printf '#!/usr/bin/env node\\nconst args = process.argv.slice(2);\\nif (args[0] === "--version") { console.log("1.0.0"); process.exit(0); }\\nconsole.log(JSON.stringify({ bin: "%s", argv: args }));\\n' "$bin" >"${activeBin}/$bin"
  chmod +x "${activeBin}/$bin"
fi
`;
    writeFileSync(path.join(activeBin, "npm"), fakeNpm, { mode: 0o755 });

    process.chdir(projectDir);
    process.env.HOME = home;
    delete process.env.KJ_INSTALL_DIR;
    delete process.env.NVM_DIR;
    process.env.PATH = `${activeBin}:${installDir}:${sysBin}`;
    clearBinCache();

    const runInNormalShell = (cmd, args = []) => spawnSync(
      path.join(sysBin, "sh"),
      ["-c", `${cmd} "$@"`, "_", ...args],
      { env: { HOME: home, PATH: `${installDir}:${sysBin}` }, encoding: "utf8" },
    );

    return { installDir, provisionedBin, writeFakeBin, runInNormalShell };
  }

  const initFlags = { noInteractive: true, noOllama: true, noSonar: true, noHarden: true, noRtk: true, rulesync: false };

  it.skipIf(process.platform === "win32")("makes qmd and squeezr runnable from a normal shell after kj init on provisioned Node", async () => {
    const env = setupInitSandbox({ provisioned: true });
    await initCommand({ logger, flags: initFlags });

    for (const cmd of ["qmd", "squeezr"]) {
      const res = env.runInNormalShell(cmd, ["MARKER_ARG_HU6191"]);
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6191"] });
    }
  });

  it.skipIf(process.platform === "win32")("never replaces an existing file in installDir and wraps tools already present on provisioned Node", async () => {
    const env = setupInitSandbox({ provisioned: true, preinstalled: ["squeezr"] });
    const userQmd = path.join(env.installDir, "qmd");
    writeFileSync(userQmd, "#!/bin/sh\necho MARKER_USER_QMD_HU6191\n", { mode: 0o755 });

    await initCommand({ logger, flags: initFlags });

    expect(readFileSync(userQmd, "utf8")).toContain("MARKER_USER_QMD_HU6191");
    const res = env.runInNormalShell("squeezr", ["MARKER_ARG_HU6191"]);
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ bin: "squeezr", argv: ["MARKER_ARG_HU6191"] });
  });

  it.skipIf(process.platform === "win32")("writes no wrappers during kj init when running on the user's own Node", async () => {
    const env = setupInitSandbox({ provisioned: false });
    mkdirSync(env.provisionedBin, { recursive: true });
    env.writeFakeBin(env.provisionedBin, "node");
    env.writeFakeBin(env.provisionedBin, "qmd");
    env.writeFakeBin(env.provisionedBin, "squeezr");

    await initCommand({ logger, flags: initFlags });

    expect(existsSync(path.join(env.installDir, "qmd"))).toBe(false);
    expect(existsSync(path.join(env.installDir, "squeezr"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("completes kj init and warns when the install folder is a file", async () => {
    const env = setupInitSandbox({ provisioned: true });
    const blocker = path.join(sandboxRoot, "MARKER_BLOCKER_HU6191");
    writeFileSync(blocker, "MARKER_BLOCKER_HU6191\n");
    process.env.KJ_INSTALL_DIR = blocker;
    await initCommand({ logger, flags: initFlags });
    expect(existsSync(path.join(env.provisionedBin, "squeezr"))).toBe(true);
    expect(existsSync(path.join(env.provisionedBin, "qmd"))).toBe(true);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("Karajan is set up"));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(path.join(blocker, "squeezr")));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(path.join(blocker, "qmd")));
  });
});
