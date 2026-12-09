// HU-5634: kj hu backend github or linear in a personal-mode clone must not touch .gitignore,
// and must say the shared board is a team file to turn on from a team clone; local keeps working.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { huCommand } from "../../src/commands/hu.js";
import { readBoardConfig } from "../../src/hu/board-config.js";

const dirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makePersonalClone({ gitignore = "node_modules/\n", board = null } = {}) {
  const repo = makeTempDir("kj-hu-backend-personal-");
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("remote", "add", "origin", "git@github.com:acme/app.git");
  const gitignorePath = join(repo, ".gitignore");
  if (gitignore !== null) {
    writeFileSync(gitignorePath, gitignore);
    git("add", ".gitignore");
    git("commit", "-q", "--no-verify", "-m", "chore: init");
  }
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  writeFileSync(join(repo, ".karajan", "kj.config.yml"), "harden:\n  personal: true\n");
  const excludePath = join(repo, git("rev-parse", "--git-path", "info/exclude").trim());
  writeFileSync(excludePath, ".karajan/\n");
  const boardPath = join(repo, ".karajan", "board.yml");
  if (board !== null) writeFileSync(boardPath, board);
  return { repo, git, gitignorePath, boardPath };
}

function makeIsolatedHome() {
  const home = makeTempDir("kj-home-");
  writeFileSync(join(home, "kj.config.yml"), "");
  return home;
}

function runKj(cwd, args, kjHome) {
  const env = { ...process.env, HOME: kjHome, KARAJAN_HOME: kjHome, KJ_NO_UPDATE_CHECK: "1" };
  return spawnSync(process.execPath, [resolve("bin/kj.js"), ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe("kj hu backend in personal mode (HU-5634)", () => {
  it.each([
    ["github", ["github"], {}],
    ["linear", ["linear"], { team: "TRI" }],
  ])("refuses %s, leaves existing .gitignore untouched, and says the shared board is a team file to turn on from a team clone", async (_name, args, flags) => {
    const { repo, git, gitignorePath, boardPath } = makePersonalClone({ gitignore: "node_modules/\n" });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = await huCommand({ config: { projectDir: repo }, action: "backend", args, flags }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/shared board.*team file/i);
    expect(err.message).toMatch(/turn.*on.*team clone/i);
    expect(readFileSync(gitignorePath, "utf8")).toBe("node_modules/\n");
    expect(existsSync(boardPath)).toBe(false);
    expect(await readBoardConfig(repo)).toEqual({ backend: "local" });
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it.each([
    ["github", ["github"], {}],
    ["linear", ["linear"], { team: "TRI" }],
  ])("refuses %s without creating .gitignore when the repo has none", async (_name, args, flags) => {
    const { repo, git, gitignorePath, boardPath } = makePersonalClone({ gitignore: null });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = await huCommand({ config: { projectDir: repo }, action: "backend", args, flags }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/shared board.*team file/i);
    expect(err.message).toMatch(/turn.*on.*team clone/i);
    expect(existsSync(gitignorePath)).toBe(false);
    expect(existsSync(boardPath)).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it.each([
    ["github", ["github"], {}],
    ["linear", ["linear"], { team: "TRI" }],
  ])("refuses %s without rewriting a .gitignore that already contains .karajan/", async (_name, args, flags) => {
    const { repo, git, gitignorePath, boardPath } = makePersonalClone({ gitignore: ".karajan/\n" });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = await huCommand({ config: { projectDir: repo }, action: "backend", args, flags }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/shared board.*team file/i);
    expect(err.message).toMatch(/turn.*on.*team clone/i);
    expect(readFileSync(gitignorePath, "utf8")).toBe(".karajan/\n");
    expect(existsSync(boardPath)).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("keeps kj hu backend local working in personal mode without touching an existing .gitignore", async () => {
    const { repo, git, gitignorePath } = makePersonalClone({
      gitignore: "node_modules/\n",
      board: "backend: github\nrepo: acme/app\n",
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await huCommand({ config: { projectDir: repo }, action: "backend", args: ["local"] });
    expect(r.backend).toBe("local");
    expect(r.gitignoreChanged ?? false).toBe(false);
    expect(await readBoardConfig(repo)).toEqual({ backend: "local" });
    expect(readFileSync(gitignorePath, "utf8")).toBe("node_modules/\n");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("keeps kj hu backend local working in personal mode without creating .gitignore when none exists", async () => {
    const { repo, git, gitignorePath } = makePersonalClone({ gitignore: null });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await huCommand({ config: { projectDir: repo }, action: "backend", args: ["local"] });
    expect(r.backend).toBe("local");
    expect(r.gitignoreChanged ?? false).toBe(false);
    expect(await readBoardConfig(repo)).toEqual({ backend: "local" });
    expect(existsSync(gitignorePath)).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it.each([
    ["github", ["hu", "backend", "github"]],
    ["linear", ["hu", "backend", "linear"]],
  ])("CLI kj hu backend %s leaves .gitignore untouched and says the shared board is a team file to turn on from a team clone", (_name, cliArgs) => {
    const { repo, git, gitignorePath, boardPath } = makePersonalClone({ gitignore: "node_modules/\n" });
    const res = runKj(repo, cliArgs, makeIsolatedHome());
    const output = `${res.stdout}\n${res.stderr}`;
    expect(res.status).not.toBe(0);
    expect(output).toMatch(/shared board.*team file/i);
    expect(output).toMatch(/turn.*on.*team clone/i);
    expect(readFileSync(gitignorePath, "utf8")).toBe("node_modules/\n");
    expect(existsSync(boardPath)).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("CLI kj hu backend local succeeds in personal mode and leaves .gitignore untouched", async () => {
    const { repo, git, gitignorePath } = makePersonalClone({ gitignore: "node_modules/\n" });
    const res = runKj(repo, ["hu", "backend", "local"], makeIsolatedHome());
    expect(res.status).toBe(0);
    expect(readFileSync(gitignorePath, "utf8")).toBe("node_modules/\n");
    expect(await readBoardConfig(repo)).toEqual({ backend: "local" });
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});
