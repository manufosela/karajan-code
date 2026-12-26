// HU-5558 (ADR 0077, 0078): kj migrates the Karajan home and every existing governed project on
// install/update (postinstall, kj update), and migrates a pending project before the first kj command.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openDatabase } from "karajan-core/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustState } from "../../src/trust/store.js";
import { getKarajanHome } from "../../src/utils/paths.js";
import { performSelfUpdate } from "../../src/utils/update-check.js";

const REPO_DIR = resolve(import.meta.dirname, "../..");
const BIN_KJ = join(REPO_DIR, "bin", "kj.js");
const PKG_VERSION = JSON.parse(readFileSync(join(REPO_DIR, "package.json"), "utf8")).version;
const CHILD_TIMEOUT_MS = 60_000;
const [PI_HOME, PI_ALPHA, PI_BETA] = ["MARKER_PI_HOME", "MARKER_PI_ALPHA", "MARKER_PI_BETA"];
const [NO_TRUST, BAD_TRUST] = ["MARKER_NO_TRUST", "MARKER_BAD_TRUST"];
const [UPD_HOME, UPD_ALPHA, UPD_BETA] = ["MARKER_UPD_HOME", "MARKER_UPD_ALPHA", "MARKER_UPD_BETA"];
const [CLI_HOME, CLI_REPO, JSON_REPO] = ["MARKER_CLI_HOME", "MARKER_CLI_REPO", "MARKER_JSON_REPO"];
const [USER_HOME, ALT_HOME, VITEST_HOME] = ["MARKER_USER_HOME", "MARKER_ALT_HOME", "MARKER_VITEST_HOME"];

let tmp;
const write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, "utf8"); return file; };
const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const ymlBlock = (section, entries) => `${section}:\n${entries.map(([k, v]) => `  ${k}: ${v}\n`).join("")}`;
const linesOf = (text, needle) => text.split(/\r?\n/).filter((line) => line.includes(needle));
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const makeRepo = (name, gitignore) => {
  const dir = join(tmp, name); mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q"); git(dir, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init");
  if (gitignore !== undefined) write(join(dir, ".gitignore"), gitignore);
  return dir;
};
const copyInstallPkg = (root) => {
  mkdirSync(join(root, "scripts"), { recursive: true });
  for (const name of ["postinstall.js", "toml-value.js", "codex-mcp-block.js"]) copyFileSync(join(REPO_DIR, "scripts", name), join(root, "scripts", name));
  copyFileSync(join(REPO_DIR, "package.json"), join(root, "package.json"));
  for (const dir of ["src", "packages", "bin", "node_modules"]) symlinkSync(join(REPO_DIR, dir), join(root, dir), "junction");
};
const cleanEnv = (extra = {}) => {
  const env = { ...process.env, HOME: join(tmp, "default-home"), KARAJAN_HOME: null, KJ_HOME: null, VITEST: null, KJ_SONAR_TOKEN: null, SONAR_TOKEN: null, KJ_SONAR_ADMIN_PASSWORD: null, KJ_REGISTER_MCP: null, npm_config_global: null, GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: tmp, ...extra };
  for (const [k, v] of Object.entries(env)) if (v === null) delete env[k];
  return env;
};
const spawnNodeSync = (script, args, { cwd, env, timeout = CHILD_TIMEOUT_MS }) => {
  const res = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8", timeout });
  if (res.error?.code === "ETIMEDOUT") {
    throw new Error(`Child process ${script} killed by its ${timeout}ms time limit`, { cause: res.error });
  }
  return res;
};
const runNode = (script, args, { cwd, env, timeout = CHILD_TIMEOUT_MS } = {}) => {
  const res = spawnNodeSync(script, args, { cwd, env: cleanEnv(env), timeout });
  return { code: res.status, signal: res.signal, stdout: res.stdout ?? "", stderr: res.stderr ?? "", output: `${res.stdout ?? ""}\n${res.stderr ?? ""}` };
};
const registerRepos = async (home, dirs) => { for (const projectDir of dirs) await trustState({ projectDir, projectConfig: {}, home }); };
const seedGoverned = async (kh, tag, [h, a, b], extra = []) => {
  const homeYml = write(join(kh, "kj.config.yml"), `coder: claude\n${ymlBlock("sonarqube", [["token", h]])}`);
  const alpha = makeRepo(`repo-alpha-${tag}`, ".karajan/*\n!.karajan/kj.config.yml\n");
  const alphaYml = write(join(alpha, ".karajan", "kj.config.yml"), ymlBlock("sonarcloud", [["token", a]]));
  const broken = makeRepo(`repo-broken-${tag}`); mkdirSync(join(broken, ".gitignore"));
  const gone = makeRepo(`repo-gone-${tag}`, ".karajan/*\n!.karajan/kj.config.yml\n");
  const beta = makeRepo(`repo-beta-${tag}`, ".karajan/*\n");
  const betaYml = write(join(beta, ".karajan", "kj.config.yml"), ymlBlock("sonarqube", [["admin_password", b]]));
  await registerRepos(kh, [alpha, broken, gone, beta, ...extra]);
  rmSync(gone, { recursive: true, force: true });
  return { homeYml, alpha, alphaYml, broken, beta, betaYml };
};
const makeUpdateExec = (cwd) => vi.fn(async (cmd, args) => {
  if (cmd === "kj" && args[0] === "--version") return { stdout: `${PKG_VERSION}\n`, stderr: "" };
  if (cmd === "kj") {
    const env = { ...process.env, KARAJAN_HOME: process.env.KARAJAN_HOME || getKarajanHome() };
    const res = spawnNodeSync(BIN_KJ, args, { cwd, env, timeout: CHILD_TIMEOUT_MS });
    return { stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  }
  return { stdout: "", stderr: "" };
});
const registry = (version) => vi.fn(async () => ({ ok: true, json: async () => ({ version }), text: async () => "#!/bin/sh\n" }));

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu5558-")));
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(tmp, "gitconfig")); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1"); vi.stubEnv("XDG_CONFIG_HOME", tmp);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); });

describe("HU-5558 — migrate home and governed projects on install, update, and first command", () => {
  it("postinstall (npm i -g) migrates the home and every existing governed project, skips deleted ones, continues past failures, reports one line per project without secrets, and exits 0", async () => {
    const pkgDir = join(tmp, "pkg"), fakeHome = join(tmp, "user-home"), kh = join(fakeHome, ".karajan");
    copyInstallPkg(pkgDir);
    const plain = join(tmp, "plain-proj"); write(join(plain, ".gitignore"), ".karajan/*\n!.karajan/kj.config.yml\n");
    const clean = makeRepo("repo-clean", ".karajan/*\n");
    const { homeYml, alpha, alphaYml, broken, betaYml } = await seedGoverned(kh, "pi", [PI_HOME, PI_ALPHA, PI_BETA], [plain, clean]);

    const res = runNode(join(pkgDir, "scripts", "postinstall.js"), [], { cwd: pkgDir, env: { HOME: fakeHome, npm_config_global: "true" } });
    const [alphaLines, betaLines, plainLines, homeLines] = [linesOf(res.output, "repo-alpha-pi"), linesOf(res.output, "repo-beta-pi"), linesOf(res.output, "plain-proj"), linesOf(res.output, homeYml)];
    expect([res.code, readJson(join(kh, "sonar-credentials.json")), readFileSync(join(alpha, ".gitignore"), "utf8"), readFileSync(join(plain, ".gitignore"), "utf8")])
      .toEqual([0, { token: PI_HOME, password: PI_BETA }, ".karajan/*\n", ".karajan/*\n"]);
    expect([readFileSync(homeYml, "utf8"), readFileSync(alphaYml, "utf8"), readFileSync(betaYml, "utf8")].some((t) => [PI_HOME, PI_ALPHA, PI_BETA].some((m) => t.includes(m)))).toBe(false);
    expect([PI_HOME, PI_ALPHA, PI_BETA].some((m) => res.output.includes(m))).toBe(false);
    expect([alphaLines.length, betaLines.length, plainLines.length, homeLines.length, linesOf(res.output, "repo-clean").length, linesOf(res.output, "repo-gone-pi").length])
      .toEqual([1, 1, 1, 1, 0, 0]);
    expect([alphaLines[0], betaLines[0], plainLines[0]]).toEqual([expect.stringMatching(/\.gitignore[\s\S]*kj\.config\.yml|kj\.config\.yml[\s\S]*\.gitignore/), expect.stringContaining("kj.config.yml"), expect.stringContaining(".gitignore")]);
    expect(Object.hasOwn(readJson(join(kh, "migrations.json"))?.projects?.[realpathSync(join(broken, ".git"))] ?? {}, "2026-12-retire-kj-config-reinclude")).toBe(false);
  });

  it("postinstall migrates the home and exits 0 even when trusted-repos.json is missing or corrupt", () => {
    const pkgDir = join(tmp, "pkg"); copyInstallPkg(pkgDir);
    const homeA = join(tmp, "home-missing"), khA = join(homeA, ".karajan");
    write(join(khA, "kj.config.yml"), ymlBlock("sonarqube", [["token", NO_TRUST]]));
    const resA = runNode(join(pkgDir, "scripts", "postinstall.js"), [], { cwd: pkgDir, env: { HOME: homeA, npm_config_global: "true" } });

    const homeB = join(tmp, "home-corrupt"), khB = join(homeB, ".karajan");
    write(join(khB, "kj.config.yml"), ymlBlock("sonarqube", [["token", BAD_TRUST]]));
    write(join(khB, "trusted-repos.json"), "{ corrupt json");
    const resB = runNode(join(pkgDir, "scripts", "postinstall.js"), [], { cwd: pkgDir, env: { HOME: homeB, npm_config_global: "true" } });

    expect([resA.code, readJson(join(khA, "sonar-credentials.json")), resB.code, readJson(join(khB, "sonar-credentials.json"))])
      .toEqual([0, { token: NO_TRUST }, 0, { token: BAD_TRUST }]);
    expect([NO_TRUST, BAD_TRUST].some((m) => `${resA.output}\n${resB.output}`.includes(m))).toBe(false);
  }, 2 * CHILD_TIMEOUT_MS + 30_000);

  it.each(["npm", "sea"])("kj update (%s) migrates the home and every existing governed project, continues past a failing project, reports one line per project without secrets, and succeeds", async (channel) => {
    const kh = join(tmp, `upd-${channel}`); vi.stubEnv("KARAJAN_HOME", kh);
    const { homeYml, alpha } = await seedGoverned(kh, channel, [UPD_HOME, UPD_ALPHA, UPD_BETA]);

    const logs = [];
    const logger = { log: vi.fn((...a) => logs.push(a.join(" "))), warn: vi.fn((...a) => logs.push(a.join(" "))), error: vi.fn((...a) => logs.push(a.join(" "))) };
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { logs.push(String(chunk)); return true; });
    const result = await performSelfUpdate({ currentVersion: "0.0.1", exec: makeUpdateExec(tmp), logger, channel, fetchFn: registry(PKG_VERSION), sourceTree: false });
    errSpy.mockRestore();

    const output = logs.join("\n"), alphaLines = linesOf(output, `repo-alpha-${channel}`), betaLines = linesOf(output, `repo-beta-${channel}`);
    expect([result, readJson(join(kh, "sonar-credentials.json")), readFileSync(join(alpha, ".gitignore"), "utf8")])
      .toEqual([{ ok: true, latest: PKG_VERSION }, { token: UPD_HOME, password: UPD_BETA }, ".karajan/*\n"]);
    expect([UPD_HOME, UPD_ALPHA, UPD_BETA].some((m) => output.includes(m))).toBe(false);
    expect([alphaLines.length, betaLines.length, linesOf(output, homeYml).length, linesOf(output, `repo-gone-${channel}`).length]).toEqual([1, 1, 1, 0]);
    expect([alphaLines[0], betaLines[0]]).toEqual([expect.stringMatching(/\.gitignore[\s\S]*kj\.config\.yml|kj\.config\.yml[\s\S]*\.gitignore/), expect.stringContaining("kj.config.yml")]);
  });

  it("the first kj command in a pending project runs migrations before its own work, keeps --json stdout clean, and skips the home lock when nothing is pending", () => {
    const kh = join(tmp, "cli-home"), homeYml = write(join(kh, "kj.config.yml"), `coder: claude\n${ymlBlock("sonarqube", [["token", CLI_HOME]])}`);
    const repoA = makeRepo("repo-cli", ".karajan/*\n!.karajan/kj.config.yml\n");
    write(join(repoA, ".karajan", "kj.config.yml"), `coder: claude\n${ymlBlock("sonarqube", [["admin_password", CLI_REPO]])}`);

    const first = runNode(BIN_KJ, ["config", "--check-secrets", ".karajan/kj.config.yml"], { cwd: repoA, env: { KARAJAN_HOME: kh } });
    const aLines = linesOf(first.stderr, "repo-cli");
    expect([first.code, readJson(join(kh, "sonar-credentials.json")), readFileSync(join(repoA, ".gitignore"), "utf8")])
      .toEqual([0, { token: CLI_HOME, password: CLI_REPO }, ".karajan/*\n"]);
    expect([CLI_HOME, CLI_REPO].some((m) => first.output.includes(m))).toBe(false);
    expect([aLines.length, linesOf(first.stderr, homeYml).length]).toEqual([1, 1]);
    expect(aLines[0]).toMatch(/\.gitignore[\s\S]*kj\.config\.yml|kj\.config\.yml[\s\S]*\.gitignore/);

    const repoB = makeRepo("repo-json", ".karajan/*\n!.karajan/kj.config.yml\n");
    write(join(repoB, ".karajan", "kj.config.yml"), `coder: claude\n${ymlBlock("sonarcloud", [["token", JSON_REPO]])}`);
    const json1 = runNode(BIN_KJ, ["config", "--json"], { cwd: repoB, env: { KARAJAN_HOME: kh } });
    expect([json1.code, Boolean(JSON.parse(json1.stdout)), linesOf(json1.stderr, "repo-json").length, json1.output.includes(JSON_REPO)]).toEqual([0, true, 1, false]);

    const lockFile = join(kh, "migrations.lock.db"), ledgerFile = join(kh, "migrations.json");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${lockFile}${suffix}`, { force: true });
    const before = { ino: statSync(ledgerFile).ino, mtimeMs: statSync(ledgerFile).mtimeMs, text: readFileSync(ledgerFile, "utf8") };
    const json2 = runNode(BIN_KJ, ["config", "--json"], { cwd: repoB, env: { KARAJAN_HOME: kh } });
    expect([json2.code, Boolean(JSON.parse(json2.stdout)), existsSync(lockFile), linesOf(json2.stderr, "repo-json").length, statSync(ledgerFile).ino, statSync(ledgerFile).mtimeMs, readFileSync(ledgerFile, "utf8")])
      .toEqual([0, true, false, 0, before.ino, before.mtimeMs, before.text]);

    const db = openDatabase(lockFile);
    let json3;
    try { db.exec("BEGIN EXCLUSIVE"); json3 = runNode(BIN_KJ, ["config", "--json"], { cwd: repoB, env: { KARAJAN_HOME: kh }, timeout: 5000 }); }
    finally { try { db.exec("ROLLBACK"); } finally { db.close(); } }
    expect([json3.code, json3.signal, Boolean(JSON.parse(json3.stdout))]).toEqual([0, null, true]);
  }, 4 * CHILD_TIMEOUT_MS);

  it("under vitest or with an explicit KARAJAN_HOME, the pass touches only that home and the projects it lists, never the user's", async () => {
    const pkgDir = join(tmp, "pkg"); copyInstallPkg(pkgDir);
    const fakeUser = join(tmp, "real-user"), userKh = join(fakeUser, ".karajan");
    const userHomeText = `coder: claude\n${ymlBlock("sonarqube", [["token", USER_HOME]])}`, userGiText = ".karajan/*\n!.karajan/kj.config.yml\n";
    const userHomeYml = write(join(userKh, "kj.config.yml"), userHomeText), userRepo = makeRepo("user-repo", userGiText);
    await registerRepos(userKh, [userRepo]);

    const altKh = join(tmp, "explicit-home");
    write(join(altKh, "kj.config.yml"), `coder: claude\n${ymlBlock("sonarqube", [["token", ALT_HOME]])}`);
    const altRepo = makeRepo("alt-repo", userGiText);
    await registerRepos(altKh, [altRepo]);

    const explicitRes = runNode(join(pkgDir, "scripts", "postinstall.js"), [], { cwd: pkgDir, env: { HOME: fakeUser, KARAJAN_HOME: altKh, npm_config_global: "true" } });
    expect([explicitRes.code, readJson(join(altKh, "sonar-credentials.json")), readFileSync(join(altRepo, ".gitignore"), "utf8")]).toEqual([0, { token: ALT_HOME }, ".karajan/*\n"]);
    expect([readFileSync(userHomeYml, "utf8"), readFileSync(join(userRepo, ".gitignore"), "utf8"), existsSync(join(userKh, "migrations.json")), existsSync(join(userKh, "sonar-credentials.json"))])
      .toEqual([userHomeText, userGiText, false, false]);

    const vitestTmp = join(tmp, "vitest-tmp"), vitestRepo = makeRepo("vitest-repo", userGiText), resultFile = join(tmp, "vitest-result.json");
    mkdirSync(vitestTmp, { recursive: true });
    const isInside = (parent, target) => {
      if (!target) return false;
      const rel = relative(resolve(parent), resolve(target));
      return Boolean(rel) && !/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel);
    };

    const vitestEnv = { HOME: fakeUser, VITEST: "true", TMPDIR: vitestTmp, TMP: vitestTmp, TEMP: vitestTmp };
    const vitestPi = runNode(join(pkgDir, "scripts", "postinstall.js"), [], { cwd: pkgDir, env: { ...vitestEnv, npm_config_global: "true" } });
    expect([vitestPi.code, readFileSync(userHomeYml, "utf8"), readFileSync(join(userRepo, ".gitignore"), "utf8"), existsSync(join(userKh, "migrations.json"))])
      .toEqual([0, userHomeText, userGiText, false]);

    const runner = write(join(tmp, "vitest-update.mjs"), `
      import { spawnSync } from "node:child_process";
      import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
      import { isAbsolute, join, relative, resolve } from "node:path";
      import { trustState } from ${JSON.stringify(pathToFileURL(join(REPO_DIR, "src", "trust", "store.js")).href)};
      import { getKarajanHome } from ${JSON.stringify(pathToFileURL(join(REPO_DIR, "src", "utils", "paths.js")).href)};
      import { performSelfUpdate } from ${JSON.stringify(pathToFileURL(join(REPO_DIR, "src", "utils", "update-check.js")).href)};
      const [tmpRoot, repoDir, outFile, binKj, pkgVersion, marker] = process.argv.slice(2);
      const kh = getKarajanHome(), rel = relative(resolve(tmpRoot), resolve(kh));
      if (!rel || /^\\.\\.(?:[\\\\/]|$)/.test(rel) || isAbsolute(rel)) throw new Error(\`vitest home outside tmp: \${kh}\`);
      mkdirSync(kh, { recursive: true });
      writeFileSync(join(kh, "kj.config.yml"), \`coder: claude\\nsonarqube:\\n  token: \${marker}\\n\`, "utf8");
      await trustState({ projectDir: repoDir, projectConfig: {}, home: kh });
      const exec = async (cmd, args) => {
        if (cmd === "kj" && args[0] === "--version") return { stdout: \`\${pkgVersion}\\n\`, stderr: "" };
        if (cmd === "kj") {
          const res = spawnSync(process.execPath, [binKj, ...args], { cwd: tmpRoot, env: { ...process.env, KARAJAN_HOME: process.env.KARAJAN_HOME || getKarajanHome() }, encoding: "utf8", timeout: ${CHILD_TIMEOUT_MS} });
          if (res.error?.code === "ETIMEDOUT") throw new Error(\`Child process \${binKj} killed by its ${CHILD_TIMEOUT_MS}ms time limit\`, { cause: res.error });
          return { stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
        }
        return { stdout: "", stderr: "" };
      };
      const noop = () => {};
      const upd = await performSelfUpdate({ currentVersion: "0.0.1", exec, logger: { log: noop, warn: noop, error: noop }, channel: "npm", fetchFn: async () => ({ ok: true, json: async () => ({ version: pkgVersion }), text: async () => "#!/bin/sh\\n" }), sourceTree: false });
      const credsFile = join(kh, "sonar-credentials.json");
      writeFileSync(outFile, JSON.stringify({ kh, ok: upd.ok, creds: existsSync(credsFile) ? JSON.parse(readFileSync(credsFile, "utf8")) : null }), "utf8");
    `);
    const vitestUpd = runNode(runner, [tmp, vitestRepo, resultFile, BIN_KJ, PKG_VERSION, VITEST_HOME], { cwd: tmp, env: vitestEnv });
    const vitestOut = readJson(resultFile);
    expect([vitestUpd.code, isInside(tmp, vitestOut?.kh), vitestOut?.ok, vitestOut?.creds, readFileSync(join(vitestRepo, ".gitignore"), "utf8")])
      .toEqual([0, true, true, { token: VITEST_HOME }, ".karajan/*\n"]);
    expect([readFileSync(userHomeYml, "utf8"), readFileSync(join(userRepo, ".gitignore"), "utf8"), existsSync(join(userKh, "migrations.json")), existsSync(join(userKh, "sonar-credentials.json"))])
      .toEqual([userHomeText, userGiText, false, false]);
  }, 4 * CHILD_TIMEOUT_MS);
});

describe("HU-6144 — child process time-limit handling", () => {
  it("throws an error naming the script and time limit when a child times out instead of returning null", () => {
    const slowScript = write(join(tmp, "slow.mjs"), "setTimeout(() => {}, 30_000);\n");
    let caught;
    try { runNode(slowScript, [], { cwd: tmp, timeout: 100 }); }
    catch (err) { caught = err; }
    expect(caught?.message).toContain("killed by its 100ms time limit");
    expect(caught?.message).toContain(slowScript);
  });
});
