import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const cache = new Map();

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const WIN_DIR_EXTENSIONS = [".cmd", ".exe", ".bat", ".com"];

const isWin = () => process.platform === "win32";

function searchDirs(win) {
  return win
    ? [
      path.join(os.homedir(), "AppData", "Roaming", "npm"),
      path.join(os.homedir(), "AppData", "Local", "npm"),
      path.join(os.homedir(), ".opencode", "bin"),
    ]
    : [
      "/opt/node/bin",
      path.join(os.homedir(), ".npm-global", "bin"),
      "/usr/local/bin",
      path.join(os.homedir(), ".local", "bin"),
      path.join(os.homedir(), ".opencode", "bin"),
    ];
}

/** Executable extensions on Windows per PATHEXT, lower-cased. */
function windowsExecutableExtensions() {
  const pathext = process.env.PATHEXT || DEFAULT_PATHEXT;
  return new Set(pathext.split(";").map(ext => ext.trim().toLowerCase()).filter(Boolean));
}

/**
 * Pick the first usable line of `which`/`where` output. On Windows `where`
 * also lists the extensionless sh shim npm installs next to the .cmd, which
 * Windows cannot run: only lines with a PATHEXT extension qualify.
 */
function pickResolvedLine(output, win) {
  const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!win) return lines[0];
  const executable = windowsExecutableExtensions();
  return lines.find(line => executable.has(path.win32.extname(line).toLowerCase()));
}

function getNvmDirs() {
  const nvmDir = process.env.NVM_DIR || path.join(os.homedir(), ".nvm");
  const versionsDir = path.join(nvmDir, "versions", "node");
  try {
    return readdirSync(versionsDir).map(v => path.join(versionsDir, v, "bin"));
  } catch { /* nvm versions dir may not exist */
    return [];
  }
}

export function resolveBin(name) {
  if (cache.has(name)) return cache.get(name);
  const win = isWin();

  // 1. Try system PATH via `which` (Unix) or `where` (Windows)
  try {
    const whichCmd = win ? "where" : "which";
    const resolved = pickResolvedLine(execFileSync(whichCmd, [name], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["pipe", "pipe", "pipe"],
    }), win);
    if (resolved) {
      cache.set(name, resolved);
      return resolved;
    }
  } catch {
    /* not in PATH */
  }

  // 2. Search known directories
  const dirs = [...searchDirs(win), ...getNvmDirs()];
  const extensions = win ? WIN_DIR_EXTENSIONS : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      if (existsSync(candidate)) {
        cache.set(name, candidate);
        return candidate;
      }
    }
  }

  // 3. Fallback: return name as-is (let execa try PATH)
  cache.set(name, name);
  return name;
}

export function clearBinCache() {
  cache.clear();
}
