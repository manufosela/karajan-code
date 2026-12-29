import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runCommand } from "../utils/process.js";
import { ensureSonarReady } from "./ready.js";
import { waitForAnalysis } from "./api.js";
import { resolveSonarProjectKey, resolveSonarqubeProjectKey } from "./project-key.js";
import { resolveSonarHost, serverAddress, resolveSonarqubeToken } from "./config-resolver.js";
import { checkSonarLogin, renewSonarToken } from "./token-renewal.js";
import { planExtraSources } from "./extra-sources.js";
import { kjContainerUrl } from "./own-container.js";
import { isSonarcloudEnabled, resolveSonarcloudToken, sonarcloudHost } from "./sonarcloud.js";
import { checkSonarcloudToken, sonarcloudScope, sonarcloudTokenFix } from "./sonarcloud-scope.js";

async function findNativeSonarScanner() {
  const which = await runCommand("sh", ["-c", "command -v sonar-scanner"]);
  if (which.exitCode === 0) {
    const bin = String(which.stdout || "").trim();
    if (bin) return bin;
  }
  return null;
}

// HU-7: the image ships amd64 only, so on an ARM64 host Docker runs it emulated.
const nativeMissing = (arch) => (arch === "arm64"
  ? { type: "docker", emulated: true, reason: "native sonar-scanner not found on PATH, so the scan would run the amd64 Docker image emulated, where it can crash or run out of memory" }
  : { type: "docker", reason: "native sonar-scanner not found on PATH" });

export async function pickSonarScanner(scannerConfig = {}, deps = {}) {
  const find = deps.findNativeSonarScanner || findNativeSonarScanner;
  const arch = deps.arch || os.arch();
  const forced = String(scannerConfig.command || "").trim().toLowerCase();
  if (forced === "docker") return { type: "docker" };
  if (forced === "native" || forced === "sonar-scanner" || forced.endsWith("/sonar-scanner")) {
    const bin = (forced === "native" || forced === "sonar-scanner") ? await find() : forced;
    if (bin) return { type: "native", bin };
    return nativeMissing(arch);
  }
  if (arch === "arm64") {
    const bin = await find();
    return bin ? { type: "native", bin, reason: "ARM64 host — preferring native binary" } : nativeMissing(arch);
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
 * @param {{linkedWorktree?: boolean, organization?: string, branch?: string}} [where]
 */
export function buildScannerOpts(projectKey, scanner = {}, where = {}) {
  const opts = [`-Dsonar.projectKey=${projectKey}`];
  // HU-5657: SonarCloud's organization and the current branch, always: SonarCloud files it under its main branch only by name.
  if (where.organization) opts.push(`-Dsonar.organization=${where.organization}`);
  if (where.branch) opts.push(`-Dsonar.branch.name=${where.branch}`);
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
const entriesOnDisk = (list, baseDir) => String(list ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((entry) => entry && fs.existsSync(path.resolve(baseDir, entry)));

function normalizeScannerConfig(scanner = {}, baseDir = process.cwd()) {
  const out = { ...scanner };
  if (typeof out.sources === "string" && out.sources.trim()) {
    const existing = entriesOnDisk(out.sources, baseDir);
    if (existing.length > 0) {
      out.sources = existing.join(",");
    }
  }
  return out;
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

/** HU-5157: the configured token unless the server rejects it, else a renewed one. Throws with the cause and one step. */
export async function resolveSonarTokenWithFallback(config, apiHost) {
  // KJC-BUG-0350: the resolver also reads the token the bootstrap persisted. A reused server is another host.
  // HU-5656: SonarQube's token alone, as the login check sends it to apiHost.
  const configured = resolveSonarqubeToken({ ...config, sonarqube: { ...config?.sonarqube, host: apiHost } });
  if (configured && (await checkSonarLogin(apiHost, configured)) !== "rejected") return configured;
  return renewSonarToken(config, apiHost, configured);
}

// The scanner's 401 is the evidence, whatever the login check says: the token is renewed and the scan runs once more.
// A 401 as a status, not any 401 in the log ("line 401") nor "not authorized to", which is a permission.
const TOKEN_REJECTED = /\b(?:HTTP|error|code) 401\b|\[401\]|\b401 unauthorized\b|not authorized\./i;
async function scanWithRenewal(scan, { config, apiHost, token, cloud = false }) {
  const first = await scan(token);
  if (first.exitCode === 0 || !TOKEN_REJECTED.test(`${first.stdout}\n${first.stderr}`)) return first;
  // HU-5657: SonarCloud's token is the user's, kj never renews it.
  if (cloud) return { ...first, stderr: `SonarCloud rejected the token at ${serverAddress(apiHost)}: ${sonarcloudTokenFix()}` };
  try {
    return await scan(await renewSonarToken(config, apiHost, token));
  } catch (error) {
    return { ...first, stderr: `Unable to resolve Sonar token: ${error.message}` };
  }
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
const WANTED_DIRS = SOURCE_DIRS.map((d) => `${d}/`).join(", ");

const bareNote = (repoProps, { sources, tests }) => {
  if (!repoProps.noSourceDirs) return null;
  const declared = [`sonar.sources=${sources}`, ...(tests ? [`sonar.tests=${tests}`] : [])];
  return `sonar: no sonar-project.properties and no ${WANTED_DIRS} folder, kj scanned with ${declared.join(", ")}: commit a sonar-project.properties to own the layout`;
};

/** @returns {Promise<{existed: boolean, declaredKey: string|null, written?: boolean, note?: string, noSourceDirs?: boolean, nothingToScan?: string|null}>} */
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
    // KJC-BUG-0445 (#2854): nothing is written in the tree (a lane kept the file
    // untracked); the layout reaches the scanner as -D opts, under kj's config.
    const layout = {
      project_name: pkg.name || path.basename(cwd),
      ...(sources.length ? { sources: sources.join(",") } : {}),
      ...(tests.length ? { tests: tests.join(",") } : {}),
      exclusions: "**/node_modules/**,**/dist/**,**/build/**,**/coverage/**",
    };
    if (sources.length === 0) {
      // HU-5158: skipped only if the caller brings no code to analyse (see runSonarScan).
      return { existed: false, declaredKey: null, written: false, layout, noSourceDirs: true, nothingToScan: `no ${WANTED_DIRS} folder to analyse: write a sonar-project.properties declaring sonar.sources when the code arrives` };
    }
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
  const token = await resolveSonarTokenWithFallback(config, apiHost).catch((error) => error);
  if (token instanceof Error) return { failure: { ok: false, stdout: "", stderr: `Unable to resolve Sonar token: ${token.message}`, exitCode: 1 } };
  process.env.KJ_SONAR_TOKEN = token;
  return withCoverage(config, { token, apiHost, readyHost: server.host });
}

async function withCoverage(config, prepared) {
  const coverage = await maybeRunCoverage(config);
  if (!coverage.ok) {
    return { failure: {
      ok: false,
      stdout: coverage.stdout || "",
      stderr: coverage.stderr || "Failed to generate coverage report for SonarQube",
      exitCode: coverage.exitCode || 1
    } };
  }
  return { ...prepared, coverage };
}

// HU-5657: SonarCloud is an external server: no container, no admin login, its own token checked and never exported.
async function prepareCloud(config, host) {
  const token = resolveSonarcloudToken();
  const checked = await checkSonarcloudToken(host, token);
  if (!checked.ok) return { failure: { ok: false, stdout: "", stderr: checked.reason, exitCode: 1 } };
  return withCoverage(config, { token, apiHost: host, readyHost: host });
}

// A nested package (explicit cwd, no explicit key) scans under the key its properties declare.
function scanProjectKey(config, projectKey, cwd, repoProps) {
  if (isSonarcloudEnabled(config)) return resolveSonarProjectKey(config, { projectKey }); // HU-5657: as written
  if (cwd && !projectKey && repoProps.declaredKey) return repoProps.declaredKey;
  return resolveSonarqubeProjectKey(config, { projectKey });
}

// HU-5199: a local Sonar listens on 127.0.0.1 only, which the bridge gateway does not reach on Linux.
// How the scanner container gets to it: { url: its SONAR_HOST_URL, networkArgs: its docker run flags }.
async function dockerRoute({ rawHost, isExternalSonar, sonarNetwork, isLocalHost, host }, containerName) {
  const gateway = ["--add-host", "host.docker.internal:host-gateway"];
  if (!isLocalHost && !rawHost.includes("host.docker.internal")) return { url: host, networkArgs: isExternalSonar ? [] : ["--network", sonarNetwork] };
  const own = isExternalSonar ? null : await kjContainerUrl({ host: rawHost, name: containerName, network: sonarNetwork });
  if (own) return { url: own, networkArgs: ["--network", sonarNetwork] };
  if (["darwin", "win32"].includes(os.platform())) return { url: host, networkArgs: gateway };
  return { url: resolveSonarHost(rawHost), networkArgs: ["--network", "host"] };
}

function scannerCommand(pick, scanCwd, networkArgs) {
  if (pick.type === "native") return { cmd: pick.bin, args: [] };
  return {
    cmd: "docker",
    args: [
      "run",
      "--rm",
      "-v",
      `${scanCwd}:/usr/src`,
      ...networkArgs,
      "-e", "SONAR_HOST_URL",
      "-e", "SONAR_TOKEN",
      "-e", "SONAR_SCANNER_OPTS",
      "sonarsource/sonar-scanner-cli"
    ]
  };
}

// A report-task.txt older than the scan names a PREVIOUS analysis.
function reportedTaskId(scanCwd, startedAt) {
  const report = path.join(scanCwd, ".scannerwork", "report-task.txt");
  try {
    if (fs.statSync(report).mtimeMs < startedAt) return null;
    return /^ceTaskId=([\w-]+)\s*$/m.exec(fs.readFileSync(report, "utf8"))?.[1] ?? null;
  } catch {
    return null; // no report: the caller says there is no task to wait for
  }
}

// The server's text is untrusted: one line, no control characters, tokens or credentials in URLs.
const serverError = (message) => String(message || "no error message").split(/[\r\n]/)[0]
  .replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
  .replaceAll(/\b[a-z][\w+.-]{0,30}:\/\/[^\s/]*@\S*/gi, "[url]")
  .replaceAll(/\bsq[a-z]_\w+|\b[a-f0-9]{40}\b|\bBearer\s+\S+/gi, "[token]")
  .slice(0, 200);

// KJC-BUG-0263: the scan is done when the server has processed it; whoever reads
// the issues next would otherwise get the previous analysis, so no task is not ok.
async function serverAnalysis(result, { apiConfig, scanCwd, projectKey, host }, startedAt) {
  const taskId = /api\/ce\/task\?id=([\w-]+)/.exec(String(result.stdout || ""))?.[1] ?? reportedTaskId(scanCwd, startedAt);
  if (!taskId) {
    return { ok: false, analysisNote: "sonar: the scanner log names no analysis task and this scan wrote no .scannerwork/report-task.txt, so kj cannot wait for the server" };
  }
  const done = await waitForAnalysis(apiConfig, taskId);
  if (done.ok) return { ok: true, analysisNote: null };
  const why = done.timedOut
    ? `(${done.status}, timed out; queue: ${done.queue ?? "not readable"})`
    : `(${done.status}): ${serverError(done.errorMessage)}`;
  const step = `open ${serverAddress(host)}/project/background_tasks?id=${encodeURIComponent(projectKey)}`;
  return { ok: false, retry: !done.timedOut, analysisNote: `sonar: the server did not finish analysis ${taskId} ${why}. Fix: ${step}` };
}

// HU-5159: an analysis the server FAILED or CANCELED is scanned once more.
async function analysedScan(scan, renewal, analysis, attemptsLeft = 2) {
  const startedAt = Date.now();
  const result = await scanWithRenewal(scan, renewal);
  if (result.exitCode !== 0) return { result, ok: false, analysisNote: null };
  const done = await serverAnalysis(result, analysis, startedAt);
  if (done.retry && attemptsLeft > 1) return analysedScan(scan, renewal, analysis, attemptsLeft - 1);
  return { result, ...done };
}

// HU-5158: configured sources that are on disk are declared sources: then there is something to scan.
async function projectLayout(config, cwd) {
  const repoProps = await ensureSonarProjectProperties(cwd);
  const configured = entriesOnDisk(config?.sonarqube?.scanner?.sources, cwd);
  return repoProps.nothingToScan && configured.length ? { ...repoProps, nothingToScan: null } : repoProps;
}

const planSources =(cwd, repoProps, config, files) => planExtraSources({
  cwd, files, existed: repoProps.existed, bare: Boolean(repoProps.nothingToScan),
  scanner: normalizeScannerConfig({ ...repoProps.layout, ...config?.sonarqube?.scanner }, cwd),
});

/** HU-5163: the files (relative to cwd) a scan of cwd can analyse besides its declared sources. */
export async function addableSources(config, cwd, files) {
  return planSources(cwd, await projectLayout(config, cwd), config, files).added;
}

/** HU-5158: the files a project with no source folder, nor a configured one, is analysed from in its first scan. */
export async function bareProjectSources(config, cwd, files) {
  const repoProps = await projectLayout(config, cwd);
  return repoProps.nothingToScan ? planSources(cwd, repoProps, config, files).added : [];
}

export async function runSonarScan(config, projectKey = null, { verbose = false, cwd = null, extraSources = [] } = {}) {
  const scanCwd = cwd || process.cwd();
  // KJC-TSK-0838 step 3 (monorepo): a nested package scans from its own
  // directory under the key its properties declare — so the proof of
  // coverage is about that package, not the root's `sonar.sources`.
  const repoProps = await projectLayout(config, scanCwd);
  const extra = planSources(scanCwd, repoProps, config, extraSources);
  if (repoProps.nothingToScan && !extra.sources) {
    return { ok: false, skipped: true, projectKey: null, stdout: "", stderr: `sonar: ${repoProps.nothingToScan}`, exitCode: 0 };
  }
  let effectiveProjectKey, cloud;
  try {
    effectiveProjectKey = await scanProjectKey(config, projectKey, cwd, repoProps);
    cloud = isSonarcloudEnabled(config) ? await sonarcloudScope(config, scanCwd) : null;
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
  const prepared = cloud ? await prepareCloud(config, sonarcloudHost(config)) : await prepareServer(config, scanSettings(sonarConfig).rawHost);
  if (prepared.failure) return prepared.failure;
  const { token, coverage, apiHost, readyHost } = prepared;
  // HU-5156: the host that is UP (maybe a reused one) serves the whole scan. HU-5657: SonarCloud is reached as an external one.
  const settings = scanSettings({ ...sonarConfig, host: readyHost, ...(cloud ? { external: true } : {}) });
  const { rawHost, scannerTimeout } = settings;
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
  if (extra.sources) scannerConfig.sources = extra.sources;
  const note = repoPropertiesNote(repoProps, sonarConfig);

  const pick = await pickSonarScanner(sonarConfig.scanner);
  // KJC-BUG-0225: en un carril, el plugin SCM del scanner (JGit) no sabe abrir
  // el worktree enlazado y tumba el analisis entero. La senal es la causa
  // literal del error y no necesita proceso: en un worktree enlazado (y en un
  // submodulo, que JGit trata igual) `.git` es un FICHERO, no un directorio.
  const linkedWorktree = isLinkedWorktree(scanCwd);
  const route = pick.type === "native"
    ? { url: rawHost, networkArgs: [] }
    : await dockerRoute(settings, sonarConfig.container_name || "karajan-sonarqube");
  const env = {
    ...process.env,
    SONAR_HOST_URL: route.url,
    SONAR_SCANNER_OPTS: buildScannerOpts(effectiveProjectKey, scannerConfig, { linkedWorktree, ...cloud })
  };

  const { cmd, args } = scannerCommand(pick, scanCwd, route.networkArgs);
  const scan = (sonarToken) => runCommand(cmd, args, { timeout: scannerTimeout, env: { ...env, SONAR_TOKEN: sonarToken }, cwd: scanCwd });
  const apiConfig = { ...config, sonarqube: { ...sonarConfig, host: apiHost } };
  const { result, ok, analysisNote } = await analysedScan(scan, { config, apiHost, token, cloud: Boolean(cloud) }, { apiConfig, scanCwd, projectKey: effectiveProjectKey, host: apiHost });
  return {
    ok,
    projectKey: effectiveProjectKey,
    cwd: scanCwd,
    scanner: pick.type,
    host: apiHost,
    note: [repoProps.note, bareNote(repoProps, scannerConfig), note, analysisNote].filter(Boolean).join("; ") || null,
    stdout: result.stdout,
    // A scan that failed on the server's side says so, not with the scanner's own log.
    stderr: !ok && result.exitCode === 0 ? analysisNote : result.stderr,
    exitCode: result.exitCode
  };
}
