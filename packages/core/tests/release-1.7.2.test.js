import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(core, "../..");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
};

describe("karajan-core 1.7.2 release", () => {
  it("sets only the core release version while retaining the root dependency range", () => {
    const manifest = json(join(core, "package.json"));
    const rootManifest = json(join(root, "package.json"));
    const lock = json(join(root, "package-lock.json"));
    expect(manifest.version).toBe("1.7.2");
    expect(lock.packages["packages/core"].version).toBe("1.7.2");
    expect(rootManifest.dependencies["karajan-core"]).toBe("^1.7.1");
    expect(lock.packages[""].dependencies["karajan-core"]).toBe("^1.7.1");
  });

  it("packs the repository files and kills all three installed-package processes on timeout", () => {
    const dir = mkdtempSync(join(tmpdir(), "karajan-core-release-"));
    const pids = [];
    try {
      const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", dir], { cwd: core, encoding: "utf8" }))[0];
      expect(packed.filename).toBe("karajan-core-1.7.2.tgz");
      const tarball = join(dir, packed.filename);
      for (const file of ["src/kill-tree.js", "src/process.js"]) {
        expect(execFileSync("tar", ["-xOf", tarball, `package/${file}`], { encoding: "utf8" })).toBe(readFileSync(join(core, file), "utf8"));
      }
      writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
      execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", tarball], { cwd: dir, stdio: "pipe" });
      symlinkSync(resolve(root, "node_modules/execa"), join(dir, "node_modules/execa"), "dir");
      const runner = `import { runCommand } from 'karajan-core/process';
const grandchild = 'setInterval(() => {}, 1000)';
const child = "const { spawn } = require('node:child_process'); const p = spawn(process.execPath, ['-e', " + JSON.stringify(grandchild) + "]); console.log(process.pid, p.pid); setInterval(() => {}, 1000)";
const command = "const { spawn } = require('node:child_process'); const p = spawn(process.execPath, ['-e', " + JSON.stringify(child) + "], { stdio: ['ignore', 'inherit', 'inherit'] }); console.log(process.pid); setInterval(() => {}, 1000)";
const result = await runCommand(process.execPath, ['-e', command], { timeout: 1000 });
console.log(JSON.stringify(result));`;
      writeFileSync(join(dir, "runner.mjs"), runner);
      const result = JSON.parse(execFileSync(process.execPath, ["runner.mjs"], { cwd: dir, encoding: "utf8", timeout: 10000 }).trim());
      pids.push(...result.stdout.trim().split(/\s+/).map(Number));
      expect(result.timedOut).toBe(true);
      expect(pids).toHaveLength(3);
      expect(pids.every((pid) => Number.isInteger(pid) && pid > 0 && !alive(pid))).toBe(true);
    } finally {
      for (const pid of pids) if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
