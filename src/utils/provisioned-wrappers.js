// HU-6167: install.sh / install.ps1 provision their own Node into ~/.karajan/node
// and put wrappers for kj's commands in the install folder, which is on the
// user's PATH. A global npm install run by kj with that Node (claude, codex)
// lands in ~/.karajan/node only, off every normal shell's PATH: this module
// gives those commands the same wrapper. It never overwrites a file already
// in the install folder, and writes nothing on a machine with the user's own Node.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const isWindows = () => process.platform === "win32";
const commandFile = (bin) => (isWindows() ? `${bin}.cmd` : bin);

/** The folder where the provisioned Node keeps its global commands. */
export function provisionedNodeBin() {
  const home = path.join(os.homedir(), ".karajan", "node");
  return isWindows() ? home : path.join(home, "bin");
}

/**
 * The PATH's folders but the provisioned Node's: kj has that one only because the wrapper it
 * runs from puts it there, so these are the folders a normal login shell searches.
 */
export function shellPathDirs() {
  const nodeBin = path.resolve(provisionedNodeBin());
  return (process.env.PATH ?? "").split(path.delimiter).filter((dir) => dir && path.resolve(dir) !== nodeBin);
}

// A wrapper is three lines: a bigger kj on the PATH (the standalone binary) is never read whole.
const WRAPPER_MAX_BYTES = 4096;

const runsProvisionedKj = (file, provisionedKj) => {
  try {
    return statSync(file).size <= WRAPPER_MAX_BYTES && readFileSync(file, "utf8").includes(provisionedKj);
  } catch {
    return false;
  }
};

/** The folder holding the kj wrapper install.sh / install.ps1 wrote, on the PATH kj runs with. */
function installedKjDir() {
  const provisionedKj = path.join(provisionedNodeBin(), commandFile("kj"));
  return shellPathDirs()
    .filter((dir) => path.isAbsolute(dir))
    .find((dir) => runsProvisionedKj(path.join(dir, commandFile("kj")), provisionedKj));
}

function defaultInstallDir() {
  if (isWindows()) return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "Karajan");
  return path.join(os.homedir(), ".local", "bin");
}

/**
 * The folder install.sh / install.ps1 put on the PATH: KJ_INSTALL_DIR; else, as that variable
 * is gone once the installer ends, the folder holding their kj wrapper; else their default.
 */
export function wrapperInstallDir() {
  if (process.env.KJ_INSTALL_DIR) return process.env.KJ_INSTALL_DIR;
  return installedKjDir() ?? defaultInstallDir();
}

// The paths reach the wrappers as literal values: a `$`, backtick or quote in a home folder
// is never run as shell code, and a `%` in one is never expanded by cmd.
const shellQuote = (value) => `'${value.replaceAll("'", String.raw`'\''`)}'`;
const cmdLiteral = (value) => value.replaceAll("%", "%%");

const posixWrapper = (nodeBin, target) => `#!/bin/sh\nexport PATH=${shellQuote(nodeBin)}:"$PATH"\nexec ${shellQuote(target)} "$@"\n`;
const cmdWrapper = (nodeBin, target) => `@echo off\r\nset "PATH=${cmdLiteral(nodeBin)};%PATH%"\r\n"${cmdLiteral(target)}" %*\r\n`;

/**
 * Create the wrapper in one exclusive step: whatever already is at its path, a dangling link
 * included, makes it fail with EEXIST and is kept as it was. Returns whether it was created.
 */
function createWrapper(file, body) {
  try {
    writeFileSync(file, body, { mode: 0o755, flag: "wx" });
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
}

/** Write one wrapper; returns what happened to it. */
function linkOne(bin, nodeBin, installDir) {
  const target = path.join(nodeBin, commandFile(bin));
  if (!existsSync(target)) return { bin, action: "not-provisioned" };
  const wrapper = path.join(installDir, commandFile(bin));
  mkdirSync(installDir, { recursive: true });
  const body = isWindows() ? cmdWrapper(nodeBin, target) : posixWrapper(nodeBin, target);
  return { bin, action: createWrapper(wrapper, body) ? "linked" : "kept", path: wrapper };
}

/**
 * Put a wrapper in the install folder for each bin the provisioned Node holds.
 * @param {string[]} bins
 * @param {{ logger?: { info?: Function } }} [opts]
 * @returns {Array<{ bin: string, action: "linked"|"kept"|"not-provisioned", path?: string }>}
 */
export function linkProvisionedBins(bins, { logger } = {}) {
  const nodeBin = provisionedNodeBin();
  if (!existsSync(nodeBin)) return [];
  const installDir = wrapperInstallDir();
  return bins.map((bin) => {
    const result = linkOne(bin, nodeBin, installDir);
    if (result.action === "linked") logger?.info?.(`✓ ${bin}: on the PATH at ${result.path}`);
    return result;
  });
}
