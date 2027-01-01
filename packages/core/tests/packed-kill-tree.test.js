import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(core, "../..");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code !== "EPERM") throw error;
  }
  if (process.platform !== "linux" || !existsSync("/proc/self/stat")) return true;
  try {
    return !/^[ZX]/.test(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1));
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};

const pidsFrom = (file) => existsSync(file)
  ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(Number)
  : [];

const cleanup = (dir, pidFile) => {
  try {
    for (const pid of pidsFrom(pidFile)) {
      try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const treeScript = `
const { spawn } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const [file, depth] = process.argv.slice(1);
appendFileSync(file, process.pid + '\\n');
if (+depth > 0) spawn(process.execPath, ['-e', process.argv[3], file, String(+depth - 1), process.argv[3]], { stdio: 'inherit' });
setInterval(() => {}, 1000);
`;

describe("packed karajan-core release (HU-6421)", () => {
  it("has a version of at least 1.7.2 matching the root lockfile", () => {
    const version = json(join(core, "package.json")).version;
    const parts = version.split(".").map(Number);
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(parts[0] > 1 || (parts[0] === 1 && (parts[1] > 7 || (parts[1] === 7 && parts[2] >= 2)))).toBe(true);
    expect(json(join(root, "package-lock.json")).packages["packages/core"].version).toBe(version);
  });

  it("packs the repository files and kills all three installed-package processes at the time limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-packed-tree-"));
    const pidFile = join(dir, "pids");
    try {
      const version = json(join(core, "package.json")).version;
      const packed = JSON.parse(execFileSync(npm, ["pack", "--json", "--pack-destination", dir], { cwd: core, encoding: "utf8" }))[0];
      expect(packed.filename).toBe(`karajan-core-${version}.tgz`);
      const tarball = join(dir, packed.filename);
      const listed = packed.files.map((file) => file.path);
      expect(listed).toContain("src/kill-tree.js");
      expect(listed).toContain("src/process.js");
      for (const file of ["src/kill-tree.js", "src/process.js"]) {
        expect(execFileSync("tar", ["-xOf", tarball, `package/${file}`])).toEqual(readFileSync(join(core, file)));
      }
      writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
      execFileSync(npm, ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", tarball], { cwd: dir, stdio: "pipe" });
      symlinkSync(join(root, "node_modules/execa"), join(dir, "node_modules/execa"), "junction");
      const installedRequire = createRequire(join(dir, "package.json"));
      const { runCommand } = await import(pathToFileURL(installedRequire.resolve("karajan-core/process")).href);
      const result = await runCommand(process.execPath, ["-e", treeScript, pidFile, "2", treeScript], { timeout: 1500, cwd: dir });
      const pids = pidsFrom(pidFile);
      expect(result.timedOut).toBe(true);
      expect(pids).toHaveLength(3);
      expect(new Set(pids).size).toBe(3);
      expect(pids.filter(alive)).toEqual([]);
    } finally {
      cleanup(dir, pidFile);
    }
  }, 30000);
});
