// HU-5920: a checkout where the Sentinel wiring was never installed is not
// tampered — `kj sentinel verify` fails saying it is not installed and names
// `kj sentinel install`, which wires only git-ignored local files.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SENTINEL_HARNESS_FILES, SENTINEL_WIRED_RECORD, ignoreInClone } from "../../src/harden/harness-hooks.js";
import { installSentinelHooks, verifyExitCode, verifyReportLines, verifySentinelScripts } from "../../src/harden/sentinel-hooks.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const NOT_INSTALLED_RE = /(not installed|no (est[aá] )?instalad)/i;
const TAMPERED_RE = /modificados? fuera de kj harden|modified outside kj harden|tamper|manipulad/i;

const listFiles = (root, base = root) => {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
};

describe("sentinel never-installed vs tampered and kj sentinel install (HU-5920)", () => {
  let tmp, mainDir, home;

  const cliEnv = () => {
    const env = {
      ...process.env,
      KARAJAN_HOME: home,
      KJ_HOME: home,
      KJ_NO_UPDATE_CHECK: "1",
      GIT_CONFIG_GLOBAL: path.join(tmp, "no-global-gitconfig"),
      XDG_CONFIG_HOME: path.join(tmp, "no-xdg-config"),
    };
    delete env.KJ_SENTINEL_OFF;
    delete env.CLAUDE_PROJECT_DIR;
    return env;
  };

  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cliEnv() });
  const gitStatus = (cwd) => git(cwd, "status", "--porcelain").trim();
  const isGitIgnored = (cwd, rel) => spawnSync("git", ["-C", cwd, "check-ignore", "-q", "--", rel], { env: cliEnv() }).status === 0;
  const isGitTracked = (cwd, rel) => spawnSync("git", ["-C", cwd, "ls-files", "--error-unmatch", "--", rel], { env: cliEnv(), stdio: "ignore" }).status === 0;
  const runKj = (cwd, args) => spawnSync(process.execPath, [KJ_BIN, ...args], { cwd, encoding: "utf8", env: cliEnv() });

  const initRepo = (dir, { sharedSettings = null } = {}) => {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const marker = 'MARKER_CODE_HU5920';\n");
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
    if (sharedSettings !== null) {
      fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude", "settings.json"), `${JSON.stringify(sharedSettings, null, 2)}\n`);
    }
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "init");
  };

  const addLane = (name = "lane") => {
    const laneDir = path.join(tmp, name);
    git(mainDir, "worktree", "add", "-q", "-b", `feat/${name}`, laneDir);
    return laneDir;
  };

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5920-")));
    mainDir = path.join(tmp, "main");
    home = path.join(tmp, "home");
    fs.mkdirSync(home, { recursive: true });
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("reports a never-installed checkout as not installed and names kj sentinel install, never modified outside kj harden", () => {
    initRepo(mainDir);

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(3);
    expect(cli.stdout).toMatch(NOT_INSTALLED_RE);
    expect(cli.stdout).toContain("kj sentinel install");
    expect(cli.stdout).not.toMatch(TAMPERED_RE);

    const jsonCli = runKj(mainDir, ["sentinel", "verify", "--json"]);
    expect(jsonCli.status).toBe(3);
    expect(JSON.parse(jsonCli.stdout)).toMatchObject({ ok: false, notInstalled: true });

    const res = verifySentinelScripts({ projectDir: mainDir, gitShowFn: () => "{}" });
    const lines = verifyReportLines(res).join("\n");
    expect(res.ok).toBe(false);
    expect(lines).toMatch(NOT_INSTALLED_RE);
    expect(lines).toContain("kj sentinel install");
    expect(lines).not.toMatch(TAMPERED_RE);
  });

  it("treats a checkout with only non-kj hooks in shared .claude/settings.json as never installed", () => {
    initRepo(mainDir, {
      sharedSettings: {
        permissions: { allow: ["Bash(npm test)"] },
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo MARKER_TEAM_HOOK" }] }] },
      },
    });

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(3);
    expect(cli.stdout).toMatch(NOT_INSTALLED_RE);
    expect(cli.stdout).toContain("kj sentinel install");
    expect(cli.stdout).not.toMatch(TAMPERED_RE);
  });

  it("reports a linked worktree as not installed when neither the lane nor its main checkout has Sentinel wiring", () => {
    initRepo(mainDir, {
      sharedSettings: {
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo MARKER_TEAM_HOOK" }] }] },
      },
    });
    const laneDir = addLane();

    const cli = runKj(laneDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(3);
    expect(cli.stdout).toMatch(NOT_INSTALLED_RE);
    expect(cli.stdout).toContain("kj sentinel install");
    expect(cli.stdout).not.toMatch(TAMPERED_RE);
  });

  it("kj sentinel install wires the Sentinel writing only git-ignored local files, never a tracked file, and verify passes", () => {
    const shared = {
      permissions: { allow: ["Bash(npm test)"] },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo MARKER_TEAM_HOOK" }] }] },
    };
    initRepo(mainDir, { sharedSettings: shared });
    const sharedPath = path.join(mainDir, ".claude", "settings.json");
    const gitignorePath = path.join(mainDir, ".gitignore");
    const sharedBefore = fs.readFileSync(sharedPath, "utf8");
    const gitignoreBefore = fs.readFileSync(gitignorePath, "utf8");
    const filesBefore = new Set(listFiles(mainDir));

    const install = runKj(mainDir, ["sentinel", "install"]);
    expect(install.status).toBe(0);

    const created = listFiles(mainDir).filter((f) => !filesBefore.has(f));
    const wiredRecord = `.karajan/harness/${SENTINEL_WIRED_RECORD}`;
    expect(SENTINEL_HARNESS_FILES).toContain(SENTINEL_WIRED_RECORD);
    expect(created).toContain(".claude/settings.local.json");
    expect(created).toContain(wiredRecord);
    expect(created.every((f) => isGitIgnored(mainDir, f))).toBe(true);
    expect(created.every((f) => !isGitTracked(mainDir, f))).toBe(true);
    expect(fs.readFileSync(sharedPath, "utf8")).toBe(sharedBefore);
    expect(fs.readFileSync(gitignorePath, "utf8")).toBe(gitignoreBefore);
    expect(gitStatus(mainDir)).toBe("");

    fs.rmSync(path.join(mainDir, wiredRecord));
    expect(runKj(mainDir, ["sentinel", "install"]).status).toBe(0);
    expect(fs.existsSync(path.join(mainDir, wiredRecord))).toBe(true);
    expect(isGitIgnored(mainDir, wiredRecord)).toBe(true);

    const verify = runKj(mainDir, ["sentinel", "verify"]);
    expect(verify.status).toBe(0);
    const verifyJson = runKj(mainDir, ["sentinel", "verify", "--json"]);
    expect(verifyJson.status).toBe(0);
    expect(JSON.parse(verifyJson.stdout)).toMatchObject({ ok: true, mismatched: [] });
  });

  it("kj sentinel install works in a linked worktree leaving both the lane and main checkout clean", () => {
    initRepo(mainDir);
    const laneDir = addLane();

    const install = runKj(laneDir, ["sentinel", "install"]);
    expect(install.status).toBe(0);
    expect(fs.existsSync(path.join(laneDir, ".claude", "settings.local.json"))).toBe(true);
    expect(isGitIgnored(laneDir, ".claude/settings.local.json")).toBe(true);
    expect(gitStatus(laneDir)).toBe("");
    expect(gitStatus(mainDir)).toBe("");

    const verify = runKj(laneDir, ["sentinel", "verify"]);
    expect(verify.status).toBe(0);
    const verifyJson = runKj(laneDir, ["sentinel", "verify", "--json"]);
    expect(verifyJson.status).toBe(0);
    expect(JSON.parse(verifyJson.stdout)).toMatchObject({ ok: true, mismatched: [] });
  });

  it("still reports modified outside kj harden when local Claude settings exist but lost the kj hooks", () => {
    initRepo(mainDir);
    const localPath = path.join(mainDir, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });

    const cases = [
      JSON.stringify({ hooks: {} }),
      JSON.stringify({}),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo MARKER_TEAM_HOOK" }] }] } }),
      "{ not json",
    ];
    for (const body of cases) {
      fs.writeFileSync(localPath, body);
      const cli = runKj(mainDir, ["sentinel", "verify"]);
      expect(cli.status).toBe(1);
      expect(cli.stdout).toMatch(/modificados? fuera de kj harden|modified outside kj harden/i);
      expect(cli.stdout).not.toMatch(NOT_INSTALLED_RE);
    }
  });

  it("still reports modified outside kj harden when a previously installed checkout loses its kj hooks", () => {
    initRepo(mainDir);
    const install = runKj(mainDir, ["sentinel", "install"]);
    expect(install.status).toBe(0);

    const localPath = path.join(mainDir, ".claude", "settings.local.json");
    fs.writeFileSync(localPath, JSON.stringify({ hooks: {} }));

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toMatch(/modificados? fuera de kj harden|modified outside kj harden/i);
    expect(cli.stdout).not.toMatch(NOT_INSTALLED_RE);
  });

  // HU-6168: files written by kj review / kj test / kj rag / kj harden in .karajan/harness prove no Sentinel.
  it("exits 3 as never installed when .karajan/harness holds only non-Sentinel files", () => {
    initRepo(mainDir);
    const harness = path.join(mainDir, ".karajan", "harness");
    for (const rel of [
      "notebook-hint/HU-1",
      "rag-active-card.json",
      "rag-cards/HU-1.json",
      "rag-cli-000000000000001-1-abc.json",
      "rag-answer.json",
      "rag-query.json",
      "rag-index.json",
      "test-contract/HU-1.json",
      "refused-tests/HU-1/a.test.js",
      "hooks-written.json",
    ]) {
      fs.mkdirSync(path.dirname(path.join(harness, rel)), { recursive: true });
      fs.writeFileSync(path.join(harness, rel), "{}\n");
    }

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(3);
    expect(cli.stdout).toMatch(NOT_INSTALLED_RE);
    expect(cli.stdout).toContain("kj sentinel install");
    expect(cli.stdout).not.toMatch(TAMPERED_RE);

    const jsonCli = runKj(mainDir, ["sentinel", "verify", "--json"]);
    expect(jsonCli.status).toBe(3);
    expect(JSON.parse(jsonCli.stdout)).toMatchObject({ ok: false, notInstalled: true });
  });

  // HU-6168: any file only the Sentinel's own guards or installer write proves it ran here, even with settings.local.json deleted.
  it.each([
    ...new Set([...SENTINEL_HARNESS_FILES, SENTINEL_WIRED_RECORD, "stop.mjs"]),
  ])("exits 1 as tampered when .karajan/harness holds %s without settings.local.json", (artifact) => {
    initRepo(mainDir);
    const harness = path.join(mainDir, ".karajan", "harness");
    fs.mkdirSync(harness, { recursive: true });
    fs.writeFileSync(path.join(harness, artifact), artifact.endsWith(".mjs") ? "// guard\n" : "{}\n");

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).not.toMatch(NOT_INSTALLED_RE);

    const jsonCli = runKj(mainDir, ["sentinel", "verify", "--json"]);
    expect(jsonCli.status).toBe(1);
    const parsed = JSON.parse(jsonCli.stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.notInstalled).not.toBe(true);
  });

  // HU-6168: an unreadable .karajan/harness (e.g. a plain file, ENOTDIR) fails closed as tampered (exit 1), while its absence keeps exit 3.
  it("exits 1 and does not say not installed when .karajan/harness is a plain file instead of a folder", () => {
    initRepo(mainDir);
    fs.mkdirSync(path.join(mainDir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(mainDir, ".karajan", "harness"), "MARKER_FILE_HU6168\n");

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).not.toMatch(NOT_INSTALLED_RE);
  });

  it("exits 3 as never installed when .karajan/harness does not exist at all", () => {
    initRepo(mainDir);
    expect(fs.existsSync(path.join(mainDir, ".karajan", "harness"))).toBe(false);

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(3);
    expect(cli.stdout).toMatch(NOT_INSTALLED_RE);
  });

  it("exits 1 as tampered when installed and settings.local.json is deleted before any guard runs", () => {
    initRepo(mainDir);
    expect(runKj(mainDir, ["sentinel", "install"]).status).toBe(0);
    fs.rmSync(path.join(mainDir, ".claude", "settings.local.json"));

    const bare = runKj(mainDir, ["sentinel", "verify"]);
    expect(bare.status).toBe(1);
    expect(bare.stdout).not.toMatch(NOT_INSTALLED_RE);

    const hint = path.join(mainDir, ".karajan", "harness", "notebook-hint", "HU-1");
    fs.mkdirSync(path.dirname(hint), { recursive: true });
    fs.writeFileSync(hint, "{}\n");

    const withHint = runKj(mainDir, ["sentinel", "verify"]);
    expect(withHint.status).toBe(1);
    expect(withHint.stdout).not.toMatch(NOT_INSTALLED_RE);
  });

  it("exits 1 as tampered when .karajan/harness is an empty folder left by an older installer", () => {
    initRepo(mainDir);
    fs.mkdirSync(path.join(mainDir, ".karajan", "harness"), { recursive: true });

    const cli = runKj(mainDir, ["sentinel", "verify"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).not.toMatch(NOT_INSTALLED_RE);
  });

  it(`writes no ${SENTINEL_WIRED_RECORD} when kj sentinel install writes no wiring`, () => {
    initRepo(mainDir);
    expect(runKj(mainDir, ["sentinel", "install"]).status).toBe(0);
    expect(fs.existsSync(path.join(mainDir, ".karajan", "harness", SENTINEL_WIRED_RECORD))).toBe(true);

    const unwired = path.join(tmp, "unwired");
    initRepo(unwired);
    fs.mkdirSync(path.join(unwired, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(unwired, ".claude", "settings.local.json"), "{ not json");
    expect(runKj(unwired, ["sentinel", "install"]).status).toBe(1);
    expect(fs.existsSync(path.join(unwired, ".karajan", "harness", SENTINEL_WIRED_RECORD))).toBe(false);
  });

  it("ignoreInClone writes an unignored path once into the clone exclude file and twice adds nothing", () => {
    initRepo(mainDir);
    const rel = "MARKER_UNIGNORED_HU6168.json";
    const excludeFile = path.join(mainDir, ".git", "info", "exclude");
    ignoreInClone(mainDir, rel);
    const once = fs.readFileSync(excludeFile, "utf8");
    ignoreInClone(mainDir, rel);
    expect(once.split("\n").filter((line) => line === `/${rel}`)).toHaveLength(1);
    expect(fs.readFileSync(excludeFile, "utf8")).toBe(once);
  });

  it("verifyExitCode returns 0 for intact, 1 for tampered and 3 for never installed", () => {
    expect(verifyExitCode({ ok: true, mismatched: [] })).toBe(0);
    expect(verifyExitCode({ ok: false, mismatched: ["Stop → stop"] })).toBe(1);
    expect(verifyExitCode({ ok: false, notInstalled: true, mismatched: ["Stop → stop"] })).toBe(3);
  });

  it(`refuses kj sentinel install when .gitignore re-includes .karajan/harness/${SENTINEL_WIRED_RECORD}`, () => {
    initRepo(mainDir);
    fs.writeFileSync(path.join(mainDir, ".gitignore"), `!/.karajan/harness/${SENTINEL_WIRED_RECORD}\n`);
    git(mainDir, "add", ".gitignore");
    git(mainDir, "commit", "-qm", "reinclude record");

    const cli = runKj(mainDir, ["sentinel", "install"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain(`.karajan/harness/${SENTINEL_WIRED_RECORD}`);
    expect(cli.stdout).toMatch(/\.gitignore/i);
    expect(fs.existsSync(path.join(mainDir, ".claude", "settings.local.json"))).toBe(false);
    expect(fs.existsSync(path.join(mainDir, ".karajan", "harness", SENTINEL_WIRED_RECORD))).toBe(false);
  });

  it(`installSentinelHooks wires and writes ${SENTINEL_WIRED_RECORD} outside a git repository`, () => {
    const plain = path.join(tmp, "plain");
    fs.mkdirSync(plain, { recursive: true });

    const res = installSentinelHooks({ projectDir: plain, logger: { info() {}, warn() {} } });
    expect(res.wired).toBe(true);
    expect(fs.existsSync(path.join(plain, ".claude", "settings.local.json"))).toBe(true);
    expect(fs.existsSync(path.join(plain, ".karajan", "harness", SENTINEL_WIRED_RECORD))).toBe(true);
  });
});
