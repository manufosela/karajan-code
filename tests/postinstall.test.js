import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { tomlPath } from "../scripts/toml-value.js";

const REPO_DIR = path.resolve(import.meta.dirname, "..");
const SCRIPTS = ["postinstall.js", "toml-value.js", "codex-mcp-block.js"];
const ATOMIC_WRITE = path.join("packages", "ai-trash", "src", "atomic-write.js");
const SMOL_TOML_DIR = path.resolve(createRequire(import.meta.url).resolve("smol-toml"), "..", "..");

// The script refuses to register from a git worktree (KJC-BUG-0474), and the suite itself may run
// in one (a kj lane). So it runs from a copy of the package outside any checkout, never from REPO_DIR.
let ROOT_DIR;
let SCRIPT;

async function copyPackage(root, { withDeps = true } = {}) {
  await fs.mkdir(path.join(root, "scripts"), { recursive: true });
  for (const f of SCRIPTS) await fs.copyFile(path.join(REPO_DIR, "scripts", f), path.join(root, "scripts", f));
  await fs.mkdir(path.dirname(path.join(root, ATOMIC_WRITE)), { recursive: true });
  await fs.copyFile(path.join(REPO_DIR, ATOMIC_WRITE), path.join(root, ATOMIC_WRITE));
  if (!withDeps) return;
  // The script's only dependencies, linked so the copy resolves them as an installed package would.
  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  await fs.symlink(SMOL_TOML_DIR, path.join(root, "node_modules", "smol-toml"), "junction");
  await fs.symlink(path.join(REPO_DIR, "packages", "core"), path.join(root, "node_modules", "karajan-core"), "junction");
}

// A `null` value UNSETS the variable for the child (the machine running the
// suite may carry KARAJAN_HOME / KJ_HOME in its own env, and vitest sets VITEST:
// the child is an install whose home is its fake HOME unless the test says otherwise).
function runScript(env = {}, script = SCRIPT) {
  return new Promise((resolve) => {
    const merged = { ...process.env, KARAJAN_HOME: null, KJ_HOME: null, VITEST: null, npm_config_global: "true", ...env };
    for (const [key, value] of Object.entries(merged)) if (value === null) delete merged[key];
    const child = spawn("node", [script], {
      cwd: ROOT_DIR,
      env: merged
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("postinstall", () => {
  const tmpDir = path.join(os.tmpdir(), `kj-postinstall-test-${Date.now()}`);
  const fakeHome = path.join(tmpDir, "home");
  const claudeJson = path.join(fakeHome, ".claude.json");
  const codexConfig = path.join(fakeHome, ".codex", "config.toml");

  beforeEach(async () => {
    await fs.mkdir(fakeHome, { recursive: true });
    await fs.mkdir(path.join(fakeHome, ".codex"), { recursive: true });
    // realpath: node resolves the script's own path (/var → /private/var on macOS)
    ROOT_DIR = path.join(await fs.realpath(tmpDir), "package");
    SCRIPT = path.join(ROOT_DIR, "scripts", "postinstall.js");
    await copyPackage(ROOT_DIR);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("registers MCP in ~/.claude.json", async () => {
    await fs.writeFile(claudeJson, "{}", "utf8");

    const { code } = await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    expect(code).toBe(0);

    const config = JSON.parse(await fs.readFile(claudeJson, "utf8"));
    expect(config.mcpServers).toBeDefined();
    expect(config.mcpServers["karajan-mcp"]).toBeDefined();
    expect(config.mcpServers["karajan-mcp"].command).toBe("node");
    expect(config.mcpServers["karajan-mcp"].args[0]).toContain("src/mcp/server.js");
    // The deprecated KJ_HOME input is honoured but written under the current name.
    expect(config.mcpServers["karajan-mcp"].env.KARAJAN_HOME).toBe("/tmp/kj-test-home");
    expect(config.mcpServers["karajan-mcp"].env.KJ_HOME).toBeUndefined();
  });

  // KJC-BUG-0179 (#1730): after every `kj update` the registration pointed at
  // <package>/.karajan (wiped on reinstall) and dropped the user's env.
  describe("home resolution — KJC-BUG-0179", () => {
    it("defaults to ~/.karajan, never the package dir, and writes KARAJAN_HOME", async () => {
      await fs.writeFile(claudeJson, "{}", "utf8");

      const { code } = await runScript({ HOME: fakeHome });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env.KARAJAN_HOME).toBe(path.join(fakeHome, ".karajan"));
      expect(entry.env.KJ_HOME).toBeUndefined();
      const toml = await fs.readFile(codexConfig, "utf8");
      expect(toml).toContain(`KARAJAN_HOME = ${tomlPath(path.join(fakeHome, ".karajan"))}`);
      expect(toml).not.toContain("KJ_HOME");
    });

    it("honours KARAJAN_HOME from the environment", async () => {
      const { code } = await runScript({ HOME: fakeHome, KARAJAN_HOME: "/tmp/kj-env-home" });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env.KARAJAN_HOME).toBe("/tmp/kj-env-home");
    });

    it("keeps the home and the other env keys the user set on the existing entry", async () => {
      await fs.writeFile(claudeJson, JSON.stringify({
        mcpServers: {
          "karajan-mcp": {
            type: "stdio", command: "node", args: ["/old/install/src/mcp/server.js"],
            env: { KARAJAN_HOME: "/home/someone/.karajan", KJ_SONAR_TOKEN: "keep-me" }
          }
        }
      }), "utf8");

      const { code } = await runScript({ HOME: fakeHome });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env).toEqual({ KARAJAN_HOME: "/home/someone/.karajan", KJ_SONAR_TOKEN: "keep-me" });
      expect(entry.args[0]).toBe(path.join(ROOT_DIR, "src", "mcp", "server.js"));
    });

    it("replaces a stale self-inflicted package-dir KJ_HOME with ~/.karajan", async () => {
      await fs.writeFile(claudeJson, JSON.stringify({
        mcpServers: {
          "karajan-mcp": { command: "node", args: ["/usr/lib/node_modules/karajan-code/src/mcp/server.js"],
            env: { KJ_HOME: "/usr/lib/node_modules/karajan-code/.karajan" } }
        }
      }), "utf8");

      const { code } = await runScript({ HOME: fakeHome });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env).toEqual({ KARAJAN_HOME: path.join(fakeHome, ".karajan") });
    });

    // KJC-BUG-0181: a linked install (npm link / source tree) has no
    // node_modules in its path — its own `.karajan` is the same stale default.
    it("replaces a stale home inside a LINKED package dir too, keeping the other env keys", async () => {
      await fs.writeFile(claudeJson, JSON.stringify({
        mcpServers: {
          "karajan-mcp": { command: "node", args: [path.join(ROOT_DIR, "src", "mcp", "server.js")],
            env: { KJ_HOME: path.join(ROOT_DIR, ".karajan"), KJ_LOG_LEVEL: "debug" } }
        }
      }), "utf8");

      const { code } = await runScript({ HOME: fakeHome });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env).toEqual({ KJ_LOG_LEVEL: "debug", KARAJAN_HOME: path.join(fakeHome, ".karajan") });
    });

    // KJC-BUG-0404: the .karajan of a git working tree is a project's own state (ADR 0032),
    // never a Karajan home; used as one, every project's home data landed in that repo.
    it("never takes a repo's .karajan as the home, from the existing entry or the registry", async () => {
      const repo = path.join(tmpDir, "some-repo");
      await fs.mkdir(path.join(repo, ".git"), { recursive: true });
      await fs.mkdir(path.join(fakeHome, ".karajan"), { recursive: true });
      await fs.writeFile(path.join(fakeHome, ".karajan", "instances.json"),
        JSON.stringify({ instances: { default: { kjHome: path.join(repo, ".karajan") } } }), "utf8");
      await fs.writeFile(claudeJson, JSON.stringify({
        mcpServers: { "karajan-mcp": { command: "node", args: ["x"], env: { KARAJAN_HOME: path.join(repo, ".karajan") } } }
      }), "utf8");

      const { code, stderr } = await runScript({ HOME: fakeHome });
      expect(code).toBe(0);

      const entry = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"];
      expect(entry.env.KARAJAN_HOME).toBe(path.join(fakeHome, ".karajan"));
      expect(stderr).toMatch(/some-repo[\\/]\.karajan is a project's \.karajan, not a Karajan home/);
    });

    // HU-5558: a copy of the package with kj's real migrations; a custom home and the default one, each governing a repo
    // whose .gitignore still re-includes the shared kj.config.yml; and a Claude entry that records the custom home.
    const reinclude = ".karajan/*\n!.karajan/kj.config.yml\n";
    async function installWithGovernedHomes() {
      const pkg = path.join(tmpDir, "full-package");
      const [customHome, defaultHome] = [path.join(tmpDir, "custom-home"), path.join(fakeHome, ".karajan")];
      await copyPackage(pkg);
      await fs.symlink(path.join(REPO_DIR, "src"), path.join(pkg, "src"), "junction"); // the real migrations
      const governedRepo = async (home, name) => {
        const repo = path.join(tmpDir, name);
        execFileSync("git", ["init", "-q", repo]);
        await fs.writeFile(path.join(repo, ".gitignore"), reinclude, "utf8");
        await fs.mkdir(home, { recursive: true });
        await fs.writeFile(path.join(home, "trusted-repos.json"), JSON.stringify({ [path.join(repo, ".git")]: { digest: null, at: "2026-12-08T00:00:00.000Z", how: "asked" } }), "utf8");
        return repo;
      };
      const repos = [await governedRepo(customHome, "custom-repo"), await governedRepo(defaultHome, "default-repo")];
      await fs.writeFile(claudeJson, JSON.stringify({ mcpServers: { "karajan-mcp": { command: "node", args: ["x"], env: { KARAJAN_HOME: customHome } } } }), "utf8");
      const gitignores = () => Promise.all(repos.map((repo) => fs.readFile(path.join(repo, ".gitignore"), "utf8")));
      return { script: path.join(pkg, "scripts", "postinstall.js"), customHome, defaultHome, gitignores };
    }

    // HU-5558 (PR #5596): the install pass migrates the home the registration resolved, not kj's default one,
    // also when the install inherits VITEST (kj's default is then an isolated home).
    it.each([["the shell sets none", {}], ["the install inherits VITEST", { VITEST: "true" }]])("migrates the projects of the home the existing entry records when %s, and leaves the default home alone", async (_label, env) => {
      const { script, customHome, defaultHome, gitignores } = await installWithGovernedHomes();

      const { code } = await runScript({ HOME: fakeHome, ...env }, script);

      expect(code).toBe(0);
      expect(await gitignores()).toEqual([".karajan/*\n", reinclude]);
      await expect(fs.access(path.join(customHome, "migrations.json"))).resolves.toBeUndefined();
      await expect(fs.access(path.join(defaultHome, "migrations.json"))).rejects.toThrow();
    });

    // HU-5558 (review of PR #5596): the home is resolved before ~/.claude.json is written, so a file kj can read but not
    // write keeps the home its entry records for Codex and the install pass; only the message leaves Claude Code out.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("when the Claude config cannot be written, Codex and the install pass still take the custom home its entry records", async () => {
      const { script, customHome, gitignores } = await installWithGovernedHomes();
      const entry = await fs.readFile(claudeJson, "utf8");
      await fs.chmod(fakeHome, 0o555); // the file reads, but its atomic write cannot create its temp file beside it

      const { code, stdout, stderr } = await runScript({ HOME: fakeHome }, script);
      await fs.chmod(fakeHome, 0o755);

      expect(code).toBe(0);
      expect(await fs.readFile(claudeJson, "utf8")).toBe(entry);
      expect(stderr).toContain(`${claudeJson} left untouched (EACCES`);
      expect(stdout).toContain("karajan-mcp registered in Codex.");
      expect(await fs.readFile(codexConfig, "utf8")).toContain(`KARAJAN_HOME = ${tomlPath(customHome)}`);
      expect(await gitignores()).toEqual([".karajan/*\n", reinclude]);
    });

    // HU-5558: with no home named anywhere, the default is kj's own, isolated under vitest, never ~/.karajan.
    it("under an inherited VITEST with no home named, both registrations record kj's isolated home", async () => {
      const childTmp = path.join(tmpDir, "child-tmp");
      await fs.mkdir(childTmp, { recursive: true });

      const { code } = await runScript({ HOME: fakeHome, VITEST: "true", TMPDIR: childTmp, TMP: childTmp, TEMP: childTmp });

      expect(code).toBe(0);
      const registered = JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"].env.KARAJAN_HOME;
      expect(path.relative(childTmp, registered)).toMatch(/^karajan-vitest-[^\\/]+[\\/]\.karajan$/);
      expect(await fs.readFile(codexConfig, "utf8")).toContain(`KARAJAN_HOME = ${tomlPath(registered)}`);
    });
  });

  it("preserves existing MCP servers in ~/.claude.json", async () => {
    const existing = {
      mcpServers: {
        "other-mcp": { command: "node", args: ["/other/server.js"] }
      }
    };
    await fs.writeFile(claudeJson, JSON.stringify(existing), "utf8");

    const { code } = await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    expect(code).toBe(0);

    const config = JSON.parse(await fs.readFile(claudeJson, "utf8"));
    expect(config.mcpServers["other-mcp"]).toBeDefined();
    expect(config.mcpServers["karajan-mcp"]).toBeDefined();
  });

  it("registers MCP in Codex config.toml", async () => {
    const { code } = await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    expect(code).toBe(0);

    const toml = await fs.readFile(codexConfig, "utf8");
    expect(toml).toContain("# BEGIN karajan-mcp");
    expect(toml).toContain("# END karajan-mcp");
    expect(toml).toContain('[mcp_servers."karajan-mcp"]');
    expect(toml).toContain("src/mcp/server.js");
  });

  it("is idempotent — running twice does not duplicate entries", async () => {
    await fs.writeFile(claudeJson, "{}", "utf8");

    await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });

    const config = JSON.parse(await fs.readFile(claudeJson, "utf8"));
    const mcpKeys = Object.keys(config.mcpServers);
    const karajanEntries = mcpKeys.filter((k) => k === "karajan-mcp");
    expect(karajanEntries).toHaveLength(1);

    const toml = await fs.readFile(codexConfig, "utf8");
    const beginCount = (toml.match(/# BEGIN karajan-mcp/g) || []).length;
    expect(beginCount).toBe(1);
  });

  // HU-5142: kj only manages its own marked block; anything else is the user's to fix.
  it.each([
    ["a broken entry", '[mcp_servers."karajan-mcp"]\ncommand = "node"\n# END karajan-mcp\n\n# BEGIN karajan-mcp\n# END karajan-mcp\n'],
    ["a string that only mentions it", 'prompt = "use karajan-mcp"\n']
  ])("leaves a Codex config with %s untouched, says how to fix it and still registers Claude", async (_label, toml) => {
    await fs.writeFile(codexConfig, toml, "utf8");

    const { code, stdout, stderr } = await runScript({ HOME: fakeHome });
    expect(code).toBe(0);

    expect(await fs.readFile(codexConfig, "utf8")).toBe(toml);
    expect(stderr).toContain("has a karajan-mcp entry kj did not write (or a broken one): not touching it");
    expect(stderr).toContain(`KJ_REGISTER_MCP=1 node ${path.join(ROOT_DIR, "scripts", "postinstall.js")}`);
    expect(stderr).toContain('# BEGIN karajan-mcp\n[mcp_servers."karajan-mcp"]');
    expect(stdout).toContain("registered in Claude Code.");
    expect(stdout).not.toContain("Codex");
    expect(JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"]).toBeDefined();
  });

  // HU-5207: only a missing file means "no config"; anything else is the user's and stays as it is.
  it.each(["{ broken", "[]", "null", '{"mcpServers":[]}', '{"mcpServers":null}'])("leaves a ~/.claude.json holding %s byte for byte, and still registers Codex", async (text) => {
    await fs.writeFile(claudeJson, text, "utf8");

    const { code, stdout, stderr } = await runScript({ HOME: fakeHome });

    expect(code).toBe(0);
    expect(await fs.readFile(claudeJson, "utf8")).toBe(text);
    expect(stderr).toMatch(/^karajan-mcp: .*\.claude\.json left untouched.*KJ_REGISTER_MCP=1 node .*postinstall\.js.*\n$/);
    expect(stdout).toContain("registered in Codex.");
    expect(await fs.readFile(codexConfig, "utf8")).toContain("# BEGIN karajan-mcp");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0).each([".claude.json", ".codex/config.toml"])("does not replace a %s it has no permission to read", async (name) => {
    const file = path.join(fakeHome, name);
    await fs.writeFile(file, "{}", { mode: 0o000 });

    const { code, stderr } = await runScript({ HOME: fakeHome });
    await fs.chmod(file, 0o600);

    expect(code).toBe(0);
    expect(await fs.readFile(file, "utf8")).toBe("{}");
    expect(stderr).toContain(`${file} left untouched (EACCES`);
  });

  it("creates ~/.claude.json if it does not exist", async () => {
    const { code } = await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    expect(code).toBe(0);

    const config = JSON.parse(await fs.readFile(claudeJson, "utf8"));
    expect(config.mcpServers["karajan-mcp"]).toBeDefined();
  });

  it("exits 0 even if writing fails", async () => {
    // Make .claude.json a directory to cause write failure
    await fs.mkdir(claudeJson, { recursive: true });

    const { code } = await runScript({ HOME: fakeHome, KJ_HOME: "/tmp/kj-test-home" });
    expect(code).toBe(0);
  });

  // KJC-BUG-0474 (#3128): `npm ci` in a lane (a git worktree, whose .git is a file) ran this
  // script and pointed every session of the machine at that lane's server.
  it("from a git worktree (a kj lane) it registers nothing, in Claude Code or Codex", async () => {
    const lane = path.join(tmpDir, "lane");
    await copyPackage(lane);
    await fs.writeFile(path.join(lane, ".git"), "gitdir: /repo/.git/worktrees/lane\n");
    await fs.writeFile(claudeJson, "{}", "utf8");
    const merged = { ...process.env, HOME: fakeHome };
    delete merged.KARAJAN_HOME;
    delete merged.KJ_HOME;
    const result = await new Promise((resolve) => {
      const child = spawn("node", [path.join(lane, "scripts", "postinstall.js")], { cwd: lane, env: merged });
      let stderr = "";
      child.stderr.on("data", (d) => { stderr += d; });
      child.on("close", (code) => resolve({ code, stderr }));
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/not registered from a git worktree/);
    expect(JSON.parse(await fs.readFile(claudeJson, "utf8"))).toEqual({});
    await expect(fs.access(codexConfig)).rejects.toThrow();
  });

  // HU-5142: a clone or dev checkout running `npm ci` must not point the machine at itself.
  it("outside a global install it registers nothing and says so", async () => {
    await fs.writeFile(claudeJson, "{}", "utf8");
    const result = await runScript({ HOME: fakeHome, npm_config_global: null, KJ_REGISTER_MCP: null });
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/not registered \(not a global install; set KJ_REGISTER_MCP=1/);
    expect(JSON.parse(await fs.readFile(claudeJson, "utf8"))).toEqual({});
    await expect(fs.access(codexConfig)).rejects.toThrow();
  });

  // A crashing postinstall breaks every install of kj: `npm ci` can run it before smol-toml resolves.
  it.each([
    ["not a global install", null, /^karajan-mcp: not registered \(not a global install.*\n$/],
    ["a global install", "true", /^karajan-mcp: registration failed: .*smol-toml.*\n$/]
  ])("with smol-toml unresolvable, %s exits 0 with one line and writes nothing", async (_label, global, line) => {
    await fs.rm(path.join(ROOT_DIR, "node_modules"), { recursive: true, force: true });
    await fs.writeFile(claudeJson, "{}", "utf8");

    const result = await runScript({ HOME: fakeHome, npm_config_global: global, KJ_REGISTER_MCP: null });

    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(line);
    expect(await fs.readFile(claudeJson, "utf8")).toBe("{}");
    await expect(fs.access(codexConfig)).rejects.toThrow();
  });

  it("KJ_REGISTER_MCP=1 registers a non-global copy", async () => {
    await fs.writeFile(claudeJson, "{}", "utf8");
    await runScript({ HOME: fakeHome, npm_config_global: null, KJ_REGISTER_MCP: "1" });
    expect(JSON.parse(await fs.readFile(claudeJson, "utf8")).mcpServers["karajan-mcp"]).toBeDefined();
  });

  it("KJ_REGISTER_MCP=0 suppresses registration even during a global install", async () => {
    await fs.writeFile(claudeJson, "{}", "utf8");
    const result = await runScript({ HOME: fakeHome, npm_config_global: "true", KJ_REGISTER_MCP: "0" });
    expect(result.code).toBe(0);
    expect(JSON.parse(await fs.readFile(claudeJson, "utf8"))).toEqual({});
    await expect(fs.access(codexConfig)).rejects.toThrow();
  });
});
