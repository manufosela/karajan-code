// HU-5580: kj harden turns rerere.enabled on in repo config only (leaving
// rerere.autoupdate off) so conflict resolutions travel across lanes via the
// repo's common dir without being auto-staged.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand } from "../../src/commands/harden.js";
import { worktreeCommand } from "../../src/commands/worktree.js";

const INITIAL_GLOBAL_CONFIG = "[user]\n\tname = MARKER_USER_HU5580\n\temail = marker@example.test\n";
const RESOLVED_CONTENT = "MARKER_RESOLVED_HU5580\n";

let tmp;
let repo;
let globalConfig;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function runGit(cwd, ...args) {
  return spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
}

function git(cwd, ...args) {
  const res = runGit(cwd, ...args);
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function gitConfig(cwd, ...args) {
  const res = runGit(cwd, "config", ...args);
  return res.status === 0 ? res.stdout.trim() : null;
}

function seedCommittedRepo() {
  fs.writeFileSync(path.join(repo, "shared.txt"), "base\n");
  git(repo, "add", "shared.txt");
  git(repo, "commit", "--no-verify", "-qm", "chore: initial");
}

beforeEach(() => {
  vi.clearAllMocks();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-harden-rerere-"));
  repo = path.join(tmp, "repo");
  globalConfig = path.join(tmp, "gitconfig");
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(globalConfig, INITIAL_GLOBAL_CONFIG, "utf8");
  vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git(repo, "init", "-q", "-b", "main");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("kj harden — git rerere configuration (HU-5580)", () => {
  it("sets rerere.enabled to true in repo config only, never global, and leaves rerere.autoupdate off", async () => {
    const res = await hardenCommand({ projectDir: repo, ci: false, guidelines: false, config: false, logger });
    expect(res.ok).toBe(true);
    expect(gitConfig(repo, "--local", "--bool", "rerere.enabled")).toBe("true");
    expect(gitConfig(repo, "--global", "--get", "rerere.enabled")).toBeNull();
    expect(fs.readFileSync(globalConfig, "utf8")).toBe(INITIAL_GLOBAL_CONFIG);
    expect([null, "false"]).toContain(gitConfig(repo, "--local", "--bool", "rerere.autoupdate"));
    expect([null, "false"]).toContain(gitConfig(repo, "--bool", "rerere.autoupdate"));
  });

  it("overrides global rerere.enabled=false in repo config without modifying the global config", async () => {
    const withDisabled = `${INITIAL_GLOBAL_CONFIG}[rerere]\n\tenabled = false\n`;
    fs.writeFileSync(globalConfig, withDisabled, "utf8");
    const res = await hardenCommand({ projectDir: repo, ci: false, guidelines: false, config: false, logger });
    expect(res.ok).toBe(true);
    expect(gitConfig(repo, "--local", "--bool", "rerere.enabled")).toBe("true");
    expect(gitConfig(repo, "--bool", "rerere.enabled")).toBe("true");
    expect(gitConfig(repo, "--global", "--bool", "rerere.enabled")).toBe("false");
    expect(fs.readFileSync(globalConfig, "utf8")).toBe(withDisabled);
  });

  it("does not touch rerere.enabled on a dry run", async () => {
    const res = await hardenCommand({ projectDir: repo, dryRun: true, ci: false, guidelines: false, config: false, logger });
    expect(res.ok).toBe(true);
    expect(gitConfig(repo, "--local", "--get", "rerere.enabled")).toBeNull();
    expect(fs.readFileSync(globalConfig, "utf8")).toBe(INITIAL_GLOBAL_CONFIG);
  });

  it("reuses a conflict resolved in one lane when it recurs in another lane via the common dir cache, without auto-staging it", async () => {
    seedCommittedRepo();
    const res = await hardenCommand({ projectDir: repo, ci: false, guidelines: false, config: false, logger });
    expect(res.ok).toBe(true);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let laneA;
    let laneB;
    try {
      laneA = (await worktreeCommand({ config: { projectDir: repo }, action: "start", args: ["lane-a"], flags: {} })).path;
      laneB = (await worktreeCommand({ config: { projectDir: repo }, action: "start", args: ["lane-b"], flags: {} })).path;
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }

    const gitDirA = git(laneA, "rev-parse", "--path-format=absolute", "--git-dir");
    const commonDirA = git(laneA, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const gitDirB = git(laneB, "rev-parse", "--path-format=absolute", "--git-dir");
    const commonDirB = git(laneB, "rev-parse", "--path-format=absolute", "--git-common-dir");
    expect(gitDirA).not.toBe(commonDirA);
    expect(gitDirB).not.toBe(commonDirB);
    expect(commonDirA).toBe(commonDirB);

    // Advance main and make the same conflicting edit in both lanes.
    fs.writeFileSync(path.join(repo, "shared.txt"), "from-main\n");
    git(repo, "add", "shared.txt");
    git(repo, "commit", "--no-verify", "-qm", "chore: main edit");

    for (const lane of [laneA, laneB]) {
      fs.writeFileSync(path.join(lane, "shared.txt"), "from-lane\n");
      git(lane, "add", "shared.txt");
      git(lane, "commit", "--no-verify", "-qm", "feat: lane edit");
    }

    // Resolve the conflict in lane A so rerere records it in the common dir.
    const mergeA = runGit(laneA, "merge", "main");
    expect(mergeA.status).not.toBe(0);
    fs.writeFileSync(path.join(laneA, "shared.txt"), RESOLVED_CONTENT);
    git(laneA, "add", "shared.txt");
    git(laneA, "commit", "--no-verify", "-qm", "chore: resolve conflict in lane A");

    const commonCache = path.join(commonDirA, "rr-cache");
    expect(fs.existsSync(commonCache)).toBe(true);
    expect(fs.readdirSync(commonCache).length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(gitDirA, "rr-cache"))).toBe(false);

    // Trigger the same conflict in lane B: rerere replays the resolution from
    // the common dir, and leaves the file unmerged (not auto-staged).
    const mergeB = runGit(laneB, "merge", "main");
    expect(mergeB.status).not.toBe(0);
    expect(fs.readFileSync(path.join(laneB, "shared.txt"), "utf8")).toBe(RESOLVED_CONTENT);
    expect(git(laneB, "diff", "--name-only", "--diff-filter=U")).toBe("shared.txt");
    expect(git(laneB, "status", "--porcelain", "shared.txt")).toBe("UU shared.txt");
    expect(runGit(laneB, "commit", "--no-verify", "-qm", "chore: should fail while unmerged").status).not.toBe(0);
  });
});
