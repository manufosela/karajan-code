// HU-5403: team-repo detection against real temporary git repos.
import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isTeamRepo, teamAdoptions } from "../../src/utils/team-repo.js";

const dirs = [];

const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kj-team-repo-"));
  dirs.push(dir);
  return dir;
};

const git = (cwd, args) => execFileSync("git", args, { cwd, stdio: "ignore" });

const writeFile = (root, rel) => {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "x\n");
};

const repoWith = (committed, untracked = []) => {
  const dir = tempDir();
  git(dir, ["init", "-q", "-b", "main"]);
  committed.forEach((rel) => writeFile(dir, rel));
  if (committed.length) {
    git(dir, ["add", "--", ...committed]);
    git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--no-verify", "-m", "init"]);
  }
  untracked.forEach((rel) => writeFile(dir, rel));
  return dir;
};

afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe("isTeamRepo", () => {
  it("is false for a folder that is not a git repo", () => {
    const dir = tempDir();
    expect(isTeamRepo(dir)).toBe(false);
    expect(teamAdoptions(dir)).toEqual([]);
  });

  it("is false when policy.yml is written but not committed", () => {
    expect(isTeamRepo(repoWith([], [".karajan/policy.yml"]))).toBe(false);
  });

  it("is true when review-gate is committed", () => {
    expect(isTeamRepo(repoWith([".karajan/review-gate"]))).toBe(true);
  });

  it("is true when policy.yml is committed, also from a subdirectory", () => {
    const dir = repoWith([".karajan/policy.yml", "src/a.js"]);
    expect(isTeamRepo(dir)).toBe(true);
    expect(isTeamRepo(path.join(dir, "src"))).toBe(true);
  });
});

describe("teamAdoptions", () => {
  it("lists only the tracked team files, in fixed order", () => {
    const dir = repoWith(
      [".karajan/policy.yml", ".karajan/review-rules.md", ".karajan/board.yml", ".karajan/hooks/pre-commit"],
      [".karajan/rules.yml"],
    );
    expect(teamAdoptions(dir)).toEqual(["policy", "review rules", "board", "git hooks"]);
  });
});
