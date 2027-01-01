import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeSonar } from "../fixtures/fake-sonar-server.js";
import { makeScenarioProject } from "../../scenarios/helpers/scenario-project.js";
import { ADMIN_PASSWORD, fakeToken, isolatePath, sonarServer } from "../../scenarios/helpers/sonar-project.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const SCANNER = path.resolve(HERE, "..", "..", "scenarios", "helpers", "fake-sonar-scanner.js");
const FAKE_TOOL = path.join(HERE, "fake-journey-tool.js");
const OFFLINE = `data:text/javascript,${encodeURIComponent('const real = globalThis.fetch; globalThis.fetch = async (url, options) => { const own = process.env.KJ_FAKE_ORIGIN; if (own && String(url).startsWith(own + "/")) return real(url, options); throw new Error("offline scenario"); };')}`;

const findOnHost = (name) => [path.dirname(process.execPath), ...process.env.PATH.split(path.delimiter)]
  .map((d) => path.join(d, name)).find((f) => fs.existsSync(f));

export function parseNext(output) {
  const state = /^[^\s:]+:\s*(.+)$/m.exec(output)?.[1]?.trim() ?? null;
  const first = /^first:\s*((?:kj|git)\s.+)$/m.exec(output)?.[1]?.trim() ?? null;
  const next = /^next:\s*((?:kj|git)\s.+)$/m.exec(output)?.[1]?.trim() ?? null;
  return { state, first, next };
}

const ENV_KEEP = new Set([
  "PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP", "TERM", "CI",
  "NODE_OPTIONS", "GIT_CONFIG_GLOBAL", "KARAJAN_HOME", "KJ_NO_UPDATE_CHECK",
  "KJ_FAKE_ORIGIN", "KJ_JOURNEY_FILES", "KJ_JOURNEY_LOG",
  "KJ_REAL_CURL", "GIT_ALLOW_PROTOCOL", "npm_config_offline",
]);

export async function makeJourneyProject({ initialCommit = true } = {}) {
  const state = { starting: 0, failedScans: 0, scans: 0, issues: [], token: fakeToken("good") };
  const sonar = await startFakeSonar({ respond: sonarServer(state) });
  const p = makeScenarioProject({ prefix: "kj-journey-", fakeSonar: false, initialCommit });
  const home = path.join(p.root, "home");
  const filesDir = path.join(p.root, "scenario-files");
  const logFile = path.join(p.root, "calls.jsonl");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(filesDir, { recursive: true });

  const bin = path.join(p.root, "bin");
  for (const name of ["claude", "agy", "codex", "gh"]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TOOL}" "${name}" "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, "sonar-scanner"), `#!/bin/sh\nNODE_OPTIONS= exec "${process.execPath}" "${SCANNER}" "$@"\n`, { mode: 0o755 });
  for (const tool of ["npx", "which"]) {
    const real = findOnHost(tool);
    if (real) fs.symlinkSync(fs.realpathSync(real), path.join(bin, tool));
  }

  isolatePath(p);
  fs.unlinkSync(path.join(bin, "curl"));
  for (const name of ["curl", "wget"]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TOOL}" "${name}" "$@"\n`, { mode: 0o755 });
  }
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  Object.assign(p.env, {
    HOME: home,
    LANG: "C.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null",
    KJ_FAKE_ORIGIN: sonar.url,
    KJ_JOURNEY_FILES: filesDir,
    KJ_JOURNEY_LOG: logFile,
    KJ_REAL_CURL: findOnHost("curl"),
    GIT_ALLOW_PROTOCOL: "file",
    npm_config_offline: "true",
    NODE_OPTIONS: [p.env.NODE_OPTIONS, `--import=${OFFLINE}`].filter(Boolean).join(" "),
  });
  for (const key of Object.keys(p.env)) {
    if (!ENV_KEEP.has(key)) delete p.env[key];
  }

  fs.writeFileSync(path.join(p.kjHome, "sonar.token"), fakeToken("good"));
  fs.writeFileSync(path.join(p.kjHome, "sonar.admin-password"), ADMIN_PASSWORD);
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), [
    "rag:",
    "  exclude: ['**']",
    "sonarqube:",
    `  host: ${sonar.url}`,
    "  project_key: scn",
    "  scanner:",
    "    command: native",
    "roles:",
    "  coder:",
    "    provider: claude",
    "  reviewer:",
    "    provider: codex",
    "  tester:",
    "    provider: agy",
    "  solomon:",
    "    provider: agy",
    "",
  ].join("\n"));

  fs.writeFileSync(path.join(p.dir, "package.json"), `${JSON.stringify({
    name: "journey", version: "1.0.0", private: true, type: "module",
    scripts: { test: "vitest run" }, devDependencies: { vitest: "^4.1.12" },
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(p.dir, ".gitignore"), "node_modules\n");
  fs.mkdirSync(path.join(p.dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(p.dir, "src", "seed.js"), "export const MARKER_SEED = 1;\n");
  if (initialCommit) {
    p.git("add", "package.json", ".gitignore", "src/seed.js");
    p.git("commit", "--amend", "-q", "-m", "chore: initial project");
  }
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(p.dir, "node_modules"));

  const run = (cmd, args = [], cwd = p.dir) => new Promise((done) => {
    execFile(cmd, args, { cwd, env: p.env, encoding: "utf8", timeout: 240_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout = "", stderr = "") => done({
        status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout, stderr, output: `${stdout}${stderr}${error && typeof error.code !== "number" ? error.message : ""}`,
      }));
  });
  const shell = (line, cwd = p.dir) => run("sh", ["-c", line], cwd);
  const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: p.env });
  const setFixture = (name, text) => fs.writeFileSync(path.join(filesDir, name), text);
  const calls = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

  return {
    ...p, state, run, shell, gitIn, setFixture, calls, repoRoot: REPO_ROOT,
    cleanup: async () => { p.cleanup(); await sonar.stop(); },
  };
}
