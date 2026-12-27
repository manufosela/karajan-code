// HU-6191: tools kj installs with npm on the provisioned Node (qmd, squeezr,
// lighthouse, alongside claude and codex) must get PATH wrappers in the
// install folder, without overwriting existing files or writing on user Node.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  checkBinary: vi.fn(async () => ({ ok: false })),
}));

import { installToolsCommand } from "../src/commands/install-tools.js";
import { checkBinary } from "../src/utils/agent-detect.js";
import { clearBinCache } from "../src/agents/resolve-bin.js";
import { resetPackageManagerCache } from "../src/utils/install-hints.js";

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

describe("install-tools PATH wrappers for qmd, squeezr, lighthouse (HU-6191)", () => {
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
    checkBinary.mockImplementation(async () => ({ ok: false }));
    resetPackageManagerCache();
    clearBinCache();
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  function setupSandbox({ provisioned = true, preinstalled = [] } = {}) {
    sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "kj-hu6191-tools-"));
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
      `#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args[0] === "--version") { console.log("1.0.0"); process.exit(0); }\nconsole.log(JSON.stringify({ bin: "${name}", argv: args }));\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\n`,
      { mode: 0o755 },
    );
    for (const name of preinstalled) writeFakeBin(activeBin, name);

    const fakeNpm = `#!/bin/sh
set -eu
for arg in "$@"; do
  case "$arg" in
    --version) echo "10.0.0"; exit 0 ;;
    @tobilu/qmd) bin="qmd" ;;
    squeezr-ai) bin="squeezr" ;;
    lighthouse) bin="lighthouse" ;;
  esac
done
if [ -n "\${bin:-}" ]; then
  printf '#!/usr/bin/env node\\nconst args = process.argv.slice(2);\\nif (args[0] === "--version") { console.log("1.0.0"); process.exit(0); }\\nconsole.log(JSON.stringify({ bin: "%s", argv: args }));\\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\\n' "$bin" >"${activeBin}/$bin"
  chmod +x "${activeBin}/$bin"
fi
`;
    writeFileSync(path.join(activeBin, "npm"), fakeNpm, { mode: 0o755 });

    process.chdir(projectDir);
    process.env.HOME = home;
    delete process.env.KJ_INSTALL_DIR;
    delete process.env.NVM_DIR;
    process.env.PATH = `${activeBin}:${installDir}:${sysBin}`;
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

    return { home, installDir, provisionedBin, writeFakeBin, runInNormalShell };
  }

  it.skipIf(process.platform === "win32")("makes qmd, squeezr and lighthouse runnable from a normal shell after kj install-tools", async () => {
    const env = setupSandbox({ provisioned: true });
    const { results, exitCode } = await installToolsCommand({ only: "qmd,squeezr,lighthouse", yes: true, logger });

    expect(exitCode).toBe(0);
    expect(results.map((r) => r.action)).toEqual(["installed", "installed", "installed"]);

    for (const cmd of ["qmd", "squeezr", "lighthouse"]) {
      const res = env.runInNormalShell(cmd, ["MARKER_ARG_HU6191", "with space"], { MARKER_EXIT_CODE: "4" });
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(4);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6191", "with space"] });
    }
  });

  it.skipIf(process.platform === "win32")("never overwrites an existing file in installDir and wraps tools already on the provisioned Node", async () => {
    const env = setupSandbox({ provisioned: true, preinstalled: ["squeezr", "lighthouse"] });
    const userQmd = path.join(env.installDir, "qmd");
    writeFileSync(userQmd, "#!/bin/sh\necho MARKER_USER_QMD_HU6191\n", { mode: 0o755 });

    const { exitCode } = await installToolsCommand({ only: "qmd,squeezr,lighthouse", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(readFileSync(userQmd, "utf8")).toContain("MARKER_USER_QMD_HU6191");

    for (const cmd of ["squeezr", "lighthouse"]) {
      const res = env.runInNormalShell(cmd, ["MARKER_ARG_HU6191"]);
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6191"] });
    }
  });

  it.skipIf(process.platform === "win32")("writes no wrappers when kj runs on the user's own Node even if ~/.karajan/node holds stale tools", async () => {
    const env = setupSandbox({ provisioned: false });
    mkdirSync(env.provisionedBin, { recursive: true });
    for (const cmd of ["node", "qmd", "squeezr", "lighthouse"]) {
      env.writeFakeBin(env.provisionedBin, cmd);
    }

    const { results, exitCode } = await installToolsCommand({ only: "qmd,squeezr,lighthouse", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(results.map((r) => r.action)).toEqual(["installed", "installed", "installed"]);
    for (const cmd of ["qmd", "squeezr", "lighthouse"]) {
      expect(existsSync(path.join(env.installDir, cmd))).toBe(false);
    }
  });

  it.skipIf(process.platform === "win32")("completes kj install-tools and warns when the install folder is a file", async () => {
    const env = setupSandbox({ provisioned: true });
    const blocker = path.join(sandboxRoot, "MARKER_BLOCKER_HU6191");
    writeFileSync(blocker, "MARKER_BLOCKER_HU6191\n");
    process.env.KJ_INSTALL_DIR = blocker;
    const { results, exitCode } = await installToolsCommand({ only: "qmd,squeezr,lighthouse", yes: true, logger });
    expect(exitCode).toBe(0);
    expect(results.map((r) => r.action)).toEqual(["installed", "installed", "installed"]);
    for (const cmd of ["qmd", "squeezr", "lighthouse"]) {
      expect(existsSync(path.join(env.provisionedBin, cmd))).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(path.join(blocker, cmd)));
    }
  });
});
