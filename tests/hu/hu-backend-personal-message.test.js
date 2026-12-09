// HU-5634: what kj hu backend local says, and whether it writes at all, depends on whether the board file reaches the team.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { huCommand } from "../../src/commands/hu.js";
import { setBoardBackend } from "../../src/hu/board-config.js";

const switchToLocal = async (personal) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const setBackend = async () => ({ backend: "local", file: ".karajan/board.yml", gitignoreChanged: false, personal });
  await huCommand({ config: { projectDir: process.cwd() }, action: "backend", args: ["local"], deps: { setBackend } });
  return log.mock.calls.flat().join("\n");
};

const repos = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (repos.length > 0) rmSync(repos.pop(), { recursive: true, force: true });
});

// A clone with real git: personal mode is injected, so what decides is git's own answer about the board file.
function cloneWithKarajanDir() {
  const repo = mkdtempSync(join(tmpdir(), "kj-hu-personal-board-"));
  repos.push(repo);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  mkdirSync(join(repo, ".karajan"));
  return { repo, git, boardPath: join(repo, ".karajan", "board.yml") };
}

const TEAM_BOARD = "backend: github\nrepo: acme/app\n";
const localInPersonalMode = (repo) => setBoardBackend({ projectDir: repo, backend: "local", isPersonal: async () => true });

describe("kj hu backend local in personal mode writes only a board file git keeps in this clone (HU-5634)", () => {
  it("refuses to overwrite a board file the team tracks, even with .karajan/ in the local exclude", async () => {
    const { repo, git, boardPath } = cloneWithKarajanDir();
    writeFileSync(boardPath, TEAM_BOARD);
    git("add", "--", ".karajan/board.yml");
    git("commit", "-q", "--no-verify", "-m", "chore: team board");
    writeFileSync(join(repo, git("rev-parse", "--git-path", "info/exclude").trim()), ".karajan/\n");
    await expect(localInPersonalMode(repo)).rejects.toThrow(/\.karajan\/board\.yml is tracked, so it is the team's file/);
    expect(readFileSync(boardPath, "utf8")).toBe(TEAM_BOARD);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("refuses to write a board file git does not ignore, and says kj harden installs the local exclude", async () => {
    const { repo, git, boardPath } = cloneWithKarajanDir();
    await expect(localInPersonalMode(repo)).rejects.toThrow(/git does not ignore \.karajan\/board\.yml, so it would be committed.*kj harden.*\.git\/info\/exclude/);
    expect(existsSync(boardPath)).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});

describe("kj hu backend local message (HU-5634)", () => {
  it("does not ask for a PR in personal mode", async () => {
    const output = await switchToLocal(true);
    expect(output).toContain("personal mode, it stays in this clone");
    expect(output).not.toContain("in a PR");
  });

  it("asks for a PR in a team clone", async () => {
    expect(await switchToLocal(false)).toContain("commit .karajan/board.yml in a PR");
  });
});
