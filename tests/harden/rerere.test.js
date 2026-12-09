// HU-5580: unit tests of the rerere helper (enable in repo config only, dry run, non-repo,
// rerere.autoupdate kept off, settings that outrank the repo config reported) and its doctor check.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getRerereChecks } from "../../src/checks/rerere.js";
import { enableRerere, logRerere, rerereState } from "../../src/harden/rerere.js";

const AUTOUPDATE_ON = "[rerere]\n\tautoupdate = true\n";
let tmp;
let repo;
const config = (...args) => spawnSync("git", ["-C", repo, "config", ...args], { encoding: "utf8" }).stdout.trim();
const setGlobal = (text) => fs.writeFileSync(path.join(tmp, "gitconfig"), text);

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-rerere-unit-"));
  repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(tmp, "gitconfig"), "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(tmp, "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  spawnSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("rerere helper (HU-5580)", () => {
  it("enables rerere in the repo config, then reports it kept", () => {
    expect(rerereState(repo).enabled).toBe(false);
    expect(enableRerere({ projectDir: repo }).action).toBe("enabled");
    expect(rerereState(repo).enabled).toBe(true);
    expect(enableRerere({ projectDir: repo }).action).toBe("kept");
  });

  it("writes nothing on a dry run", () => {
    expect(enableRerere({ projectDir: repo, dryRun: true }).action).toBe("would-enable");
    expect(rerereState(repo).enabled).toBe(false);
  });

  it("skips a directory that is not a git repository", () => {
    const plain = path.join(tmp, "plain");
    fs.mkdirSync(plain);
    expect(enableRerere({ projectDir: plain }).action).toBe("skipped");
    expect(rerereState(plain)).toBeNull();
  });

  it("sets a global rerere.autoupdate=true to false in the repo config, and only reports it on a dry run", () => {
    setGlobal(AUTOUPDATE_ON);
    expect(enableRerere({ projectDir: repo, dryRun: true }).autoupdate.action).toBe("would-turn-off");
    expect(config("--local", "--get", "rerere.autoupdate")).toBe("");
    expect(enableRerere({ projectDir: repo }).autoupdate.action).toBe("turned-off");
    expect(config("--local", "--bool", "--get", "rerere.autoupdate")).toBe("false");
    expect(rerereState(repo)).toEqual({ enabled: true, autoupdate: false });
    expect(fs.readFileSync(path.join(tmp, "gitconfig"), "utf8")).toBe(AUTOUPDATE_ON);
  });

  it("says rerere stays off, and why, when a worktree setting outranks the repo config", () => {
    config("extensions.worktreeConfig", "true");
    config("--worktree", "rerere.enabled", "false");
    const result = enableRerere({ projectDir: repo });
    expect(result.action).toBe("stays-off");
    expect(result.reason).toMatch(/worktree config \(.*config\.worktree\) sets rerere\.enabled to false/);
    expect(enableRerere({ projectDir: repo }).action).toBe("stays-off");
  });

  it("warns loudly when a command-scope setting keeps rerere off and rerere.autoupdate on", () => {
    const base = Number(process.env.GIT_CONFIG_COUNT ?? 0); // appended after tests/setup.js's own entries
    for (const [i, [key, value]] of [["rerere.enabled", "false"], ["rerere.autoupdate", "true"]].entries()) {
      vi.stubEnv(`GIT_CONFIG_KEY_${base + i}`, key);
      vi.stubEnv(`GIT_CONFIG_VALUE_${base + i}`, value);
    }
    vi.stubEnv("GIT_CONFIG_COUNT", String(base + 2));
    const result = enableRerere({ projectDir: repo });
    expect(result).toMatchObject({ action: "stays-off", autoupdate: { action: "stays-on" } });
    expect(result.reason).toMatch(/command config/);
    const logger = { info: vi.fn(), warn: vi.fn() };
    logRerere(result, logger);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls.flat()).toEqual([expect.stringMatching(/rerere stays OFF/), expect.stringMatching(/autoupdate stays ON/)]);
  });

  it("doctor warns when the effective rerere.autoupdate is true, with the repo-local command", async () => {
    config("--local", "rerere.enabled", "true");
    const detect = () => getRerereChecks({ projectDir: repo })[0].detect();
    expect(await detect()).toMatchObject({ ok: true });
    setGlobal(AUTOUPDATE_ON);
    const warned = await detect();
    expect(warned).toMatchObject({ ok: false, severity: "warn" });
    expect(warned.fix).toMatch(/^git config --local rerere\.autoupdate false \(or run kj harden\)$/);
  });
});
