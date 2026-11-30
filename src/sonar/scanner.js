import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runCommand } from "../utils/process.js";
import { ensureSonarReady } from "./ready.js";
import { waitForAnalysis } from "./api.js";
import { resolveSonarProjectKey } from "./project-key.js";
import {
  resolveSonarHost,
  resolveSonarTokenAsync,
  resolveSonarCredentials,
} from "./config-resolver.js";

async function findNativeSonarScanner() {
  const which = await runCommand("sh", ["-c", "command -v sonar-scanner"]);
  if (which.exitCode === 0) {
    const bin = String(which.stdout || "").trim();
    if (bin) return bin;
  }
  return null;
}

export async function pickSonarScanner(scannerConfig = {}, deps = {}) {
  const find = deps.findNativeSonarScanner || findNativeSonarScanner;
  const arch = deps.arch || os.arch();
  const forced = String(scannerConfig.command || "").trim().toLowerCase();
  if (forced === "docker") return { type: "docker" };
  if (forced === "native" || forced === "sonar-scanner" || forced.endsWith("/sonar-scanner")) {
    const bin = (forced === "native" || forced === "sonar-scanner") ? await find() : forced;
    if (bin) return { type: "native", bin };
    return { type: "docker", reason: "native sonar-scanner not found on PATH" };
  }
  if (arch === "arm64") {
    const bin = await find();
    if (bin) return { type: "native", bin, reason: "ARM64 host — preferring native binary" };
  }
  return { type: "docker" };
}

/**
 * KJC-TSK-0838: the files the scanner ITSELF reports having indexed
 * (`'<path>' indexed with language '<lang>'`, emitted with sonar.verbose).
 * Paths are relative to the scanned base dir. This is the proof of coverage:
 * what the engine saw, not what the config claims it should see.
 * @param {string} scanOutput @returns {Set<string>}
 */
export function indexedFilesFrom(scanOutput) {
  const files = new Set();
  for (const m of String(scanOutput || "").matchAll(/'([^']+)' indexed with language '/g)) files.add(m[1]);
  return files;
}

/**
 * KJC-BUG-0225 — `.git` es un fichero (no un directorio) en un worktree
 * enlazado y en un submodulo: exactamente los dos casos que JGit no sabe abrir.
 * Sin proceso y sin depender de que git responda.
 */
export function isLinkedWorktree(dir) {
  try {
    return fs.statSync(path.join(dir, ".git")).isFile();
  } catch {
    return false; // sin .git no hay SCM que desactivar
  }
}

/**
 * KJC-BUG-0225 (issue #1839) — dentro de un carril de `kj worktree start`, el
 * plugin SCM del scanner (JGit) no sabe abrir un worktree enlazado (`.git` es
 * un fichero que apunta a `.git/worktrees/<carril>`) y revienta el analisis
 * entero. El pre-gate lo reportaba como "UNAVAILABLE" y la ejecucion seguia:
 * todo cambio hecho como el metodo manda, un carril por tarea, se quedaba sin
 * quality gate y sin un rojo que lo dijera.
 *
 * Se desactiva SOLO el SCM, que en un carril no aporta nada (alimenta blame y
 * asignacion de autoria); las reglas, la cobertura y el resto del analisis se
 * quedan exactamente igual.
 *
 * @param {string} projectKey
 * @param {object} scanner  config del scanner (scm_disabled lo fuerza siempre)
 * @param {{linkedWorktree?: boolean}} [where]
 */
export function buildScannerOpts(projectKey, scanner = {}, where = {}) {
  const opts = [`-Dsonar.projectKey=${projectKey}`];
  if (scanner.scm_disabled || where.linkedWorktree) opts.push("-Dsonar.scm.disabled=true");
  // KJC-TSK-0838: verbose is what makes the scanner name every indexed file.
  if (scanner.verbose) opts.push("-Dsonar.verbose=true");
  if (scanner.project_name) opts.push(`-Dsonar.projectName=${scanner.project_name}`);
  if (scanner.sources) opts.push(`-Dsonar.sources=${scanner.sources}`);
  if (scanner.tests) opts.push(`-Dsonar.tests=${scanner.tests}`);
  if (scanner.exclusions) opts.push(`-Dsonar.exclusions=${scanner.exclusions}`);
  if (scanner.test_inclusions) opts.push(`-Dsonar.test.inclusions=${scanner.test_inclusions}`);
  if (scanner.coverage_exclusions) opts.push(`-Dsonar.coverage.exclusions=${scanner.coverage_exclusions}`);
  if (scanner.javascript_lcov_report_paths) {
    opts.push(`-Dsonar.javascript.lcov.reportPaths=${scanner.javascript_lcov_report_paths}`);
  }
  if (scanner.jacoco_xml_report_paths) {
    opts.push(`-Dsonar.coverage.jacoco.xmlReportPaths=${scanner.jacoco_xml_report_paths}`);
  }
  const rules = scanner.disabled_rules || [];
  if (rules.length > 0) {
    // KJC-BUG-0139: the list property is declared ONCE — one `multicriteria=`
    // per rule was last-wins, silently un-ignoring every rule but the final one.
    opts.push(`-Dsonar.issue.ignore.multicriteria=${rules.map((_, i) => `e${i + 1}`).join(",")}`);
    rules.forEach((rule, i) => {
      opts.push(
        `-Dsonar.issue.ignore.multicriteria.e${i + 1}.ruleKey=${rule}`,
        `-Dsonar.issue.ignore.multicriteria.e${i + 1}.resourceKey=**/*`
      );
    });
  }
  return opts.join(" ");
}

// The folders are checked in the scanned directory (baseDir), not in process.cwd().
function normalizeScannerConfig(scanner = {}, baseDir = process.cwd()) {
  const out = { ...scanner };
  if (typeof out.sources === "string" && out.sources.trim()) {
    const existing = out.sources
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((entry) => fs.existsSync(path.resolve(baseDir, entry)));

    if (existing.length > 0) {
      out.sources = existing.join(",");
    }
  }
  return out;
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch { /* invalid JSON */
    return null;
  }
}

async function validateAdminCredentials(host, user, password) {
  const res = await runCommand("curl", [
    "-sS",
    "-u",
    `${user}:${password}`,
    `${host}/api/authentication/validate`
  ]);
  if (res.exitCode !== 0) return false;
  const parsed = parseJsonSafe(res.stdout);
  return Boolean(parsed?.valid);
}

async function generateUserToken(host, user, password) {
  const tokenName = `karajan-${Date.now()}`;
  const res = await runCommand("curl", [
    "-sS",
    "-u",
    `${user}:${password}`,
    "-X",
    "POST",
    "--data-urlencode",
    `name=${tokenName}`,
    `${host}/api/user_tokens/generate`
  ]);
  if (res.exitCode !== 0) return null;
  const parsed = parseJsonSafe(res.stdout);
  return parsed?.token || null;
}

function coverageConfig(config) {
  return config?.sonarqube?.coverage || {};
}

// One check per report kind: every configured path must exist (HU-4073: lcov and jacoco may both be set).
function checkReportExists(reportPaths, scannerKey, label, blockOnFailure, stdout = "") {
  if (!reportPaths) return { ok: true, scannerPatch: {} };
  const missing = reportPaths.split(",").map((p) => p.trim()).filter((p) => p && !fs.existsSync(p));
  if (missing.length === 0) return { ok: true, scannerPatch: { [scannerKey]: reportPaths } };
  if (blockOnFailure) {
    return { ok: false, exitCode: 1, stdout, stderr: `Configured ${label} report path does not exist: ${missing.join(", ")}` };
  }
  return { ok: true, scannerPatch: {} };
}

function checkReportsExist(lcovPath, jacocoPaths, blockOnFailure, stdout = "") {
  const lcov = checkReportExists(lcovPath, "javascript_lcov_report_paths", "lcov", blockOnFailure, stdout);
  if (!lcov.ok) return lcov;
  const jacoco = checkReportExists(jacocoPaths, "jacoco_xml_report_paths", "jacoco XML", blockOnFailure, stdout);
  if (!jacoco.ok) return jacoco;
  return { ok: true, scannerPatch: { ...lcov.scannerPatch, ...jacoco.scannerPatch } };
}

function handleCoverageNoCommand(lcovPath, jacocoPaths, blockOnFailure) {
  if (!lcovPath && !jacocoPaths) {
    return {
      ok: false, exitCode: 1, stdout: "",
      stderr: "Sonar coverage is enabled but neither coverage.command nor coverage.lcov_report_path nor coverage.jacoco_xml_report_paths is configured."
    };
  }
  return checkReportsExist(lcovPath, jacocoPaths, blockOnFailure);
}

async function maybeRunCoverage(config) {
  const coverage = coverageConfig(config);
  if (!coverage.enabled) return { ok: true, scannerPatch: {} };

  const lcovPath = String(coverage.lcov_report_path || "").trim();
  const jacocoPaths = String(coverage.jacoco_xml_report_paths || "").trim();
  const blockOnFailure = coverage.block_on_failure !== false;

  if (!String(coverage.command || "").trim()) {
    return handleCoverageNoCommand(lcovPath, jacocoPaths, blockOnFailure);
  }

  const command = String(coverage.command || "").trim();
  const timeout = Number(coverage.timeout_ms) > 0 ? Number(coverage.timeout_ms) : 5 * 60 * 1000;
  // KJC-BUG-0427: a plain shell in kj's environment; a login one may rewrite PATH.
  const run = await runCommand("bash", ["-c", command], { timeout });

  if (run.exitCode !== 0) {
    if (blockOnFailure) {
      return { ok: false, exitCode: run.exitCode, stdout: run.stdout || "", stderr: run.stderr || "Coverage command failed" };
    }
    return { ok: true, scannerPatch: {} };
  }

  return checkReportsExist(lcovPath, jacocoPaths, blockOnFailure, run.stdout || "");
}

export async function resolveSonarTokenWithFallback(config, apiHost) {
  // KJC-BUG-0350: the async resolver also reads the token the bootstrap persisted.
  const explicitToken = await resolveSonarTokenAsync(config);
  if (explicitToken) return explicitToken;

  const { user: adminUser, passwords } = await resolveSonarCredentials(config);
  if (!adminUser || passwords.length === 0) return null;

  for (const password of passwords) {
    const valid = await validateAdminCredentials(apiHost, adminUser, password);
    if (!valid) continue;
    const token = await generateUserToken(apiHost, adminUser, password);
    if (token) return token;
  }

  return null;
}

/**
 * KJC-BUG-0156 (issue #1543): the repo's sonar-project.properties is the
 * CANONICAL layout — kj's -D opts override it on the scanner CLI, so when the
 * file exists kj's layout opts must stand down. The ignore rules stay: those
 * are kj's own policy, not project layout.
 */
export function respectRepoProperties(scanner = {}, props = {}) {
  if (!props.existed) return scanner;
  const kept = { ...scanner };
  for (const k of ["project_name", "sources", "tests", "exclusions", "test_inclusions", "coverage_exclusions", "javascript_lcov_report_paths", "jacoco_xml_report_paths"]) delete kept[k];
  return kept;
}

// KJC-BUG-0280 (#1979): the scanner aborts, with a stack trace, on a declared
// folder that does not exist. Only the folders the repo HAS are declared.
const SOURCE_DIRS = ["src", "lib", "app"];
const TEST_DIRS = ["tests", "test"];

/** @returns {Promise<{existed: boolean, declaredKey: string|null, written?: boolean, note?: string, nothingToScan?: string}>} */
export async function ensureSonarProjectProperties(cwd = process.cwd()) {
  const propsPath = path.join(cwd, "sonar-project.properties");
  try {
    const raw = await fsPromises.readFile(propsPath, "utf8");
    // the repo's declared key is what the server will know — kj must query THAT
    const declaredKey = raw.split("\n").map((l) => /^\s*sonar\.projectKey\s*=\s*(.+)$/.exec(l)).find(Boolean)?.[1]?.trim() ?? null;
    return { existed: true, declaredKey };
  } catch {
    // Auto-generate based on project structure
    let pkg = {};
    try {
      const raw = await fsPromises.readFile(path.join(cwd, "package.json"), "utf8");
      pkg = JSON.parse(raw);
    } catch {
      // no package.json or invalid JSON — use defaults
    }
    const existing = (dirs) => dirs.filter((d) => fs.existsSync(path.join(cwd, d)));
    const sources = existing(SOURCE_DIRS);
    const tests = existing(TEST_DIRS);
    if (sources.length === 0) {
      const wanted = SOURCE_DIRS.map((d) => `${d}/`).join(", ");
      return { existed: false, declaredKey: null, written: false, nothingToScan: `no ${wanted} folder to analyse: write a sonar-project.properties declaring sonar.sources when the code arrives` };
    }
    // KJC-BUG-0445 (#2854): nothing is written in the tree (a lane kept the file
    // untracked); the layout reaches the scanner as -D opts, under kj's config.
    const layout = {
      project_name: pkg.name || path.basename(cwd),
      sources: sources.join(","),
      ...(tests.length ? { tests: tests.join(",") } : {}),
      exclusions: "**/node_modules/**,**/dist/**,**/build/**,**/coverage/**",
    };
    const declared = [`sonar.sources=${layout.sources}`, ...(layout.tests ? [`sonar.tests=${layout.tests}`] : [])];
    const note = `sonar: no sonar-project.properties, kj scanned with ${declared.join(", ")}: commit one to own the layout`;
    return { existed: false, declaredKey: null, written: false, layout, note };
  }
}

function scanSettings(sonarConfig) {
  const rawHost = sonarConfig.host || "http://localhost:9000";
  const isLocalHost = /localhost|127\.0\.0\.1/.test(rawHost);
  return {
    rawHost,
    isExternalSonar: sonarConfig.external === true,
    scannerTimeout: Number(sonarConfig?.timeouts?.scanner_ms) > 0 ? Number(sonarConfig.timeouts.scanner_ms) : 15 * 60 * 1000,
    sonarNetwork: sonarConfig.network || "karajan_sonar_net",
    isLocalHost,
    host: isLocalHost ? rawHost.replaceAll(/localhost|127\.0\.0\.1/g, "host.docker.internal") : rawHost,
  };
}

const repoPropertiesNote = (repoProps, sonarConfig) => (repoProps.existed && sonarConfig.scanner?.sources
  ? "sonar: the repo's sonar-project.properties wins over sonarqube.scanner.sources — kj passed only its ignore rules"
  : null);

// Server up, token resolved (and exported for the scanner), coverage generated:
// the first step that fails is the scan's result.
async function prepareServer(config, rawHost) {
  const server = await ensureSonarReady({ host: rawHost, sonarqube: config?.sonarqube });
  if (!server.ok) return { failure: { ok: false, stdout: "", stderr: server.reason, exitCode: 1 } };
  const apiHost = resolveSonarHost(server.host);
  const token = await resolveSonarTokenWithFallback(config, apiHost);
  if (!token) {
    return { failure: {
      ok: false,
      stdout: "",
      stderr:
        "Unable to resolve Sonar token. Fix: (1) run 'kj init' to configure it, (2) set KJ_SONAR_TOKEN env var, or (3) add sonarqube.token to ~/.karajan/kj.config.yml.",
      exitCode: 1
    } };
  }
  process.env.KJ_SONAR_TOKEN = token;
  const coverage = await maybeRunCoverage(config);
  if (!coverage.ok) {
    return { failure: {
      ok: false,
      stdout: coverage.stdout || "",
      stderr: coverage.stderr || "Failed to generate coverage report for SonarQube",
      exitCode: coverage.exitCode || 1
    } };
  }
  return { token, coverage, apiHost, readyHost: server.host };
}

// A nested package (explicit cwd, no explicit key) scans under the key its properties declare.
function scanProjectKey(config, projectKey, cwd, repoProps) {
  if (cwd && !projectKey && repoProps.declaredKey) return repoProps.declaredKey;
  return resolveSonarProjectKey(config, { projectKey });
}

function scannerCommand(pick, { scanCwd, isLocalHost, isExternalSonar, sonarNetwork }) {
  if (pick.type === "native") return { cmd: pick.bin, args: [] };
  return {
    cmd: "docker",
    args: [
      "run",
      "--rm",
      "-v",
      `${scanCwd}:/usr/src`,
      ...(isLocalHost ? ["--add-host", "host.docker.internal:host-gateway"] : []),
      ...(isLocalHost || isExternalSonar ? [] : ["--network", sonarNetwork]),
      "-e", "SONAR_HOST_URL",
      "-e", "SONAR_TOKEN",
      "-e", "SONAR_SCANNER_OPTS",
      "sonarsource/sonar-scanner-cli"
    ]
  };
}

// KJC-BUG-0263: the scan is done when the server has processed it; whoever reads
// the issues next would otherwise get the previous analysis. Said out loud when
// the log names no task to wait for.
async function serverAnalysis(result, apiConfig) {
  const taskId = /api\/ce\/task\?id=([\w-]+)/.exec(String(result.stdout || ""))?.[1];
  if (!taskId) {
    return { ok: true, analysisNote: "sonar: the scanner log names no analysis task, so kj could not wait for the server — issues may belong to the previous analysis" };
  }
  const done = await waitForAnalysis(apiConfig, taskId);
  if (done.ok) return { ok: true, analysisNote: null };
  return { ok: false, analysisNote: `sonar: the server did not finish analysis ${taskId} (${done.status}${done.timedOut ? ", timed out" : ""}) — its issues would be the previous analysis` };
}

export async function runSonarScan(config, projectKey = null, { verbose = false, cwd = null } = {}) {
  const scanCwd = cwd || process.cwd();
  // KJC-TSK-0838 step 3 (monorepo): a nested package scans from its own
  // directory under the key its properties declare — so the proof of
  // coverage is about that package, not the root's `sonar.sources`.
  const repoProps = await ensureSonarProjectProperties(scanCwd);
  if (repoProps.nothingToScan) {
    return { ok: false, skipped: true, projectKey: null, stdout: "", stderr: `sonar: ${repoProps.nothingToScan}`, exitCode: 0 };
  }
  let effectiveProjectKey;
  try {
    effectiveProjectKey = await scanProjectKey(config, projectKey, cwd, repoProps);
  } catch (error) {
    return {
      ok: false,
      projectKey: null,
      stdout: "",
      stderr: error?.message || String(error),
      exitCode: 1
    };
  }
  const sonarConfig = config?.sonarqube || {};
  const prepared = await prepareServer(config, scanSettings(sonarConfig).rawHost);
  if (prepared.failure) return prepared.failure;
  const { token, coverage, apiHost, readyHost } = prepared;
  // HU-5156: the host that is UP (maybe a reused one) serves the whole scan.
  const { rawHost, isExternalSonar, scannerTimeout, sonarNetwork, isLocalHost, host } = scanSettings({ ...sonarConfig, host: readyHost });
  // KJC-BUG-0156: kj's -Dsonar.projectKey stays (scan and query must use the
  // SAME key), but the repo's properties own the LAYOUT from here on.
  const scannerConfig = respectRepoProperties(
    normalizeScannerConfig({
      ...repoProps.layout,
      ...sonarConfig.scanner,
      ...coverage.scannerPatch,
      ...(verbose ? { verbose: true } : {})
    }, scanCwd),
    repoProps
  );
  const note = repoPropertiesNote(repoProps, sonarConfig);

  const pick = await pickSonarScanner(sonarConfig.scanner);
  // KJC-BUG-0225: en un carril, el plugin SCM del scanner (JGit) no sabe abrir
  // el worktree enlazado y tumba el analisis entero. La senal es la causa
  // literal del error y no necesita proceso: en un worktree enlazado (y en un
  // submodulo, que JGit trata igual) `.git` es un FICHERO, no un directorio.
  const linkedWorktree = isLinkedWorktree(scanCwd);
  const env = {
    ...process.env,
    SONAR_HOST_URL: pick.type === "native" ? rawHost : host,
    SONAR_TOKEN: token || "",
    SONAR_SCANNER_OPTS: buildScannerOpts(effectiveProjectKey, scannerConfig, { linkedWorktree })
  };

  const { cmd, args } = scannerCommand(pick, { scanCwd, isLocalHost, isExternalSonar, sonarNetwork });
  const result = await runCommand(cmd, args, { timeout: scannerTimeout, env, cwd: scanCwd });
  const { ok, analysisNote } = result.exitCode === 0
    ? await serverAnalysis(result, { ...config, sonarqube: { ...sonarConfig, host: apiHost } })
    : { ok: false, analysisNote: null };
  return {
    ok,
    projectKey: effectiveProjectKey,
    cwd: scanCwd,
    scanner: pick.type,
    host: apiHost,
    note: [repoProps.note, note, analysisNote].filter(Boolean).join("; ") || null,
    stdout: result.stdout,
    // A scan that failed on the server's side says so, not with the scanner's own log.
    stderr: !ok && result.exitCode === 0 ? analysisNote : result.stderr,
    exitCode: result.exitCode
  };
}
