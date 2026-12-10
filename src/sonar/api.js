import { runCommand } from "../utils/process.js";
import { isTransientError, withRetry } from "../utils/retry.js";
import { resolveSonarqubeProjectKey } from "./project-key.js";
import { resolveSonarqubeToken } from "./config-resolver.js";
import { filterFalsePositives } from "./issue-filter.js";
import { recoverSonarToken } from "./token-recovery.js";

class SonarApiError extends Error {
  constructor(message, { url, httpStatus, hint } = {}) {
    super(message);
    this.name = "SonarApiError";
    this.url = url;
    this.httpStatus = httpStatus;
    this.hint = hint;
  }
}

function tokenFromConfig(config) {
  return resolveSonarqubeToken(config) || ""; // HU-5656: the request goes to config.sonarqube.host
}

function parseHttpResponse(stdout) {
  const lines = stdout.split("\n");
  const httpCode = Number.parseInt(lines.pop(), 10) || 0;
  const body = lines.join("\n");
  return { httpCode, body };
}

// `limit` is asked before each request (0 = none); `recover` lets a caller time the recovery.
async function sonarFetchOnce(config, urlPath, { _retriedAfterRecovery = false, logger = null, limit = () => 0, recover = recoverSonarToken } = {}) {
  const limitMs = limit();
  const token = tokenFromConfig(config);
  const url = `${config.sonarqube.host}${urlPath}`;
  const maxTime = limitMs ? ["--max-time", String(limitMs / 1000)] : [];
  const res = await runCommand("curl", ["-s", "-w", "\n%{http_code}", ...maxTime, "-u", `${token}:`, url], limitMs ? { timeout: limitMs } : {});

  if (res.exitCode !== 0) {
    const err = new SonarApiError(
      `SonarQube is not reachable at ${config.sonarqube.host}. Check that SonarQube is running ('kj sonar start').`,
      { url, hint: "Run 'kj sonar start' or verify Docker is running." }
    );
    err.httpStatus = 503;
    throw err;
  }

  const { httpCode, body } = parseHttpResponse(res.stdout);

  if (httpCode === 401) {
    // KJC-BUG-0057 (v2.19.2): try to bootstrap a fresh token via the Sonar
    // REST API and retry ONCE. If recovery still fails — or this was already
    // the retry — surface the actionable error like before.
    if (!_retriedAfterRecovery) {
      const recovery = await recover(config, logger);
      if (recovery.ok) {
        return sonarFetchOnce(config, urlPath, { _retriedAfterRecovery: true, logger, limit });
      }
      throw new SonarApiError(
        `SonarQube authentication failed (HTTP 401) and auto-recovery failed: ${recovery.reason}`,
        { url, httpStatus: 401, hint: recovery.reason }
      );
    }
    throw new SonarApiError(
      `SonarQube authentication failed (HTTP 401) even after auto-recovery. The newly generated token is also being rejected — the Sonar instance may be in an inconsistent state.`,
      { url, httpStatus: 401, hint: "Inspect the Sonar UI directly; consider 'kj sonar restart'." }
    );
  }

  if (httpCode >= 400) {
    const err = new SonarApiError(
      `SonarQube API returned HTTP ${httpCode} for ${url}.`,
      { url, httpStatus: httpCode }
    );
    err.httpStatus = httpCode;
    throw err;
  }

  return body;
}

async function sonarFetch(config, urlPath) {
  const maxAttempts = config.sonarqube?.max_scan_retries ?? 3;
  return withRetry(
    () => sonarFetchOnce(config, urlPath),
    { maxAttempts, initialBackoffMs: 2000, maxBackoffMs: 15000 }
  );
}

const CE_FINAL = new Set(["SUCCESS", "FAILED", "CANCELED"]);
const sleepMs = (ms) => new Promise((done) => setTimeout(done, ms));

const [ANALYSIS_MS, POLL_MS, DIAGNOSTIC_MS] = [600_000, 30_000, 5000];

// HU-5159: where the queue stands, from whichever endpoint the token may read; null = none.
// No retries and no token recovery: a token without the permission is a normal answer here.
async function queueState(config, taskId, componentKey) {
  const read = async (urlPath) => JSON.parse(await sonarFetchOnce(config, urlPath, { _retriedAfterRecovery: true, limit: () => DIAGNOSTIC_MS }));
  const activity = await read("/api/ce/activity_status").catch(() => null);
  if (Number.isInteger(activity?.pending)) return `${activity.pending} pending, ${Number(activity.inProgress)} in progress`;
  const own = await read(`/api/ce/component?component=${encodeURIComponent(componentKey)}`).catch(() => null);
  if (!Array.isArray(own?.queue)) return null;
  return `position ${own.queue.findIndex((t) => t.id === taskId) + 1} of ${own.queue.length}`;
}

// No retries: the next poll is the retry. A failure it may not meet again is no answer yet (null).
async function analysisTask(config, taskId, options) {
  let body;
  try {
    body = await sonarFetchOnce(config, `/api/ce/task?id=${encodeURIComponent(taskId)}`, options);
  } catch (error) {
    const code = error.httpStatus;
    const permanent = code >= 400 && code < 500 && code !== 408 && code !== 429;
    if (!permanent && (code >= 500 || isTransientError(error))) return null;
    throw error;
  }
  try { return JSON.parse(body).task || {}; } catch { return {}; }
}

/**
 * KJC-BUG-0263 — the scanner uploads the analysis and returns; the server
 * processes it in the background, and issues read before that task ends are
 * the PREVIOUS analysis. Polls /api/ce/task until it reaches a final status.
 * HU-5159: waits up to `timeoutMs`; the queue is read once, after that bound.
 * HU-5174: every poll is one request of at most 30s and never past the bound.
 * A 401 recovers the token as everywhere else (once per process): the recovery
 * is neither raced nor cancelled (a cancelled change_password could leave a
 * password nobody saved; each of its requests has its own 30s limit). Its time
 * is added to the deadline, so the total wait is `timeoutMs` plus at most one
 * recovery (the queue is read after that).
 * @returns {Promise<{ok: boolean, status: string, errorMessage?: string, timedOut?: boolean, queue?: string|null}>}
 */
export async function waitForAnalysis(config, taskId, {
  timeoutMs = Number(config.sonarqube?.timeouts?.analysis_ms) || ANALYSIS_MS,
  intervalMs = 1000, sleep = sleepMs, now = Date.now, log = (message) => process.stderr.write(`${message}\n`),
} = {}) {
  let deadline = now() + timeoutMs;
  const left = () => deadline - now();
  const poll = {
    // Never 0: for curl and runCommand that means no limit at all.
    limit: () => Math.max(1, Math.min(POLL_MS, left())),
    recover: async (...args) => {
      const start = now();
      try { return await recoverSonarToken(...args); }
      finally { deadline += now() - start; }
    },
  };
  let task = {};
  let said = false;
  while (left() > 0) {
    task = (await analysisTask(config, taskId, poll)) ?? task;
    if (CE_FINAL.has(task.status)) break;
    if (!said) log("sonar: the server is processing the analysis, kj waits");
    said = true;
    await sleep(Math.max(0, Math.min(intervalMs, left())));
  }
  const status = task.status || "UNKNOWN";
  if (CE_FINAL.has(status)) return { ok: status === "SUCCESS", status, ...(task.errorMessage ? { errorMessage: task.errorMessage } : {}) };
  const queue = await queueState(config, taskId, task.componentKey);
  return { ok: false, status, timedOut: true, queue };
}

/**
 * KJC-BUG-0226 (issue #1838) — de donde sale la clave que se CONSULTA. El
 * scanner sube el analisis con la que el repo declara en su
 * sonar-project.properties; preguntando por otra (la derivada del remote), el
 * audit acababa listando issues de repos ajenos del mismo SonarQube. Pasando
 * el directorio, la resolucion lee esa misma clave declarada.
 */
const queryCwd = (config) => config?.projectDir || process.cwd();

export async function getQualityGateStatus(config, projectKey = null) {
  const effectiveProjectKey = await resolveSonarqubeProjectKey(config, { projectKey, cwd: queryCwd(config) });
  const body = await sonarFetch(config, `/api/qualitygates/project_status?projectKey=${effectiveProjectKey}`);

  try {
    const parsed = JSON.parse(body);
    return { ok: true, status: parsed.projectStatus?.status || "ERROR", conditions: parsed.projectStatus?.conditions || [], raw: parsed };
  } catch { /* SonarQube response is not valid JSON */
    return { ok: false, status: "ERROR", conditions: [], raw: body };
  }
}

/** KJC-TSK-1051 (TEAM-E): the names of the quality profiles the project runs on. */
export async function getProjectQualityProfiles(config, projectKey = null) {
  const effectiveProjectKey = await resolveSonarqubeProjectKey(config, { projectKey, cwd: queryCwd(config) });
  const body = await sonarFetch(config, `/api/qualityprofiles/search?project=${encodeURIComponent(effectiveProjectKey)}`);
  return (JSON.parse(body).profiles ?? []).map((p) => p.name);
}

export async function getOpenIssues(config, projectKey = null) {
  const effectiveProjectKey = await resolveSonarqubeProjectKey(config, { projectKey, cwd: queryCwd(config) });
  // KJC-BUG-0339 (#2099): current SonarQube ignores projectKeys and answered with
  // every project's issues, so the audit of one repo listed others' paths. The
  // project goes in `components` (and projectKeys stays for old servers), and the
  // answer is filtered by the key too: an issue of another project never leaves.
  const key = encodeURIComponent(effectiveProjectKey);
  const body = await sonarFetch(config, `/api/issues/search?components=${key}&projectKeys=${key}&statuses=OPEN`);

  let parsedIssues = [];
  let parsedRaw = body;
  try {
    const parsed = JSON.parse(body);
    // A project key may hold colons (Maven-style): match the whole key as a prefix.
    const ownComponent = (c) => c === effectiveProjectKey || String(c ?? "").startsWith(`${effectiveProjectKey}:`);
    parsedIssues = (parsed.issues || []).filter((i) => (i.project != null ? i.project === effectiveProjectKey : ownComponent(i.component)));
    parsedRaw = parsed;
  } catch { /* SonarQube response is not valid JSON */ }

  // KJC-TSK-0416: pre-filtro de falsos positivos antes de devolver al
  // caller. El coder, audit y scan consumen lo que pasa el filtro;
  // suppressed se devuelve aparte para observabilidad.
  // v2.17.0: accepts both legacy config.sonar.false_positives (no `tool`
  // field, implicit "sonar") and the new generalised config.audit.false_positives.
  const sonarLegacy = (config?.sonar?.false_positives || []).map((r) => ({ tool: "sonar", ...r }));
  const auditRules = (config?.audit?.false_positives || []).filter((r) => (r.tool || "sonar") === "sonar");
  const taggedIssues = parsedIssues.map((i) => ({ ...i, tool: "sonar" }));
  const { kept, suppressed } = filterFalsePositives(taggedIssues, {
    extraRules: [...sonarLegacy, ...auditRules],
    projectRoot: config?.projectDir,
  });

  return {
    total: kept.length,
    issues: kept,
    suppressed,
    raw: parsedRaw,
  };
}
