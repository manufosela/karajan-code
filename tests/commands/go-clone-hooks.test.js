// HU-5412: in a cloned team repo whose .karajan/review-gate is tracked, `kj go`
// wires the local git hooks once instead of skipping preparation, and never
// prepares the clone again once its hooks are wired.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { goCommand } from "../../src/commands/go.js";
import { gateHookStatus } from "../../src/review/gate-hook.js";

const dirs = [];
const PAST = new Date("2020-01-01T00:00:00Z");

const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const localHooksPath = (repo) => {
  try {
    return git(repo, ["config", "--local", "core.hooksPath"]).replaceAll("\\", "/");
  } catch {
    return "";
  }
};

const cloneTeamRepo = () => {
  const upstream = tempDir("kj-go-team-up-");
  git(upstream, ["init", "-q", "-b", "main"]);
  fs.mkdirSync(path.join(upstream, ".karajan", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(upstream, ".karajan", "review-gate"), "enabled\n");
  const preCommit = path.join(upstream, ".karajan", "hooks", "pre-commit");
  fs.writeFileSync(preCommit, "#!/usr/bin/env bash\n# kj:managed:hook:pre-commit\nkj review --check || exit\n");
  fs.chmodSync(preCommit, 0o755);
  git(upstream, ["add", "--", ".karajan/review-gate", ".karajan/hooks/pre-commit"]);
  git(upstream, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--no-verify", "-m", "chore: team contract"]);

  const clone = path.join(tempDir("kj-go-team-clone-"), "repo");
  git(os.tmpdir(), ["clone", "-q", upstream, clone]);
  return clone;
};

const makeLogger = () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  all() {
    return [...this.info.mock.calls, ...this.warn.mock.calls, ...this.error.mock.calls].flat().join("\n");
  },
});

const claude = { name: "claude", label: "Claude Code", installed: true, authenticated: true, install: "npm i -g claude", login: "claude" };

const runGo = async (projectDir, extraDeps = {}) => {
  const log = makeLogger();
  const deps = {
    detect: async () => [claude],
    board: vi.fn(async () => {}),
    launch: vi.fn(async () => 0),
    ...extraDeps,
  };
  const code = await goCommand({ config: { projectDir }, logger: log, flags: {}, deps });
  return { code, deps, log };
};

beforeEach(() => vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull)); // never this machine's global hooks
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })); });

describe("kj go in a cloned team repo (HU-5412)", () => {
  it("wires the local git hooks once when .karajan/review-gate is tracked, and skips preparation on the next run", async () => {
    const clone = cloneTeamRepo();
    expect(localHooksPath(clone)).toBe("");

    const first = await runGo(clone);
    expect(first.code).toBe(0);
    expect(first.deps.launch).toHaveBeenCalledOnce();
    expect(localHooksPath(clone)).toBe(".karajan/hooks");
    expect(gateHookStatus(clone).enforced).toBe(true);

    const gitConfig = path.join(clone, ".git", "config");
    fs.utimesSync(gitConfig, PAST, PAST);
    const second = await runGo(clone, {
      bootstrap: vi.fn(async () => ({ ok: true, pending: null, steps: [] })),
      prepare: vi.fn(async () => ({ exitCode: 0 })),
    });
    expect(second.code).toBe(0);
    expect(second.deps.launch).toHaveBeenCalledOnce();
    expect(second.deps.bootstrap).not.toHaveBeenCalled();
    expect(second.deps.prepare).not.toHaveBeenCalled();
    expect(fs.statSync(gitConfig).mtimeMs).toBe(PAST.getTime());
    expect(second.log.all()).not.toMatch(/Preparando tu proyecto/i);
  });

  it("does not prepare a clone whose local git hooks are already wired", async () => {
    const clone = cloneTeamRepo();
    git(clone, ["config", "--local", "core.hooksPath", ".karajan/hooks"]);
    const gitConfig = path.join(clone, ".git", "config");
    fs.utimesSync(gitConfig, PAST, PAST);

    const out = await runGo(clone, {
      bootstrap: vi.fn(async () => ({ ok: true, pending: null, steps: [] })),
      prepare: vi.fn(async () => ({ exitCode: 0 })),
    });
    expect(out.code).toBe(0);
    expect(out.deps.launch).toHaveBeenCalledOnce();
    expect(out.deps.bootstrap).not.toHaveBeenCalled();
    expect(out.deps.prepare).not.toHaveBeenCalled();
    expect(fs.statSync(gitConfig).mtimeMs).toBe(PAST.getTime());
    expect(out.log.all()).not.toMatch(/Preparando tu proyecto/i);
  });
});
