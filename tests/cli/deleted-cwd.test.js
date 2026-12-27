import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const KJ_BIN = path.join(ROOT, "bin", "kj.js");
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

let home;
let kjHome;

const childEnv = () => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, KARAJAN_HOME: kjHome, NO_COLOR: "1" };
  delete env.KJ_NO_UPDATE_CHECK;
  delete env.KJ_HOME;
  return env;
};

const runInDir = (cwd, args) =>
  spawnSync(process.execPath, [KJ_BIN, ...args], { cwd, encoding: "utf8", env: childEnv() });

const runFromDeletedCwd = (args) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-del-cwd-"));
  try {
    return spawnSync(
      "sh",
      ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "_", dir, process.execPath, KJ_BIN, ...args],
      { encoding: "utf8", env: childEnv() }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe.skipIf(process.platform === "win32")("kj when the terminal cwd was deleted (HU-6157)", () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-del-home-"));
    kjHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-del-kjhome-"));
    const now = Date.now();
    fs.writeFileSync(path.join(kjHome, "update-check.json"), JSON.stringify({ latest: "0.0.1", checkedAt: now }));
    fs.writeFileSync(path.join(kjHome, "node-reminder.json"), JSON.stringify({ shownAt: now }));
    fs.writeFileSync(path.join(kjHome, "models-notice.json"), JSON.stringify({ shownAt: now }));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(kjHome, { recursive: true, force: true });
  });

  it.each([
    [["--version"], PKG_VERSION],
    [["--help"], "Usage: kj"],
    [["agents", "list"], "coder"],
  ])("runs %j from a deleted cwd, exits 0, and prints one warning on stderr", (args, expectedStdout) => {
    const r = runFromDeletedCwd(args);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(expectedStdout);
    expect(r.stderr).not.toMatch(/uv_cwd|ENOENT|gh account not pinned|project migrations skipped|^\s+at\s/m);
    expect(r.stderr).toMatch(/(?:folder|directory).*(?:no longer exists|does not exist|deleted|was removed)/i);
    expect(r.stderr).toMatch(/\bcd\b|\bexisting\b|(?:change|switch|move|open|run|start)\b.*(?:folder|directory|one|exists)/i);
    expect(r.stderr.match(/no longer exists|does not exist|deleted|was removed/gi)).toHaveLength(1);
  });

  it.each([
    [["hu", "list"]],
    [["next", "--card", "HU-1"]],
  ])("fails %j from a deleted cwd with exit 1, plain reason once on stderr, and no uv_cwd", (args) => {
    const r = runFromDeletedCwd(args);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).not.toMatch(/uv_cwd|ENOENT|gh account not pinned|project migrations skipped|^\s+at\s/m);
    expect(r.stderr).toMatch(/(?:folder|directory).*(?:no longer exists|does not exist|deleted|was removed)/i);
    expect(r.stderr.match(/no longer exists|does not exist|deleted|was removed/gi)).toHaveLength(1);
  });

  it("ends with its own result and exit code when a command deletes the folder it runs from", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-del-wt-"));
    try {
      const git = (args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
      git(["init", "-b", "main"]);
      git(["config", "user.email", "t@example.com"]);
      git(["config", "user.name", "Tester"]);
      git(["commit", "--allow-empty", "-m", "init"]);
      const laneDir = path.join(repo, ".kj", "worktrees", "lane-a");
      git(["worktree", "add", "-b", "feat/lane-a", laneDir]);
      const r = runInDir(laneDir, ["worktree", "done", "lane-a"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('lane "lane-a" removed');
      expect(r.stderr).not.toMatch(/uv_cwd|ENOENT|no longer exists|^\s+at\s/m);
      expect(fs.existsSync(laneDir)).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it.each([
    [["--version"], PKG_VERSION],
    [["hu", "list"], "no HUs yet"],
  ])("preserves normal output and gives no warning for %j when the cwd exists", (args, expectedStdout) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-ok-cwd-"));
    try {
      const r = runInDir(dir, args);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(expectedStdout);
      expect(r.stderr).toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
