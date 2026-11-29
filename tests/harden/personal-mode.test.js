// HU-5001 (maxwell#282): with harden.personal, kj harden and its seal leave no team-versioned change.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkCommand } from "../../src/commands/check.js";
import { hardenCommand } from "../../src/commands/harden.js";
import { checkHarden } from "../../src/harden/check.js";
import { guardCommand } from "../../src/harden/harness-hooks.js";
import { commitSupervisorRegeneration, PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { isPersonalMode, PERSONAL_NO_INTERACTIVE, PERSONAL_REASON, PERSONAL_UNCHECKED } from "../../src/harden/personal-mode.js";
import { setNormalLevel } from "../_fixtures/set-normal-level.js";

let repo;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
const TEAM_FILES = { "AGENTS.md": "# team\n", "CLAUDE.md": "# team\n", "GEMINI.md": "# team\n", ".gitignore": "node_modules/\n", "package.json": '{"name":"team","version":"1.0.0"}\n' };
const commits = () => git("rev-list", "--count", "HEAD").trim();

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-harden-personal-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  for (const [file, body] of Object.entries(TEAM_FILES)) writeFileSync(join(repo, file), body);
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "chore: team");
  git("checkout", "-q", "-b", "feat/mine");
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  writeFileSync(join(repo, ".karajan", "kj.config.yml"), "harden:\n  personal: true\n");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("kj harden in personal mode (HU-5001)", () => {
  it("installs the hooks and leaves no change for the team: no workflow, no guidelines, no .gitignore", async () => {
    const info = vi.fn();
    const res = await hardenCommand({ projectDir: repo, profile: "standard", logger: { info, warn: vi.fn(), error: vi.fn() } });
    expect(res.ok).toBe(true);
    expect(res.contract).toEqual({ committed: false, reason: PERSONAL_REASON });
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(commits()).toBe("1");
    for (const [file, body] of Object.entries(TEAM_FILES)) expect(readFileSync(join(repo, file), "utf8")).toBe(body);
    expect(existsSync(join(repo, ".github"))).toBe(false);
    expect(existsSync(join(repo, ".karajan", "hooks", "pre-commit"))).toBe(true);
    expect(git("config", "core.hooksPath").trim()).toBe(".karajan/hooks");
    const exclude = readFileSync(join(repo, git("rev-parse", "--git-path", "info/exclude").trim()), "utf8");
    expect(exclude.split("\n")).toContain(".karajan/");
    expect(info.mock.calls.flat().filter((l) => /personal mode/.test(l))).toHaveLength(1);
  }, 60000);

  it("without the flag, kj harden still writes the team's contract (unchanged behaviour)", async () => {
    rmSync(join(repo, ".karajan", "kj.config.yml"));
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toContain(".karajan/*");
  }, 60000);
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  const untouched = () => {
    expect(existsSync(join(repo, ".karajan", "hooks"))).toBe(false);
    for (const [file, body] of Object.entries(TEAM_FILES)) expect(readFileSync(join(repo, file), "utf8")).toBe(body);
  };
  it("only a missing kj config means personal mode off", async () => {
    rmSync(join(repo, ".karajan", "kj.config.yml"));
    expect(await isPersonalMode(repo)).toBe(false);
  });

  it("a kj config that does not load stops kj harden naming the file and the cause, writing nothing", async () => {
    writeFileSync(join(repo, ".karajan", "kj.config.yml"), "harden: [\n  personal: true\n");
    const logger = quiet();
    const res = await hardenCommand({ projectDir: repo, profile: "standard", logger });
    expect(res.ok).toBe(false);
    expect(res.error).toContain(join(repo, ".karajan", "kj.config.yml"));
    expect(res.error).toMatch(/Invalid YAML/);
    expect(logger.error).toHaveBeenCalledWith(`kj harden: ${res.error}`);
    untouched();
  });

  it.each([".karajan/hooks/pre-commit", ".claude/settings.local.json"])("a tracked %s refuses personal mode, writing nothing", async (file) => {
    mkdirSync(join(repo, dirname(file)), { recursive: true });
    writeFileSync(join(repo, file), "team\n");
    git("add", "-f", file);
    git("commit", "-q", "--no-verify", "-m", "chore: kj");
    const res = await hardenCommand({ projectDir: repo, profile: "standard", logger: quiet() });
    expect(res).toEqual({ ok: false, error: `personal mode is for a repo whose team does not version kj: ${file} are tracked here; use the normal mode, or untrack them first` });
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("?? .karajan/kj.config.yml\n");
    expect(() => git("config", "--local", "core.hooksPath")).toThrow();
  });

  it("--interactive in personal mode is refused before anything is written", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "standard", interactive: true, logger: quiet() });
    expect(res).toEqual({ ok: false, error: PERSONAL_NO_INTERACTIVE });
    untouched();
  });
});

describe("personal mode and the team's settings and contract (HU-5124)", () => {
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  const lines = (logger) => logger.info.mock.calls.flat().map(String);
  const hardenQuietly = () => hardenCommand({ projectDir: repo, profile: "standard", logger: quiet() });

  it("a tracked .claude/settings.json with kj hooks stays byte for byte; the wiring goes to settings.local.json", async () => {
    const kjHook = guardCommand("pretooluse", { blocking: true, viaKj: true });
    const shared = `{\n    "permissions": { "allow": ["Bash(ls)"] },\n    "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": ${JSON.stringify(kjHook)} } ] } ] }\n}\n`;
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "settings.json"), shared);
    git("add", ".claude/settings.json");
    git("commit", "-q", "--no-verify", "-m", "chore: team settings");
    expect((await hardenQuietly()).ok).toBe(true);
    expect(readFileSync(join(repo, ".claude", "settings.json"), "utf8")).toBe(shared);
    const local = JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"));
    expect(JSON.stringify(local.hooks.PreToolUse)).toContain("pretooluse-sentinel");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60000);

  it("kj harden --report on a personal clone reports no missing team contract, and says so once", async () => {
    await hardenQuietly();
    const logger = quiet();
    const res = await hardenCommand({ projectDir: repo, profile: "standard", report: true, logger });
    expect(res.ok).toBe(true);
    expect(res.artifacts.map((a) => a.id)).toEqual(["sentinel", "git-hooks"]);
    expect(res.artifacts.every((a) => a.recommendation === "keep")).toBe(true);
    expect(lines(logger).filter((l) => l.includes(PERSONAL_UNCHECKED))).toHaveLength(1);
  }, 60000);

  it("kj check on a personal clone counts no missing workflow or config: exit 0, said once", async () => {
    await hardenQuietly();
    const logger = quiet();
    expect(await checkCommand({ projectDir: repo, logger })).toBe(0);
    expect(lines(logger)).toContain("Harness OK.");
    expect(lines(logger).filter((l) => l.includes(PERSONAL_UNCHECKED))).toHaveLength(1);
    expect(lines(logger).some((l) => /(config|workflow):/.test(l))).toBe(false);
  }, 60000);

  it("a kj config that does not load is a failing check, never personal mode off in silence", async () => {
    const res = await checkHarden({ projectDir: repo, profile: "minimal", isPersonal: () => Promise.reject(new Error("bad yaml")) });
    expect(res.ok).toBe(false);
    expect(res.checks[0]).toEqual({ id: "personal-mode", ok: false, detail: "bad yaml" });
  });
});

describe("the seal in personal mode (HU-5001)", () => {
  const humanChain = { 100: { ppid: 50, cmd: "bash" }, 50: { ppid: 1, cmd: "sshd: user@pts/0" } };
  const HUMAN = { env: {}, tty: true, deps: { confirm: (n) => n, phone: { enrolled: () => false }, ancestry: { pid: 100, readProc: (p) => humanChain[p] ?? { ppid: 1, cmd: "init" } } } };

  it("writes the provenance in the clone, commits nothing and ends ok", async () => {
    git("config", "core.hooksPath", ".karajan/hooks");
    writeFileSync(join(repo, git("rev-parse", "--git-path", "info/exclude").trim()), ".karajan/\n");
    mkdirSync(join(repo, ".karajan", "hooks"), { recursive: true });
    writeFileSync(join(repo, ".karajan", "hooks", "pre-commit"), "#!/bin/sh\n");
    setNormalLevel(repo);
    const res = await commitSupervisorRegeneration({ ...HUMAN, projectDir: repo, kjVersion: "9.9.9", generation: { profile: "standard", baseBranch: "main" }, personal: true });
    expect(res).toEqual({ committed: false, reason: PERSONAL_REASON });
    const prov = JSON.parse(readFileSync(join(repo, PROVENANCE_FILE), "utf8"));
    expect(prov.files.map((f) => f.file)).toContain(".karajan/hooks/pre-commit");
    expect(commits()).toBe("1");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(TEAM_FILES[".gitignore"]);
  });
});
