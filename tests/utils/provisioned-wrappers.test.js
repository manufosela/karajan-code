// HU-6167: wrappers for commands installed inside the provisioned ~/.karajan/node
// so kj-hook, claude and codex are reachable from a normal login shell without
// overwriting user-owned binaries or touching machines with a system Node.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isExecutableFile,
  linkProvisionedBins,
  linkWhenProvisioned,
  provisionedNodeBin,
  runsOnProvisionedNode,
  shellPathDirs,
  wrapperInstallDir,
} from "../../src/utils/provisioned-wrappers.js";

const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

function findHostBin(name) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

describe("provisioned-wrappers (HU-6167)", () => {
  let prevHome;
  let prevUserProfile;
  let prevHomeDrive;
  let prevHomePath;
  let prevInstallDir;
  let prevLocalAppData;
  let prevPath;
  let sandboxRoot;
  let fakeHome;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevUserProfile = process.env.USERPROFILE;
    prevHomeDrive = process.env.HOMEDRIVE;
    prevHomePath = process.env.HOMEPATH;
    prevInstallDir = process.env.KJ_INSTALL_DIR;
    prevLocalAppData = process.env.LOCALAPPDATA;
    prevPath = process.env.PATH;
    sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "kj-prov-wrappers-"));
    fakeHome = path.join(sandboxRoot, "home");
    mkdirSync(fakeHome, { recursive: true });
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    delete process.env.HOMEDRIVE;
    delete process.env.HOMEPATH;
    delete process.env.KJ_INSTALL_DIR;
    delete process.env.LOCALAPPDATA;
    vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevHomeDrive === undefined) delete process.env.HOMEDRIVE;
    else process.env.HOMEDRIVE = prevHomeDrive;
    if (prevHomePath === undefined) delete process.env.HOMEPATH;
    else process.env.HOMEPATH = prevHomePath;
    if (prevInstallDir === undefined) delete process.env.KJ_INSTALL_DIR;
    else process.env.KJ_INSTALL_DIR = prevInstallDir;
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  function setupProvisionedBins(bins) {
    const nodeBin = provisionedNodeBin();
    mkdirSync(nodeBin, { recursive: true });
    for (const bin of bins) {
      writeFileSync(path.join(nodeBin, bin), "#!/bin/sh\necho provisioned\n", { mode: 0o755 });
    }
    return nodeBin;
  }

  function writeKjWrapper(dir, target) {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "kj");
    writeFileSync(file, `#!/bin/sh\nexec '${target}' "$@"\n`, { mode: 0o755 });
    return file;
  }

  describe("provisionedNodeBin", () => {
    it("points at ~/.karajan/node/bin on POSIX platforms", () => {
      setPlatform("linux");
      expect(provisionedNodeBin()).toBe(path.join(fakeHome, ".karajan", "node", "bin"));

      setPlatform("darwin");
      expect(provisionedNodeBin()).toBe(path.join(fakeHome, ".karajan", "node", "bin"));
    });

    it("points at ~/.karajan/node on Windows (win32)", () => {
      setPlatform("win32");
      expect(provisionedNodeBin()).toBe(path.join(fakeHome, ".karajan", "node"));
    });
  });

  describe("wrapperInstallDir", () => {
    it("defaults to ~/.local/bin on POSIX and honours KJ_INSTALL_DIR", () => {
      setPlatform("linux");
      expect(wrapperInstallDir()).toBe(path.join(fakeHome, ".local", "bin"));

      const customDir = path.join(sandboxRoot, "custom-bin");
      process.env.KJ_INSTALL_DIR = customDir;
      expect(wrapperInstallDir()).toBe(customDir);
    });

    it("uses LOCALAPPDATA/Karajan or AppData/Local/Karajan on Windows, unless KJ_INSTALL_DIR is set", () => {
      setPlatform("win32");
      expect(wrapperInstallDir()).toBe(path.join(fakeHome, "AppData", "Local", "Karajan"));

      const localAppData = path.join(sandboxRoot, "local-app-data");
      process.env.LOCALAPPDATA = localAppData;
      expect(wrapperInstallDir()).toBe(path.join(localAppData, "Karajan"));

      const customDir = path.join(sandboxRoot, "win-custom");
      process.env.KJ_INSTALL_DIR = customDir;
      expect(wrapperInstallDir()).toBe(customDir);
    });
  });

  describe("shellPathDirs", () => {
    it("returns PATH folders without the provisioned Node bin folder", () => {
      setPlatform("linux");
      const nodeBin = provisionedNodeBin();
      const dirA = path.join(sandboxRoot, "bin-a");
      const dirB = path.join(sandboxRoot, "bin-b");
      process.env.PATH = [dirA, nodeBin, `${nodeBin}${path.sep}`, "", dirB].join(path.delimiter);

      expect(shellPathDirs()).toEqual([dirA, dirB]);
    });

    it("returns an empty list when PATH is unset or empty", () => {
      setPlatform("linux");
      delete process.env.PATH;
      expect(shellPathDirs()).toEqual([]);

      process.env.PATH = "";
      expect(shellPathDirs()).toEqual([]);
    });
  });

  describe("isExecutableFile", () => {
    it("returns true for an executable regular file and false for directories or missing paths", () => {
      const execFile = path.join(sandboxRoot, "runnable");
      const dirPath = path.join(sandboxRoot, "sub-dir");

      writeFileSync(execFile, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      mkdirSync(dirPath, { mode: 0o755 });

      expect(isExecutableFile(execFile)).toBe(true);
      expect(isExecutableFile(dirPath)).toBe(false);
      expect(isExecutableFile(path.join(sandboxRoot, "does-not-exist"))).toBe(false);
    });

    it.skipIf(process.platform === "win32")("rejects non-executable files and dangling symlinks while following valid symlinks", () => {
      const execFile = path.join(sandboxRoot, "runnable");
      const plainFile = path.join(sandboxRoot, "plain");
      const execLink = path.join(sandboxRoot, "runnable-link");
      const danglingLink = path.join(sandboxRoot, "dangling-link");

      writeFileSync(execFile, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      writeFileSync(plainFile, "MARKER_PLAIN_HU6167\n", { mode: 0o644 });
      symlinkSync(execFile, execLink);
      symlinkSync(path.join(sandboxRoot, "missing-target"), danglingLink);

      expect(isExecutableFile(execLink)).toBe(true);
      expect(isExecutableFile(plainFile)).toBe(false);
      expect(isExecutableFile(danglingLink)).toBe(false);
    });
  });

  describe("runsOnProvisionedNode", () => {
    it("returns true when the first node on PATH is in the provisioned Node folder", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node"]);
      const userBin = path.join(sandboxRoot, "user-node", "bin");
      mkdirSync(userBin, { recursive: true });
      writeFileSync(path.join(userBin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      process.env.PATH = [`${nodeBin}${path.sep}`, userBin].join(path.delimiter);

      expect(runsOnProvisionedNode()).toBe(true);
    });

    it("returns false when the user's own node comes first on PATH even if provisioned Node exists", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node"]);
      const userBin = path.join(sandboxRoot, "user-node", "bin");
      mkdirSync(userBin, { recursive: true });
      writeFileSync(path.join(userBin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      process.env.PATH = [userBin, nodeBin].join(path.delimiter);

      expect(runsOnProvisionedNode()).toBe(false);
    });

    it.skipIf(process.platform === "win32")("ignores directories and non-executable node files earlier on PATH", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node"]);
      const decoysDir = path.join(sandboxRoot, "decoys");
      const nonExecDir = path.join(sandboxRoot, "non-exec");
      mkdirSync(path.join(decoysDir, "node"), { recursive: true });
      mkdirSync(nonExecDir, { recursive: true });
      writeFileSync(path.join(nonExecDir, "node"), "MARKER_NOT_EXEC_HU6167\n", { mode: 0o644 });
      process.env.PATH = ["", decoysDir, nonExecDir, nodeBin].join(path.delimiter);

      expect(runsOnProvisionedNode()).toBe(true);
    });

    it("returns false when PATH is unset, empty, or contains no node executable", () => {
      setPlatform("linux");
      setupProvisionedBins(["kj"]);
      delete process.env.PATH;
      expect(runsOnProvisionedNode()).toBe(false);

      process.env.PATH = "";
      expect(runsOnProvisionedNode()).toBe(false);

      process.env.PATH = provisionedNodeBin();
      expect(runsOnProvisionedNode()).toBe(false);
    });

    it("looks up node.exe in ~/.karajan/node on Windows (win32)", () => {
      setPlatform("win32");
      const nodeHome = provisionedNodeBin();
      mkdirSync(nodeHome, { recursive: true });
      writeFileSync(path.join(nodeHome, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      process.env.PATH = nodeHome;
      expect(runsOnProvisionedNode()).toBe(false);

      writeFileSync(path.join(nodeHome, "node.exe"), "MARKER_WIN_NODE_HU6167\n", { mode: 0o755 });
      expect(runsOnProvisionedNode()).toBe(true);

      const userNode = path.join(sandboxRoot, "win-user-node");
      mkdirSync(userNode, { recursive: true });
      writeFileSync(path.join(userNode, "node.exe"), "MARKER_WIN_USER_NODE_HU6167\n", { mode: 0o755 });
      process.env.PATH = `${userNode}${path.delimiter}${nodeHome}`;
      expect(runsOnProvisionedNode()).toBe(false);
    });
  });

  describe("linkProvisionedBins", () => {
    it("returns an empty list and creates nothing when no provisioned Node exists", () => {
      setPlatform("linux");
      const customInstall = path.join(sandboxRoot, "missing-install-dir");
      process.env.KJ_INSTALL_DIR = customInstall;

      const results = linkProvisionedBins(["claude", "codex"]);
      expect(results).toEqual([]);
      expect(existsSync(customInstall)).toBe(false);
    });

    it.skipIf(process.platform === "win32")("creates executable POSIX wrappers that put provisionedNodeBin on PATH and forward args", () => {
      setPlatform("linux");
      const nodeBin = provisionedNodeBin();
      const installDir = path.join(sandboxRoot, "install-bin");
      process.env.KJ_INSTALL_DIR = installDir;
      mkdirSync(nodeBin, { recursive: true });
      symlinkSync(process.execPath, path.join(nodeBin, "node"));

      for (const cmd of ["claude", "codex"]) {
        writeFileSync(
          path.join(nodeBin, cmd),
          `#!/usr/bin/env node\nconsole.log(JSON.stringify({ bin: "${cmd}", argv: process.argv.slice(2) }));\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\n`,
          { mode: 0o755 },
        );
      }

      const info = vi.fn();
      const results = linkProvisionedBins(["claude", "codex", "missing-bin"], { logger: { info } });

      expect(results).toEqual([
        { bin: "claude", action: "linked", path: path.join(installDir, "claude") },
        { bin: "codex", action: "linked", path: path.join(installDir, "codex") },
        { bin: "missing-bin", action: "not-provisioned" },
      ]);
      expect(info).toHaveBeenCalledTimes(2);
      expect(info).toHaveBeenCalledWith(`✓ claude: on the PATH at ${path.join(installDir, "claude")}`);
      expect(info).toHaveBeenCalledWith(`✓ codex: on the PATH at ${path.join(installDir, "codex")}`);
      expect(existsSync(path.join(installDir, "missing-bin"))).toBe(false);

      const sysBin = path.join(sandboxRoot, "sys-bin");
      mkdirSync(sysBin, { recursive: true });
      for (const tool of ["sh", "env"]) {
        const real = findHostBin(tool);
        if (real) symlinkSync(real, path.join(sysBin, tool));
      }

      for (const cmd of ["claude", "codex"]) {
        const wrapperPath = path.join(installDir, cmd);
        expect(statSync(wrapperPath).mode & 0o111).toBeTruthy();
        const res = spawnSync(path.join(sysBin, "sh"), ["-c", `${cmd} "$@"`, "_", "MARKER_ARG_HU6167", "with space"], {
          env: { HOME: fakeHome, PATH: `${installDir}:${sysBin}`, MARKER_EXIT_CODE: "5" },
          encoding: "utf8",
        });
        expect(res.status, `${cmd}: ${res.stderr}`).toBe(5);
        expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, argv: ["MARKER_ARG_HU6167", "with space"] });
      }
    });

    it("never overwrites an existing file in the wrapper install folder and works without logger", () => {
      setPlatform("linux");
      const nodeBin = provisionedNodeBin();
      const installDir = wrapperInstallDir();
      mkdirSync(nodeBin, { recursive: true });
      mkdirSync(installDir, { recursive: true });

      writeFileSync(path.join(nodeBin, "claude"), "#!/bin/sh\necho provisioned\n", { mode: 0o755 });
      writeFileSync(path.join(nodeBin, "codex"), "#!/bin/sh\necho provisioned\n", { mode: 0o755 });

      const userClaude = path.join(installDir, "claude");
      writeFileSync(userClaude, "#!/bin/sh\necho MARKER_USER_WRAPPER_HU6167\n", { mode: 0o755 });

      const results = linkProvisionedBins(["claude", "codex"]);

      expect(results).toEqual([
        { bin: "claude", action: "kept", path: userClaude },
        { bin: "codex", action: "linked", path: path.join(installDir, "codex") },
      ]);
      expect(readFileSync(userClaude, "utf8")).toContain("MARKER_USER_WRAPPER_HU6167");
    });

    it.skipIf(process.platform === "win32")("keeps a dangling symbolic link in the install folder untouched without writing its target", () => {
      setPlatform("linux");
      const nodeBin = provisionedNodeBin();
      const installDir = wrapperInstallDir();
      mkdirSync(nodeBin, { recursive: true });
      mkdirSync(installDir, { recursive: true });

      writeFileSync(path.join(nodeBin, "claude"), "#!/bin/sh\necho provisioned\n", { mode: 0o755 });

      const danglingTarget = path.join(sandboxRoot, "missing-target-hu6167");
      const userClaude = path.join(installDir, "claude");
      symlinkSync(danglingTarget, userClaude);

      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "kept", path: userClaude }]);
      expect(lstatSync(userClaude).isSymbolicLink()).toBe(true);
      expect(readlinkSync(userClaude)).toBe(danglingTarget);
      expect(existsSync(danglingTarget)).toBe(false);
    });

    it("writes .cmd wrappers on Windows (win32) and respects existing .cmd files", () => {
      setPlatform("win32");
      const nodeHome = provisionedNodeBin();
      expect(nodeHome).toBe(path.join(fakeHome, ".karajan", "node"));
      const installDir = path.join(sandboxRoot, "win-install");
      process.env.KJ_INSTALL_DIR = installDir;
      mkdirSync(nodeHome, { recursive: true });
      mkdirSync(installDir, { recursive: true });

      const claudeTarget = path.join(nodeHome, "claude.cmd");
      const codexTarget = path.join(nodeHome, "codex.cmd");
      writeFileSync(claudeTarget, "@echo off\r\n");
      writeFileSync(codexTarget, "@echo off\r\n");
      writeFileSync(path.join(installDir, "codex.cmd"), "@echo MARKER_EXISTING_CMD_HU6167\r\n");

      const results = linkProvisionedBins(["claude", "codex", "absent"]);

      expect(results).toEqual([
        { bin: "claude", action: "linked", path: path.join(installDir, "claude.cmd") },
        { bin: "codex", action: "kept", path: path.join(installDir, "codex.cmd") },
        { bin: "absent", action: "not-provisioned" },
      ]);
      expect(readFileSync(path.join(installDir, "claude.cmd"), "utf8")).toBe(
        `@echo off\r\nset "PATH=${nodeHome};%PATH%"\r\n"${claudeTarget}" %*\r\n`,
      );
      expect(readFileSync(path.join(installDir, "codex.cmd"), "utf8")).toContain("MARKER_EXISTING_CMD_HU6167");
    });

    it("writes claude in the custom PATH folder holding the installer's kj wrapper when KJ_INSTALL_DIR is unset", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["kj", "claude"]);
      const customDir = path.join(sandboxRoot, "custom-install");
      writeKjWrapper(customDir, path.join(nodeBin, "kj"));
      process.env.PATH = [nodeBin, customDir].join(path.delimiter);

      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "linked", path: path.join(customDir, "claude") }]);
      expect(existsSync(path.join(customDir, "claude"))).toBe(true);
      expect(existsSync(path.join(fakeHome, ".local", "bin"))).toBe(false);
    });

    it("uses the default folder when no folder on PATH holds the installer's kj wrapper", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["kj", "claude"]);
      const otherDir = path.join(sandboxRoot, "other-bin");
      mkdirSync(otherDir, { recursive: true });
      process.env.PATH = [nodeBin, otherDir].join(path.delimiter);

      const defaultClaude = path.join(fakeHome, ".local", "bin", "claude");
      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "linked", path: defaultClaude }]);
      expect(existsSync(defaultClaude)).toBe(true);
      expect(existsSync(path.join(otherDir, "claude"))).toBe(false);
    });

    it("prefers KJ_INSTALL_DIR over a custom PATH folder holding the installer's kj wrapper", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["kj", "claude"]);
      const pathWrapperDir = path.join(sandboxRoot, "path-install");
      const envInstallDir = path.join(sandboxRoot, "env-install");
      writeKjWrapper(pathWrapperDir, path.join(nodeBin, "kj"));
      process.env.PATH = pathWrapperDir;
      process.env.KJ_INSTALL_DIR = envInstallDir;

      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "linked", path: path.join(envInstallDir, "claude") }]);
      expect(existsSync(path.join(envInstallDir, "claude"))).toBe(true);
      expect(existsSync(path.join(pathWrapperDir, "claude"))).toBe(false);
      expect(existsSync(path.join(fakeHome, ".local", "bin"))).toBe(false);
    });

    it("ignores a user-owned kj on PATH that does not wrap the provisioned Node", () => {
      setPlatform("linux");
      setupProvisionedBins(["kj", "claude"]);
      const userBin = path.join(sandboxRoot, "user-bin");
      writeKjWrapper(userBin, path.join(sandboxRoot, "MARKER_USER_OWN_KJ_HU6167"));
      process.env.PATH = userBin;

      const defaultClaude = path.join(fakeHome, ".local", "bin", "claude");
      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "linked", path: defaultClaude }]);
      expect(existsSync(defaultClaude)).toBe(true);
      expect(existsSync(path.join(userBin, "claude"))).toBe(false);
    });

    it("skips a user-owned kj earlier on PATH and picks the custom folder with the provisioned kj wrapper", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["kj", "claude"]);
      const userBin = path.join(sandboxRoot, "user-bin");
      const customDir = path.join(sandboxRoot, "custom-install");
      writeKjWrapper(userBin, path.join(sandboxRoot, "MARKER_USER_OWN_KJ_HU6167"));
      writeKjWrapper(customDir, path.join(nodeBin, "kj"));
      process.env.PATH = [userBin, customDir].join(path.delimiter);

      const results = linkProvisionedBins(["claude"]);

      expect(results).toEqual([{ bin: "claude", action: "linked", path: path.join(customDir, "claude") }]);
      expect(existsSync(path.join(userBin, "claude"))).toBe(false);
      expect(existsSync(path.join(customDir, "claude"))).toBe(true);
    });

    it("warns and returns failed when installDir is a file, continuing with other bins", () => {
      setPlatform("linux");
      setupProvisionedBins(["claude", "codex"]);
      const blocker = path.join(sandboxRoot, "MARKER_BLOCKER_HU6191");
      writeFileSync(blocker, "MARKER_BLOCKER_HU6191\n");
      process.env.KJ_INSTALL_DIR = blocker;
      const warn = vi.fn();
      const results = linkProvisionedBins(["claude", "missing-bin", "codex"], { logger: { warn } });
      expect(results).toEqual([
        expect.objectContaining({ bin: "claude", action: "failed" }),
        { bin: "missing-bin", action: "not-provisioned" },
        expect.objectContaining({ bin: "codex", action: "failed" }),
      ]);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toContain(path.join(blocker, "claude"));
      expect(warn.mock.calls[1][0]).toContain(path.join(blocker, "codex"));
    });

    it("keeps an existing wrapper without warning", () => {
      setPlatform("linux");
      setupProvisionedBins(["claude"]);
      const installDir = wrapperInstallDir();
      mkdirSync(installDir, { recursive: true });
      const userClaude = path.join(installDir, "claude");
      writeFileSync(userClaude, "MARKER_KEPT_HU6191\n", { mode: 0o755 });
      const warn = vi.fn();
      expect(linkProvisionedBins(["claude"], { logger: { info: vi.fn(), warn } })).toEqual([
        { bin: "claude", action: "kept", path: userClaude },
      ]);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe("linkWhenProvisioned (HU-6191)", () => {
    it("links provisioned bins and forwards logger when running on the provisioned Node", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node", "qmd", "squeezr", "lighthouse"]);
      const installDir = path.join(sandboxRoot, "install-bin");
      process.env.KJ_INSTALL_DIR = installDir;
      process.env.PATH = nodeBin;
      const info = vi.fn();

      const results = linkWhenProvisioned(["qmd", "squeezr", "lighthouse", "missing-bin"], { logger: { info } });

      expect(results).toEqual([
        { bin: "qmd", action: "linked", path: path.join(installDir, "qmd") },
        { bin: "squeezr", action: "linked", path: path.join(installDir, "squeezr") },
        { bin: "lighthouse", action: "linked", path: path.join(installDir, "lighthouse") },
        { bin: "missing-bin", action: "not-provisioned" },
      ]);
      expect(info).toHaveBeenCalledTimes(3);
      expect(existsSync(path.join(installDir, "qmd"))).toBe(true);
      expect(existsSync(path.join(installDir, "squeezr"))).toBe(true);
      expect(existsSync(path.join(installDir, "lighthouse"))).toBe(true);
      expect(existsSync(path.join(installDir, "missing-bin"))).toBe(false);
    });

    it("never replaces an existing file in installDir when running on the provisioned Node", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node", "qmd", "squeezr"]);
      const installDir = path.join(sandboxRoot, "install-bin");
      mkdirSync(installDir, { recursive: true });
      const existingQmd = path.join(installDir, "qmd");
      writeFileSync(existingQmd, "#!/bin/sh\necho MARKER_USER_QMD_HU6191\n", { mode: 0o755 });
      process.env.KJ_INSTALL_DIR = installDir;
      process.env.PATH = nodeBin;

      const results = linkWhenProvisioned(["qmd", "squeezr"]);

      expect(results).toEqual([
        { bin: "qmd", action: "kept", path: existingQmd },
        { bin: "squeezr", action: "linked", path: path.join(installDir, "squeezr") },
      ]);
      expect(readFileSync(existingQmd, "utf8")).toContain("MARKER_USER_QMD_HU6191");
    });

    it("writes no wrappers and returns an empty list when running on the user's own Node", () => {
      setPlatform("linux");
      const nodeBin = setupProvisionedBins(["node", "claude", "codex", "qmd", "squeezr", "lighthouse"]);
      const userBin = path.join(sandboxRoot, "user-node", "bin");
      mkdirSync(userBin, { recursive: true });
      writeFileSync(path.join(userBin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const installDir = path.join(sandboxRoot, "install-bin");
      process.env.KJ_INSTALL_DIR = installDir;
      process.env.PATH = [userBin, nodeBin].join(path.delimiter);
      const info = vi.fn();

      const results = linkWhenProvisioned(["claude", "codex", "qmd", "squeezr", "lighthouse"], { logger: { info } });

      expect(results).toEqual([]);
      expect(info).not.toHaveBeenCalled();
      expect(existsSync(installDir)).toBe(false);
    });

    it("writes no wrappers when PATH has no node executable", () => {
      setPlatform("linux");
      setupProvisionedBins(["qmd"]);
      const installDir = path.join(sandboxRoot, "install-bin");
      process.env.KJ_INSTALL_DIR = installDir;
      process.env.PATH = "";

      const results = linkWhenProvisioned(["qmd"]);

      expect(results).toEqual([]);
      expect(existsSync(installDir)).toBe(false);
    });

    it("respects win32 provisioned vs user Node detection for .cmd wrappers", () => {
      setPlatform("win32");
      const nodeHome = provisionedNodeBin();
      mkdirSync(nodeHome, { recursive: true });
      writeFileSync(path.join(nodeHome, "node.exe"), "MARKER_WIN_NODE_HU6191\n", { mode: 0o755 });
      writeFileSync(path.join(nodeHome, "qmd.cmd"), "@echo off\r\n");

      const installDir = path.join(sandboxRoot, "win-install");
      process.env.KJ_INSTALL_DIR = installDir;

      const userNode = path.join(sandboxRoot, "win-user-node");
      mkdirSync(userNode, { recursive: true });
      writeFileSync(path.join(userNode, "node.exe"), "MARKER_WIN_USER_NODE_HU6191\n", { mode: 0o755 });
      process.env.PATH = `${userNode}${path.delimiter}${nodeHome}`;
      expect(linkWhenProvisioned(["qmd"])).toEqual([]);
      expect(existsSync(path.join(installDir, "qmd.cmd"))).toBe(false);

      process.env.PATH = nodeHome;
      expect(linkWhenProvisioned(["qmd"])).toEqual([
        { bin: "qmd", action: "linked", path: path.join(installDir, "qmd.cmd") },
      ]);
      expect(existsSync(path.join(installDir, "qmd.cmd"))).toBe(true);
    });
  });
});
