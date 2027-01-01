/**
 * Check runner. Orchestrates the detect → remediate → re-verify phases for
 * a list of Check objects.
 *
 * Phase 1 (detect): executed in parallel with per-check timeout. Timeouts
 * are reported as TIMEOUT status (WARN-level), never throw.
 *
 * Phase 2 (remediate): sequential, only for failures with strategy auto or
 * prompt (and user consent for prompt). Skipped entirely when mode is
 * "check-only". Each remediation has its own timeout (5s default, 60s for
 * prompted actions like npm install).
 *
 * Phase 3 (re-verify): re-runs `detect` once for each check that was
 * remediated, to confirm the fix actually worked. If re-verify fails, the
 * status is FAIL (remediation lied).
 *
 * Runtime overrides returned by remediations are merged into `runReport.overrides`
 * for consumers (e.g. preflight → orchestrator) to apply to the active session.
 */

import { STATUS, STRATEGY } from "./types.js";
import { withTimeout, TimeoutError } from "../utils/with-timeout.js";

const DEFAULT_DETECT_TIMEOUT_MS = 5000;
const DEFAULT_REMEDIATE_TIMEOUT_MS = 60000;

/**
 * @param {import("./types.js").Check[]} checks
 * @param {{ config: Object }} ctx
 * @param {{
 *   mode?: "fix"|"check-only",
 *   yes?: boolean,
 *   onConfirm?: (describe: string) => Promise<boolean>,
 *   timeoutMs?: number,
 *   remediateTimeoutMs?: number,
 *   signal?: AbortSignal,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} [options]
 * @returns {Promise<import("./types.js").RunReport>}
 */
export async function runChecks(checks, ctx, options = {}) {
  const {
    mode = "fix",
    yes = false,
    onConfirm = defaultOnConfirm,
    timeoutMs = DEFAULT_DETECT_TIMEOUT_MS,
    remediateTimeoutMs = DEFAULT_REMEDIATE_TIMEOUT_MS,
    signal,
    logger = silentLogger(),
  } = options;

  const { config } = ctx;
  const startTotal = Date.now();
  const entries = checks.map((check) => entryFor(check, config));
  const overrides = {};

  // Phase 1: detect in parallel with timeout.
  const detectBase = Date.now();
  await Promise.all(entries.map((entry) => detectEntry(entry, { config, signal, timeoutMs, overrides })));
  logger.info?.(`Detect phase done in ${Date.now() - detectBase}ms`);

  if (mode !== "check-only") {
    // Phase 2: remediate sequentially (only in "fix" mode, only failing checks).
    for (const entry of entries) {
      if (shouldAttemptRemediation(entry)) await remediateEntry(entry, { config, signal, logger, yes, onConfirm, remediateTimeoutMs, overrides });
    }
    // Phase 3: re-verify fixed checks using the config merged with any
    // runtime overrides applied by remediations. Without this merge, a check
    // that rebinds to a new port (override) would re-verify against the old
    // config and wrongly report failure.
    const verifyConfig = mergeConfigAndOverrides(config, overrides);
    await Promise.all(entries.filter((e) => e.remediated).map((entry) => reverifyEntry(entry, { verifyConfig, signal, timeoutMs })));
  }

  // Flatten into reports. A check whose detect says `hidden` does not apply here and is not listed (HU-5005).
  const reports = entries.filter((e) => e.detectResult?.hidden !== true).map((e) => ({
    name: e.check.name,
    label: e.check.label,
    status: e.status,
    strategy: e.check.strategy,
    detail: e.detail ?? "",
    fix: e.detectResult?.fix,
    runMs: e.runMs,
    // Forward optional structured metadata so the doctor printer can
    // surface per-tool remediation tips (KJC-TSK v2.18). Undefined when
    // the check didn't set one — kept minimal so JSON output stays tight.
    extra: e.detectResult?.extra,
  }));

  const summary = summarize(reports);

  return {
    checks: reports,
    overrides,
    totalMs: Date.now() - startTotal,
    summary,
  };
}

// Build an applicable entry (skipped checks noted up front).
// A check.applies(config) may return:
//   - true / false — boolean form (back-compat).
//   - an object { applies: boolean, reason?: string } — when false, `reason`
//     is shown verbatim so users see WHY (e.g. "sonarqube.enabled is false
//     in kj.config.yml") instead of the opaque "Not applicable" message
//     that confused users debugging their config.
function entryFor(check, config) {
  const entry = { check, status: null, detail: null, runMs: 0, detectResult: null, remediated: false };
  if (typeof check.applies !== "function") return entry;
  const verdict = check.applies(config);
  const isObj = verdict && typeof verdict === "object" && "applies" in verdict;
  const applies = isObj ? Boolean(verdict.applies) : Boolean(verdict);
  if (applies) return entry;
  const reason = (isObj && typeof verdict.reason === "string" && verdict.reason.trim())
    ? verdict.reason.trim()
    : "Not applicable for current configuration";
  return { ...entry, status: STATUS.SKIPPED, detail: reason };
}

// Per-check override: checks that spawn slow tools (e.g. `npx <pkg>` cold
// start) declare detectTimeoutMs so the blanket pipeline timeout doesn't
// kill them. Falls back to the pipeline-wide timeoutMs.
const detectTimeoutOf = (check, timeoutMs) => (Number.isFinite(check.detectTimeoutMs) ? check.detectTimeoutMs : timeoutMs);

// KJC-BUG-0049: an optional (degradable) check that fails or times out does not
// block the pipeline: its feature flags are disabled and it degrades to WARN.
function degrade(entry, overrides, detail) {
  for (const dotPath of entry.check.degradable.disables || []) {
    setDotPath(overrides, dotPath, false);
  }
  entry.status = STATUS.WARN;
  entry.detail = `${detail} → ${entry.check.degradable.warn}`;
  entry.degraded = true;
}

async function detectEntry(entry, { config, signal, timeoutMs, overrides }) {
  if (entry.status === STATUS.SKIPPED) return;
  const start = Date.now();
  const detectTimeoutMs = detectTimeoutOf(entry.check, timeoutMs);
  try {
    const result = await withTimeout(entry.check.detect({ config, signal }), detectTimeoutMs, entry.check.name);
    entry.detectResult = result;
    entry.runMs = Date.now() - start;
    entry.status = resolveStatusFromDetect(entry.check, result);
    entry.detail = result.detail;
    // Así el preflight no aborta — la feature opcional se desactiva con aviso.
    if (!result.ok && entry.check.degradable && (entry.status === STATUS.FAIL || entry.status === STATUS.WARN)) {
      degrade(entry, overrides, result.detail);
    }
  } catch (err) {
    entry.runMs = Date.now() - start;
    if (!(err instanceof TimeoutError)) {
      entry.detectResult = { ok: false, severity: "fail", detail: `Detection error: ${err.message}` };
      entry.status = STATUS.FAIL;
      entry.detail = entry.detectResult.detail;
      return;
    }
    entry.detectResult = { ok: false, severity: "warn", detail: `Timeout after ${detectTimeoutMs}ms` };
    if (entry.check.degradable) {
      degrade(entry, overrides, entry.detectResult.detail);
    } else {
      entry.status = STATUS.TIMEOUT;
      entry.detail = entry.detectResult.detail;
    }
  }
}

async function remediateEntry(entry, { config, signal, logger, yes, onConfirm, remediateTimeoutMs, overrides }) {
  const { check, detectResult } = entry;
  if (check.strategy === STRATEGY.PROMPT && !yes) {
    const approved = await onConfirm(detectResult.question || check.describe || `Fix: ${check.name}`);
    if (!approved) {
      logger.info?.(`User declined remediation for ${check.name}`);
      return;
    }
  }
  const start = Date.now();
  try {
    const rem = await withTimeout(
      check.remediate({ config, extra: detectResult.extra, signal, logger }),
      remediateTimeoutMs,
      `${check.name}:remediate`
    );
    entry.remediated = rem.fixed === true;
    entry.runMs += Date.now() - start;
    if (rem.fixed) {
      if (rem.changes) mergeOverrides(overrides, rem.changes);
      entry.detail = rem.detail;
      entry.status = STATUS.FIXED;
    } else {
      entry.detail = rem.detail || entry.detail;
      entry.status = check.offerOnWarn ? STATUS.WARN : STATUS.FAIL;
    }
  } catch (err) {
    entry.runMs += Date.now() - start;
    const msg = err instanceof TimeoutError ? `Remediation timeout after ${remediateTimeoutMs}ms` : `Remediation error: ${err.message}`;
    entry.detail = msg;
    entry.status = STATUS.FAIL;
    logger.warn?.(`Remediation failed for ${check.name}: ${msg}`);
  }
}

async function reverifyEntry(entry, { verifyConfig, signal, timeoutMs }) {
  const start = Date.now();
  try {
    const result = await withTimeout(
      entry.check.detect({ config: verifyConfig, signal }),
      detectTimeoutOf(entry.check, timeoutMs),
      `${entry.check.name}:reverify`
    );
    entry.runMs += Date.now() - start;
    if (!result.ok && entry.check.offerOnWarn && result.severity === "warn") {
      // What is left is as optional as it was before the repair: the report says it, with its own hint.
      entry.status = STATUS.WARN;
      entry.detail = `${entry.detail}; ${result.detail}`;
      entry.detectResult = result;
    } else if (!result.ok) {
      entry.status = STATUS.FAIL;
      entry.detail = `${entry.detail} (but re-verify failed: ${result.detail})`;
    }
  } catch (err) {
    entry.runMs += Date.now() - start;
    entry.status = STATUS.FAIL;
    entry.detail = `${entry.detail} (re-verify error: ${err.message})`;
  }
}

function shouldAttemptRemediation(entry) {
  if (entry.status === STATUS.SKIPPED) return false;
  if (entry.status === STATUS.OK) return false;
  if (entry.status === STATUS.TIMEOUT) return false; // don't remediate when detect itself timed out
  const { check, detectResult } = entry;
  if (!check.remediate || !detectResult || detectResult.noRemediation === true) return false;
  if (check.strategy === STRATEGY.MANUAL || check.strategy === STRATEGY.NONE) return false;
  // Soft failures (WARN) with PROMPT strategy: don't nag the user for optional issues.
  if (entry.status === STATUS.WARN && check.strategy === STRATEGY.PROMPT && !check.offerOnWarn) return false;
  return true;
}

function resolveStatusFromDetect(check, result) {
  // `severity` on a passing check is only a label for its failure mode; an
  // explicit `advisory` flag is what makes a passing check show as WARN.
  if (result.ok) return result.advisory === true ? STATUS.WARN : STATUS.OK;
  const severity = result.severity || "fail";
  if (severity === "warn") return STATUS.WARN;
  if (severity === "info") return STATUS.OK; // info is always non-failing
  if (check.strategy === STRATEGY.NONE) return STATUS.WARN;
  return STATUS.FAIL;
}

function summarize(reports) {
  const summary = { ok: 0, fixed: 0, warn: 0, fail: 0, skipped: 0, timeout: 0 };
  for (const r of reports) {
    const k = r.status.toLowerCase();
    if (k in summary) summary[k]++;
  }
  return summary;
}

/**
 * Set a dot-path on a target object, creating intermediate objects as needed.
 * Used by the `degradable` check support (KJC-BUG-0049) to disable feature
 * flags like `git.auto_pr` when their preflight check fails.
 *
 * @example setDotPath({}, "git.auto_pr", false) // → { git: { auto_pr: false } }
 */
// KJC-BUG-0076: prototype-pollution guard. dot-paths come from check
// remediation outputs (internal but LLM-generated), so a malformed
// `__proto__.x` would mutate Object.prototype. Skip the whole write
// when any segment matches a forbidden key.
const UNSAFE_DOT_KEY_RE = /^(?:__proto__|constructor|prototype)$/;

function setDotPath(target, dotPath, value) {
  const parts = String(dotPath).split(".");
  if (parts.some((p) => UNSAFE_DOT_KEY_RE.test(p))) return;
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cursor[k] == null || typeof cursor[k] !== "object") cursor[k] = {};
    cursor = cursor[k];
  }
  cursor[parts.at(-1)] = value;
}

/**
 * Deep-merge (shallow for now, one level deep) remediation changes into overrides.
 * Remediation outputs like { hu_board: { port: 4007 } } should not overwrite a
 * sibling key { hu_board: { enabled: true } } that a prior check set.
 */
function mergeOverrides(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === "object" && !Array.isArray(value) && typeof target[key] === "object") {
      Object.assign(target[key], value);
    } else {
      target[key] = value;
    }
  }
}

/**
 * Produce a shallow-merged copy of config + overrides used during re-verify.
 * Does not mutate the original config.
 */
function mergeConfigAndOverrides(config, overrides) {
  if (!overrides || Object.keys(overrides).length === 0) return config;
  const merged = { ...config };
  for (const [key, value] of Object.entries(overrides)) {
    if (value && typeof value === "object" && !Array.isArray(value) && typeof config[key] === "object") {
      merged[key] = { ...config[key], ...value };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function defaultOnConfirm() {
  // Non-interactive by default: refuse prompts unless the caller supplies a real handler.
  return Promise.resolve(false);
}

function silentLogger() {
  return { info() {}, warn() {}, error() {} };
}

/**
 * Flatten a RunReport into the legacy doctor.js shape.
 * OK/FIXED/SKIPPED → ok:true. WARN/FAIL/TIMEOUT → ok:false.
 */
export function toLegacyShape(runReport) {
  return runReport.checks.map((c) => ({
    name: c.name,
    label: c.label,
    ok: c.status === STATUS.OK || c.status === STATUS.FIXED || c.status === STATUS.SKIPPED,
    detail: c.detail,
    fix: c.fix ?? null,
  }));
}

// Exposed for prototype-pollution regression tests (KJC-BUG-0076).
export const __pollutionInternals = { setDotPath };
