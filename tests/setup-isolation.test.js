// HU-2598: a shell that exports KARAJAN_HOME or KJ_HOME must not point the
// suite at the developer's real ~/.karajan.
// HU-6285: every worker gets an isolated HOME / USERPROFILE inside tmpdir so
// no test reads or writes the real ~/.claude.json or ~/.codex/config.toml.
// Each test file gets a worker home of its own from tests/setup.js and nobody
// removes it until the run ends: tests/global-setup.js removes the per-run
// folder (karajan-vitest-run-*) that holds them at teardown.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SETUP_PATH = fileURLToPath(new URL("./setup.js", import.meta.url));
const NPM_BIN = process.platform === "win32" ? "npm.cmd" : "npm";
const runNpm = (args, opts) => new Promise((resolve) => {
  execFile(NPM_BIN, args, { encoding: "utf8", shell: process.platform === "win32", timeout: 15000, ...opts }, (error, stdout = "", stderr = "") => {
    resolve({ status: error ? (typeof error.code === "number" ? error.code : 1) : 0, output: `${stdout}\n${stderr}${error && typeof error.code !== "number" ? `\n${error.message}` : ""}` });
  });
});

describe("tests/setup.js home isolation", () => {
  let shellHome;
  let envBefore;

  beforeEach(() => {
    shellHome = mkdtempSync(join(tmpdir(), "kj-shell-home-"));
    envBefore = { ...process.env };
  });

  // Re-running setup.js rewrites env (GIT_CONFIG_COUNT, …): restore all of it.
  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);
    rmSync(shellHome, { recursive: true, force: true });
  });

  it("drops KARAJAN_HOME and KJ_HOME exported before setup runs", async () => {
    process.env.KARAJAN_HOME = shellHome;
    process.env.KJ_HOME = shellHome;
    vi.resetModules();
    await import("./setup.js");
    const { getKarajanHome } = await import("../src/utils/paths.js");
    expect(process.env.KARAJAN_HOME).toBeUndefined();
    expect(process.env.KJ_HOME).toBeUndefined();
    expect(getKarajanHome()).not.toBe(shellHome);
    expect(getKarajanHome().startsWith(tmpdir())).toBe(true);
  });

  it("drops CODEX_HOME and CLAUDE_CONFIG_DIR exported before setup runs, while keeping overrides set afterwards", async () => {
    process.env.CODEX_HOME = shellHome;
    process.env.CLAUDE_CONFIG_DIR = shellHome;
    vi.resetModules();
    await import("./setup.js");

    expect(process.env.CODEX_HOME).toBeUndefined();
    expect(process.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    const childVars = JSON.parse(execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify([process.env.CODEX_HOME ?? null, process.env.CLAUDE_CONFIG_DIR ?? null]))"],
      { encoding: "utf8" },
    ));
    expect(childVars).toEqual([null, null]);

    const { codexHome, claudeConfigFile } = await import("../src/utils/agent-home.js");
    expect(codexHome()).toBe(join(homedir(), ".codex"));
    expect(claudeConfigFile()).toBe(join(homedir(), ".claude.json"));

    process.env.CODEX_HOME = shellHome;
    process.env.CLAUDE_CONFIG_DIR = shellHome;
    expect(process.env.CODEX_HOME).toBe(shellHome);
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(shellHome);
    expect(codexHome()).toBe(shellHome);
    expect(claudeConfigFile()).toBe(join(shellHome, ".claude.json"));
  });

  it("points HOME, USERPROFILE and os.homedir() at a per-worker dir inside tmpdir while keeping npm_config_cache outside it", async () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    expect(realHome).toBeTruthy();
    expect(homedir()).not.toBe(realHome);
    expect(homedir().startsWith(tmpdir())).toBe(true);
    expect(basename(dirname(homedir()))).toMatch(/^karajan-vitest-run-/);
    expect(process.env.HOME).toBe(homedir());
    expect(process.env.USERPROFILE).toBe(homedir());

    delete process.env.npm_config_cache;
    vi.resetModules();
    await import("./setup.js");
    expect(process.env.npm_config_cache).toBe(join(realHome, ".npm"));
    expect(homedir().startsWith(tmpdir())).toBe(true);
  });

  it("leaves the real ~/.claude.json and ~/.codex/config.toml untouched when a test writes under os.homedir()", () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    const realClaude = join(realHome, ".claude.json");
    const realCodex = join(realHome, ".codex", "config.toml");

    const workerClaude = join(homedir(), ".claude.json");
    const workerCodex = join(homedir(), ".codex", "config.toml");
    expect(workerClaude).not.toBe(realClaude);
    expect(workerCodex).not.toBe(realCodex);
    expect(relative(realHome, workerClaude).startsWith("..")).toBe(true);
    expect(relative(realHome, workerCodex).startsWith("..")).toBe(true);
    expect(workerClaude.startsWith(tmpdir())).toBe(true);
    expect(workerCodex.startsWith(tmpdir())).toBe(true);

    try {
      writeFileSync(workerClaude, JSON.stringify({ marker: "MARKER_CLAUDE_HU6285" }), "utf8");
      mkdirSync(join(homedir(), ".codex"), { recursive: true });
      writeFileSync(workerCodex, 'marker = "MARKER_CODEX_HU6285"\n', "utf8");

      expect(existsSync(workerClaude)).toBe(true);
      expect(existsSync(workerCodex)).toBe(true);
      expect(readFileSync(workerClaude, "utf8")).toContain("MARKER_CLAUDE_HU6285");
      expect(readFileSync(workerCodex, "utf8")).toContain("MARKER_CODEX_HU6285");
    } finally {
      rmSync(workerClaude, { force: true });
      rmSync(join(homedir(), ".codex"), { recursive: true, force: true });
    }
  });

  it("propagates the isolated home to child node processes inheriting process.env and lets explicit HOME overrides win", () => {
    const childHome = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(require('node:os').homedir())"],
      { encoding: "utf8" },
    );
    expect(childHome).toBe(homedir());
    expect(childHome).not.toBe(process.env.KJ_TEST_REAL_HOME);
    expect(childHome.startsWith(tmpdir())).toBe(true);

    const explicitHome = join(shellHome, "explicit-home");
    mkdirSync(explicitHome, { recursive: true });
    const overriddenHome = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(require('node:os').homedir())"],
      { encoding: "utf8", env: { ...process.env, HOME: explicitHome, USERPROFILE: explicitHome } },
    );
    expect(overriddenHome).toBe(explicitHome);
  });

  it("isolates doctor config-file checks to the worker home's .claude.json and .codex/config.toml", async () => {
    const realHome = process.env.KJ_TEST_REAL_HOME;
    const workerClaude = join(homedir(), ".claude.json");
    const workerCodexDir = join(homedir(), ".codex");
    const workerCodex = join(workerCodexDir, "config.toml");
    expect(relative(realHome, workerClaude).startsWith("..")).toBe(true);
    expect(relative(realHome, workerCodex).startsWith("..")).toBe(true);
    expect(workerClaude.startsWith(tmpdir())).toBe(true);
    expect(workerCodex.startsWith(tmpdir())).toBe(true);

    // Use a temporary folder with a .git directory so repair works the same
    // whether the suite runs from a linked worktree lane or a normal checkout.
    const fakeCheckout = join(shellHome, "checkout");
    mkdirSync(join(fakeCheckout, ".git"), { recursive: true });
    const correctServer = join(fakeCheckout, "src", "mcp", "server.js");
    mkdirSync(dirname(correctServer), { recursive: true });
    writeFileSync(correctServer, "// MARKER_SERVER_HU6285\n", "utf8");

    const deadServer = join(shellHome, "missing", "mcp", "server.js");
    try {
      writeFileSync(
        workerClaude,
        JSON.stringify({ mcpServers: { "karajan-mcp": { command: "node", args: [deadServer] } } }),
        "utf8",
      );
      mkdirSync(workerCodexDir, { recursive: true });
      writeFileSync(workerCodex, `[mcp_servers."karajan-mcp"]\ncommand = "node"\nargs = ["${deadServer}"]\n`, "utf8");

      const { createStaleMcpPathCheck, createCodexMcpPathCheck } = await import("../src/checks/config-files.js");
      const staleClaudeCheck = createStaleMcpPathCheck({ correct: correctServer });
      const codexMcpCheck = createCodexMcpPathCheck();

      const claudeFinding = await staleClaudeCheck.detect();
      expect(claudeFinding.ok).toBe(false);
      expect(claudeFinding.extra?.claudeJsonPath).toBe(workerClaude);
      const repair = await staleClaudeCheck.remediate({ extra: claudeFinding.extra });
      expect(repair.fixed).toBe(true);
      expect(readFileSync(workerClaude, "utf8")).not.toContain(deadServer);
      expect(readFileSync(workerClaude, "utf8")).toContain(correctServer);

      const codexFinding = await codexMcpCheck.detect();
      expect(codexFinding.ok).toBe(false);
      expect(codexFinding.detail).toContain(deadServer);
    } finally {
      rmSync(workerClaude, { force: true });
      rmSync(workerCodexDir, { recursive: true, force: true });
    }
  });

  it("overrides inherited npm registry, retry, and proxy variants case-insensitively in worker and child processes", async () => {
    process.env.NPM_CONFIG_REGISTRY = "https://registry.npmjs.org";
    process.env.Npm_Config_Registry = "https://example.invalid";
    process.env.NPM_CONFIG_FETCH_RETRIES = "5";
    process.env.Npm_Config_Fetch_Retries = "3";
    process.env.NPM_CONFIG_PROXY = "http://127.0.0.1:8888";
    process.env.Npm_Config_Https_Proxy = "http://127.0.0.1:8889";
    process.env.NO_PROXY = "internal.local";
    delete process.env.npm_config_offline;
    vi.resetModules();
    await import("./setup.js");

    expect(process.env.npm_config_registry).toBe("http://127.0.0.1:9");
    expect(process.env.npm_config_fetch_retries).toBe("0");
    expect(process.env.NPM_CONFIG_REGISTRY).toBeUndefined();
    expect(process.env.Npm_Config_Registry).toBeUndefined();
    expect(process.env.NPM_CONFIG_FETCH_RETRIES).toBeUndefined();
    expect(process.env.Npm_Config_Fetch_Retries).toBeUndefined();
    expect(process.env.NPM_CONFIG_PROXY).toBeUndefined();
    expect(process.env.Npm_Config_Https_Proxy).toBeUndefined();
    expect(process.env.npm_config_offline).toBeUndefined();
    expect(process.env.NO_PROXY.split(",")).toContain("127.0.0.1");
    expect(process.env.no_proxy.split(",")).toContain("127.0.0.1");
    expect(process.env.npm_config_noproxy).toContain("127.0.0.1");

    const childScript = `
      import { pathToFileURL } from "node:url";
      import { execFileSync } from "node:child_process";
      await import(pathToFileURL(${JSON.stringify(SETUP_PATH)}).href);
      const grandchild = execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { encoding: "utf8" });
      process.stdout.write(grandchild);
    `;
    const childEnv = {
      ...process.env,
      NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
      Npm_Config_Registry: "https://mixed.invalid",
      NPM_CONFIG_FETCH_RETRIES: "9",
      Npm_Config_Fetch_Retries: "4",
      NPM_CONFIG_PROXY: "http://127.0.0.1:8888",
      NPM_CONFIG_HTTPS_PROXY: "http://127.0.0.1:8889",
    };
    const grandchildEnv = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", childScript], { env: childEnv, encoding: "utf8" }));
    expect(grandchildEnv.npm_config_registry).toBe("http://127.0.0.1:9");
    expect(grandchildEnv.npm_config_fetch_retries).toBe("0");
    expect(grandchildEnv.NPM_CONFIG_REGISTRY).toBeUndefined();
    expect(grandchildEnv.Npm_Config_Registry).toBeUndefined();
    expect(grandchildEnv.NPM_CONFIG_FETCH_RETRIES).toBeUndefined();
    expect(grandchildEnv.Npm_Config_Fetch_Retries).toBeUndefined();
    expect(grandchildEnv.NPM_CONFIG_PROXY).toBeUndefined();
    expect(grandchildEnv.NPM_CONFIG_HTTPS_PROXY).toBeUndefined();

    const overrideOut = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(process.env.npm_config_registry ?? '')"],
      { encoding: "utf8", env: { ...process.env, npm_config_registry: "http://127.0.0.1:45678" } },
    );
    expect(overrideOut).toBe("http://127.0.0.1:45678");
  });

  it("fails immediately against the unreachable loopback registry with empty cache and never contacts registry.npmjs.org", async () => {
    const probeError = await new Promise((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: 9 });
      sock.once("connect", () => { sock.destroy(); resolve("UNEXPECTED_OPEN_PORT_9"); });
      sock.once("error", (err) => resolve(err.code));
    });
    expect(probeError).toBe("ECONNREFUSED");

    const emptyCache = join(shellHome, "empty-cache");
    const userNpmrc = join(shellHome, "user.npmrc");
    const globalNpmrc = join(shellHome, "global.npmrc");
    const isolatedCwd = join(shellHome, "pkg");
    mkdirSync(emptyCache, { recursive: true });
    mkdirSync(isolatedCwd, { recursive: true });
    writeFileSync(userNpmrc, "", "utf8");
    writeFileSync(globalNpmrc, "", "utf8");

    const startedAt = Date.now();
    const res = await runNpm(["view", "marker-uninstalled-pkg-hu6434", "--json"], {
      cwd: isolatedCwd,
      env: {
        ...process.env,
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        npm_config_cache: emptyCache,
        npm_config_userconfig: userNpmrc,
        npm_config_globalconfig: globalNpmrc,
      },
    });
    const elapsedMs = Date.now() - startedAt;

    expect(res.status).not.toBe(0);
    expect(elapsedMs).toBeLessThan(10000);
    expect(res.output).toContain("ECONNREFUSED");
    expect(res.output).toContain("127.0.0.1:9");
    expect(res.output).not.toContain("registry.npmjs.org");
  });

  it("lets an explicit local registry override win over tests/setup.js defaults", async () => {
    const requests = [];
    const server = createServer((req, res) => {
      requests.push({ method: req.method, url: req.url });
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));

    try {
      const { port } = server.address();
      const localRegistry = `http://127.0.0.1:${port}`;
      const emptyCache = join(shellHome, "local-cache");
      const userNpmrc = join(shellHome, "local-user.npmrc");
      const globalNpmrc = join(shellHome, "local-global.npmrc");
      const isolatedCwd = join(shellHome, "local-pkg");
      mkdirSync(emptyCache, { recursive: true });
      mkdirSync(isolatedCwd, { recursive: true });
      writeFileSync(userNpmrc, "", "utf8");
      writeFileSync(globalNpmrc, "", "utf8");

      const res = await runNpm(["view", "marker-local-pkg-hu6434", "--json"], {
        cwd: isolatedCwd,
        env: {
          ...process.env,
          npm_config_registry: localRegistry,
          npm_config_cache: emptyCache,
          npm_config_userconfig: userNpmrc,
          npm_config_globalconfig: globalNpmrc,
        },
      });

      expect(requests.some((r) => r.url.includes("marker-local-pkg-hu6434"))).toBe(true);
      expect(res.output).not.toContain("127.0.0.1:9");
      expect(res.output).not.toContain("registry.npmjs.org");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
