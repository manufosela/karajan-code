// install --claude-code tests (KJC-TSK-0390 commit 3).
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

import { installClaudeCodeHook, patchSettings, LEGACY_HOOK_COMMAND, PROJECT_HOOK_COMMAND as HOOK_COMMAND, USER_HOOK_COMMAND } from "../src/install.js";

async function makeSettings(initial) {
  const dir = await mkdtemp(join(tmpdir(), "ai-trash-install-"));
  const path = join(dir, "settings.json");
  if (initial !== undefined) await writeFile(path, JSON.stringify(initial, null, 2), "utf8");
  return path;
}

describe("patchSettings (pure)", () => {
  it("adds PreToolUse + Bash matcher when hooks is missing", () => {
    const { settings, mutated } = patchSettings({ theme: "dark" });
    expect(mutated).toBe(true);
    expect(settings.theme).toBe("dark");
    expect(settings.hooks.PreToolUse).toEqual([
      { matcher: "Bash", hooks: [{ type: "command", command: HOOK_COMMAND }] },
    ]);
  });

  it("appends to existing Bash matcher without dropping siblings", () => {
    const initial = {
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "other-tool" }] },
          { matcher: "Read", hooks: [{ type: "command", command: "x" }] },
        ],
      },
    };
    const { settings, mutated } = patchSettings(initial);
    expect(mutated).toBe(true);
    const bash = settings.hooks.PreToolUse.find((e) => e.matcher === "Bash");
    expect(bash.hooks).toHaveLength(2);
    expect(bash.hooks.at(-1).command).toBe(HOOK_COMMAND);
    const read = settings.hooks.PreToolUse.find((e) => e.matcher === "Read");
    expect(read.hooks[0].command).toBe("x");
  });

  it("is idempotent when the kj-trash hook already exists", () => {
    const initial = {
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: HOOK_COMMAND }] }],
      },
    };
    const { mutated } = patchSettings(initial);
    expect(mutated).toBe(false);
  });
});

describe("installClaudeCodeHook (filesystem)", () => {
  it("creates settings.json when missing", async () => {
    const path = await makeSettings();
    const res = await installClaudeCodeHook({ path });
    expect(res.mutated).toBe(true);
    const written = JSON.parse(await readFile(path, "utf8"));
    expect(written.hooks.PreToolUse[0].hooks[0].command).toBe(HOOK_COMMAND);
  });

  it("preserves other top-level keys when patching", async () => {
    const path = await makeSettings({ theme: "dark", language: "es" });
    await installClaudeCodeHook({ path });
    const written = JSON.parse(await readFile(path, "utf8"));
    expect(written.theme).toBe("dark");
    expect(written.language).toBe("es");
    expect(written.hooks.PreToolUse).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")("keeps a symlinked settings.json and its mode, leaving no temp (HU-5207)", async () => {
    const real = await makeSettings({ theme: "dark" });
    const link = join(dirname(real), "link.json");
    await symlink(real, link);
    await chmod(real, 0o640);
    await installClaudeCodeHook({ path: link });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect((await stat(real)).mode & 0o777).toBe(0o640);
    expect(JSON.parse(await readFile(real, "utf8")).hooks.PreToolUse).toHaveLength(1);
    expect((await readdir(dirname(real))).sort()).toEqual(["link.json", "settings.json"]);
  });

  it("returns mutated:false on second run (idempotent)", async () => {
    const path = await makeSettings();
    await installClaudeCodeHook({ path });
    const second = await installClaudeCodeHook({ path });
    expect(second.mutated).toBe(false);
  });
});

// KJC-BUG-0095: the net must never go down silently. The installed line
// fails CLOSED when the bin is off PATH, and old installs upgrade in place.
describe("fail-closed hook line (KJC-BUG-0095)", () => {
  it("the installed command guards the bin and blocks (exit 2) when missing", () => {
    expect(HOOK_COMMAND).toContain("command -v kj-trash");
    expect(HOOK_COMMAND).toContain("exit 2");
    expect(HOOK_COMMAND).toMatch(/DOWN/);
  });

  it("upgrades a legacy bare line in place — no duplicates, mutated:true", () => {
    const initial = {
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: LEGACY_HOOK_COMMAND }] }] },
    };
    const { settings, mutated } = patchSettings(initial);
    expect(mutated).toBe(true);
    const bash = settings.hooks.PreToolUse.find((e) => e.matcher === "Bash");
    expect(bash.hooks).toHaveLength(1);
    expect(bash.hooks[0].command).toBe(HOOK_COMMAND);
  });

  it("an entry carrying BOTH legacy and new line ends with a single copy (reviewer catch)", () => {
    const initial = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "command", command: LEGACY_HOOK_COMMAND },
              { type: "command", command: HOOK_COMMAND },
            ],
          },
        ],
      },
    };
    const { settings } = patchSettings(initial);
    const bash = settings.hooks.PreToolUse.find((e) => e.matcher === "Bash");
    expect(bash.hooks.filter((h) => h.command === HOOK_COMMAND)).toHaveLength(1);
    expect(bash.hooks.some((h) => h.command === LEGACY_HOOK_COMMAND)).toBe(false);
  });

  it("behaves: blocks with the warning without the bin; delegates when present", () => {
    const empty = spawnSync("/bin/sh", ["-c", HOOK_COMMAND], { encoding: "utf8", env: { PATH: "/nonexistent" } });
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain("anti-delete net is DOWN");

    const binDir = mkdtempSync(join(tmpdir(), "kj-trash-bin-"));
    writeFileSync(join(binDir, "kj-trash"), "#!/bin/sh\necho delegated-ok\nexit 0\n", { mode: 0o755 });
    const ok = spawnSync("/bin/sh", ["-c", HOOK_COMMAND], {
      encoding: "utf8",
      env: { PATH: `${binDir}:/usr/bin:/bin` },
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("delegated-ok");
    rmSync(binDir, { recursive: true, force: true });
  });

  it("the user line gives the same warning and does not block (HU-5206)", () => {
    const down = spawnSync("/bin/sh", ["-c", USER_HOOK_COMMAND], { encoding: "utf8", env: { PATH: "/nonexistent" } });
    expect(down.status).toBe(0);
    expect(JSON.parse(down.stdout)).toEqual({ systemMessage: expect.stringContaining("anti-delete net is DOWN") });
    expect(USER_HOOK_COMMAND).toContain("exec kj-trash hook");
  });
});

describe("scope of kj-trash install --claude-code (HU-5206)", () => {
  // Verbatim, as kj up to 5.44 installed it in the user settings.
  const OLD_GLOBAL = "if command -v kj-trash >/dev/null 2>&1; then exec kj-trash hook; fi; echo 'kj-trash: bin not on PATH — the anti-delete net is DOWN. Fix: npm i -g karajan-code (or remove this hook from ~/.claude/settings.json).' >&2; exit 2";
  const BIN = fileURLToPath(new URL("../bin/kj-trash.js", import.meta.url));
  const lines = async (file) => JSON.parse(await readFile(file, "utf8")).hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command));

  async function sandbox({ repo = true } = {}) {
    const home = await mkdtemp(join(tmpdir(), "ai-trash-home-"));
    const cwd = await mkdtemp(join(tmpdir(), "ai-trash-project-"));
    if (repo) spawnSync("git", ["init", "-q", cwd]);
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const install = (...args) => spawnSync(process.execPath, [BIN, "install", "--claude-code", ...args], { cwd, env, encoding: "utf8" });
    return { cwd, install, user: join(home, ".claude", "settings.json"), project: join(cwd, ".claude", "settings.local.json") };
  }

  it("in a repository: the blocking line in the project's local settings, out of git's sight", async () => {
    const { cwd, user, project, install } = await sandbox();
    expect(install().status).toBe(0);
    expect(await lines(project)).toEqual([HOOK_COMMAND]);
    await expect(stat(user)).rejects.toThrow("ENOENT");
    expect(spawnSync("git", ["-C", cwd, "status", "--porcelain"], { encoding: "utf8" }).stdout).toBe("");
    expect(install().stdout).toContain("already installed");
  });

  it("only --global installs in the user settings, with the line that never blocks", async () => {
    const { user, project, install } = await sandbox();
    expect(install("--global").status).toBe(0);
    expect(await lines(user)).toEqual([USER_HOOK_COMMAND]);
    await expect(stat(project)).rejects.toThrow("ENOENT");
  });

  it("local settings git already tracks: it refuses in one line and writes nothing", async () => {
    const { cwd, user, project, install } = await sandbox();
    const old = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: OLD_GLOBAL }] }] } });
    const files = [user, project, join(cwd, ".git", "info", "exclude")];
    for (const file of files) await mkdir(dirname(file), { recursive: true }).then(() => writeFile(file, old));
    spawnSync("git", ["-C", cwd, "add", "-f", project]);
    expect(install()).toMatchObject({ status: 1, stderr: expect.stringMatching(/^kj-trash: .*tracked by git.*--global.*\n$/) });
    for (const file of files) expect(await readFile(file, "utf8")).toBe(old);
  });

  it("outside a repository it refuses, naming --global, and writes nothing", async () => {
    const { user, project, install } = await sandbox({ repo: false });
    expect(install()).toMatchObject({ status: 2, stderr: expect.stringContaining("--global") });
    for (const file of [user, project]) await expect(stat(file)).rejects.toThrow("ENOENT");
  });

  it.each([OLD_GLOBAL, LEGACY_HOOK_COMMAND])("migrates an existing global line in place, and says so: %s", async (old) => {
    const { user, install } = await sandbox();
    await mkdir(dirname(user));
    await writeFile(user, JSON.stringify({ theme: "dark", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "other" }, { type: "command", command: old }] }] } }));
    expect(install().stdout).toContain("migrated");
    expect(await lines(user)).toEqual(["other", USER_HOOK_COMMAND]);
    expect(JSON.parse(await readFile(user, "utf8")).theme).toBe("dark");
  });
});
