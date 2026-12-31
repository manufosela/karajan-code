/**
 * Config I/O layer — reads and writes Karajan's YAML config files.
 *
 * Extracted from `src/config.js` in TSK-0332 (Oleada 2 of the v2.7.4 audit
 * refactor). The public API (`loadConfig`, `writeConfig`, `getConfigPath`,
 * `getProjectConfigPath`, `loadProjectConfig`) stayed exactly the same so
 * the 28+ files that imported from `src/config.js` didn't have to change.
 *
 * Responsibilities:
 *   - Resolve the global config path under `~/.karajan/kj.config.yml`
 *     (respecting `KJ_HOME`).
 *   - Resolve the project config path under `<projectDir>/.karajan/kj.config.yml`.
 *   - Load + merge global over DEFAULTS, then project over merged.
 *   - Validate the merged config via the Valibot schema.
 *   - Record deprecation flags (e.g. `sonarqube.enabled` → ignored since v2.7.4)
 *     for the orchestrator to surface as warnings at run start.
 *
 * Intentionally NOT here: flag overrides (src/config/overrides.js),
 * role resolution (src/config/role-resolver.js), DEFAULTS (src/config/defaults.js).
 */

import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { migrateAndAnnounce } from "./retired-agents.js";
import { ensureDir, exists } from "../utils/fs.js";
import { getKarajanHome } from "../utils/paths.js";
import { safeParseConfig, formatConfigIssues } from "./schema.js";
import { DEFAULTS } from "./defaults.js";
import { resolveTestHarness } from "./test-harness.js";
import { SECRET_PATHS } from "./secrets.js";
import { keepSonarSecrets } from "../sonar/keep-secrets.js";
import { keepSonarcloudToken } from "../sonar/sonarcloud.js";
import { applyEffectiveGates } from "../gates/effective.js";
import { WITHHELD, putBack, withheld } from "../trust/withhold.js";
import { currentDirOrNull } from "../utils/cwd-state.js";

// HU-6157: a deleted folder has no project layer, so only the defaults and the global file are loaded.
const NO_PROJECT_SIGNALS = () => ({ project: {} });

/**
 * Parse a YAML config file with an actionable error message.
 * Plain `yaml.load` throws `YAMLException: bad indentation ...` with NO
 * file path, so a single bad edit bricked the entire CLI (including
 * `kj doctor`, the one command meant to diagnose it). Wrapping every
 * read site in the same prefix means the user always knows which file
 * they need to fix.
 * @param {string} raw - file contents
 * @param {string} filePath - absolute path (for the error message)
 * @returns {object}
 */
export function parseYamlOrThrow(raw, filePath) {
  try {
    return yaml.load(raw, { json: true }) || {};
  } catch (err) {
    const detail = err?.message || String(err);
    const e = new Error(`Invalid YAML in ${filePath}:\n  ${detail}`);
    e.cause = err;
    e.code = "INVALID_YAML";
    e.path = filePath;
    throw e;
  }
}

export function mergeDeep(base, override) {
  const output = { ...base };
  for (const [key, value] of Object.entries(override || {})) {
    if (key === "__proto__") continue; // HU-5245: it would set the prototype, with keys no check sees
    if (Array.isArray(value)) {
      output[key] = value;
    } else if (value && typeof value === "object") {
      output[key] = mergeDeep(base[key] || {}, value);
    } else {
      output[key] = value;
    }
  }
  return output;
}

export function getConfigPath() {
  return path.join(getKarajanHome(), "kj.config.yml");
}

export function getProjectConfigPath(projectDir = process.cwd()) {
  return path.join(projectDir, ".karajan", "kj.config.yml");
}

/** ADR 0032: a member's own preferences, ignored by git, on top of the team's project config. */
export function getLocalConfigPath(projectDir = process.cwd()) {
  return path.join(projectDir, ".karajan", "kj.config.local.yml");
}

/** null when the file is not there, or is gone by the time kj reads it. */
async function readYamlIfPresent(filePath) {
  if (!(await exists(filePath))) return null;
  try {
    return parseYamlOrThrow(await fs.readFile(filePath, "utf8"), filePath);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/** HU-4643: the global file alone, unmerged, for a change that must write only that file. */
export async function loadGlobalConfigFile() {
  return (await readYamlIfPresent(getConfigPath())) ?? {};
}

export async function loadProjectConfig(projectDir = currentDirOrNull()) {
  return projectDir === null ? null : readYamlIfPresent(getProjectConfigPath(projectDir));
}

/** HU-6297: the member's own file alone, unmerged. */
export const loadLocalConfig = async (projectDir = process.cwd()) => readYamlIfPresent(getLocalConfigPath(projectDir));

/** HU-5245: the project file without what nobody approved, for who uses it apart from loadConfig. */
export const loadUsableProjectConfig = async (projectDir = process.cwd()) => (await withheld(projectDir, await loadProjectConfig(projectDir))).config;

async function loadProjectPricingOverrides(projectDir = process.cwd()) {
  const projectConfigPath = path.join(projectDir, ".karajan.yml");
  if (!(await exists(projectConfigPath))) {
    return null;
  }

  const raw = await fs.readFile(projectConfigPath, "utf8");
  const parsed = parseYamlOrThrow(raw, projectConfigPath);
  const pricing = parsed?.budget?.pricing;
  if (!pricing || typeof pricing !== "object") {
    return null;
  }

  return pricing;
}

/** HU-5244: what the repo's own files put into the config, without the global or the local layer. */
export async function loadProjectLayer(projectDir = process.cwd()) {
  const config = (await loadProjectConfig(projectDir)) ?? {};
  const pricing = await loadProjectPricingOverrides(projectDir);
  return pricing ? mergeDeep(config, { budget: { pricing } }) : config;
}

export async function loadConfig(projectDir) {
  const dir = projectDir || currentDirOrNull();
  const configPath = getConfigPath();
  const projectPricing = dir && await loadProjectPricingOverrides(dir);

  // Load global config
  let globalConfig = {};
  const globalExists = await exists(configPath);
  if (globalExists) {
    const raw = await fs.readFile(configPath, "utf8");
    globalConfig = parseYamlOrThrow(raw, configPath);
  }

  // Load project config (.karajan/kj.config.yml)
  const declared = dir && await loadProjectConfig(dir);
  const localConfig = dir && await readYamlIfPresent(getLocalConfigPath(dir));

  // KJC-TSK-0395: enforce the local-overrides-global hierarchy. A project
  // config with no global counterpart is almost always user error (copied
  // a .karajan dir from another repo, edited the wrong file, etc.) and
  // would silently behave like a global config without the defaults
  // people expect. Refuse with an actionable message.
  // KJC-BUG-0428 (issue #2694): a CI runner never has a global config; there the
  // team's committed project config sits on the defaults instead. A member's local
  // config is never committed, so without a global it is still refused, in CI too.
  if (!globalExists && (localConfig || (declared && !process.env.CI))) {
    const found = declared ? getProjectConfigPath(dir) : getLocalConfigPath(dir);
    throw new Error(
      `Local config found at ${found} but no global config exists.\n` +
      "Local configs are merged ON TOP of the global one — run `kj init --global` first to create the base."
    );
  }

  const { config: projectConfig, entries } = dir ? await withheld(dir, declared) : { config: null, entries: [] }; // HU-5245: only this layer, the others are the user's
  // Merge: DEFAULTS < global < project (the team's) < local (the member's, ADR 0032)
  let merged = mergeDeep(DEFAULTS, globalConfig);
  if (projectConfig) {
    merged = mergeDeep(merged, projectConfig);
  }
  if (localConfig) {
    merged = mergeDeep(merged, localConfig);
  }

  // mergeDeep shares nested objects with DEFAULTS: the migration works on a copy of its own
  merged = structuredClone(merged);
  migrateAndAnnounce(merged); // HU-6020: the retired Gemini CLI runs on agy

  if (projectPricing) {
    merged.budget = mergeDeep(merged.budget || {}, { pricing: projectPricing });
  }

  // KJC-TSK-0318 — schema-validate the merged config so invalid values
  // (review_mode typos, max_iterations=0, out-of-range ports) surface at
  // load time with a clear error instead of crashing deep inside the
  // orchestrator. safeParse + explicit error prefix keeps the message
  // actionable.
  const validation = safeParseConfig(merged);
  if (!validation.success) {
    throw new Error(`Invalid Karajan config:\n${formatConfigIssues(validation.issues)}`);
  }

  // Deprecation tracking — `sonarqube.enabled` was a footgun: users would
  // set it to `false` in their global ~/.karajan/kj.config.yml and then
  // wonder why Sonar didn't run on a code task. Since v2.7.4 Sonar is
  // intrinsic to Karajan for code tasks; the field is ignored. We surface
  // a warning at run start (see emitConfigDeprecations in flow-runner.js)
  // so users notice and clean up their config. Don't throw — keep
  // back-compat so existing scripts keep working.
  const userSetSonarEnabled = (globalConfig?.sonarqube?.enabled !== undefined)
    || (projectConfig?.sonarqube?.enabled !== undefined);
  if (userSetSonarEnabled) {
    merged._deprecated = merged._deprecated || {};
    merged._deprecated.sonarqubeEnabledKey = true;
  }

  merged.testHarness = resolveTestHarness(merged.testHarness);
  // KJC-TSK-1387 (ADR 0045): every gate reads its rule's resolved value.
  merged = applyEffectiveGates(merged, dir, dir ? undefined : NO_PROJECT_SIGNALS);
  // HU-3522: merged.base_branch is "main" even when nobody wrote it; this says whether a layer did.
  // HU-3694: `kj init` dumps the defaults into the global file, so a global "main" is not a choice.
  const globalBase = globalConfig?.base_branch;
  const baseBranchExplicit = (!!globalBase && globalBase !== DEFAULTS.base_branch)
    || [projectConfig, localConfig].some((layer) => !!layer?.base_branch);
  // HU-4268: callers that only hold `config` read the same flag from it (see config/base-branch.js).
  Object.defineProperty(merged, Symbol.for("kj.baseBranchExplicit"), { value: baseBranchExplicit, enumerable: false });
  if (entries.length > 0) Object.defineProperty(merged, WITHHELD, { value: entries, enumerable: false });
  return { config: merged, path: configPath, exists: globalExists, hasProjectConfig: !!projectConfig, baseBranchExplicit };
}

/**
 * Runtime-only keys that the loader synthesises on every load (or that
 * a wizard uses as transient in-memory hints). They MUST NOT survive
 * to the on-disk YAML — otherwise the `kj run` deprecation warning
 * fossilises (KJC-BUG-0036, observed in dogfooding 2026-05-07: the
 * `_deprecated.sonarqubeEnabledKey: true` block ended up baked into
 * `~/.karajan/kj.config.yml` and re-fired the warning on every run
 * even after the user cleaned `sonarqube.enabled`).
 *
 * Pure: returns a shallow-copied config without the runtime keys —
 * the caller's object is left untouched.
 */
function stripRuntimeOnlyKeys(config) {
  if (!config || typeof config !== "object") return config;
  const out = { ...config };
  // _deprecated is loader-synthesised — never written intentionally.
  if ("_deprecated" in out) delete out._deprecated;
  // KJC-TSK-1387: method_gates holds resolved values at runtime; only the declared ones persist.
  if ("method_gates_declared" in out) {
    out.method_gates = out.method_gates_declared;
    delete out.method_gates_declared;
  }
  // sonarqube.enabled was deprecated in v2.7.4. The init wizard still
  // uses it as a hint to drive setupSonarQube during install, but the
  // runtime ignores it. Persisting it would re-trigger the deprecation
  // warning on every subsequent kj run.
  if (out.sonarqube && typeof out.sonarqube === "object"
      && Object.hasOwn(out.sonarqube, "enabled")) {
    const rest = { ...out.sonarqube };
    delete rest.enabled;
    out.sonarqube = rest;
  }
  return out;
}

// HU-5245: only a project's .karajan/kj.config.yml gets back the values its trust withheld.
const isProjectConfig = (configPath) =>
  path.basename(configPath) === "kj.config.yml"
  && path.basename(path.dirname(configPath)) === ".karajan"
  && path.resolve(configPath) !== path.resolve(getConfigPath());

// KJC-TSK-1234 (ADR 0032): the same secret paths the pre-commit check refuses (SonarCloud's token
// included), one list for both, so writing never keeps what committing would reject.
// HU-5656: sonarcloud.token is kept in <karajan home>/sonarcloud.token first, as the Sonar ones in the credentials.
function stripSecrets(config, staying = []) {
  let out = config;
  const stripped = [];
  for (const [section, key] of SECRET_PATHS) {
    const block = out?.[section];
    if (!block || typeof block !== "object" || block[key] == null || staying.includes(`${section}.${key}`)) continue;
    const kept = { ...block };
    delete kept[key];
    out = { ...out, [section]: kept };
    stripped.push(`${section}.${key}`);
  }
  return { out, stripped };
}

const isLocalConfig = (configPath) =>
  path.basename(configPath) === "kj.config.local.yml" && path.basename(path.dirname(configPath)) === ".karajan";

// HU-5567 (ADR 0078): a repo's project or local kj yml, whose Sonar secret stays put when it differs from the one in effect.
const isRepoConfig = (configPath) => isProjectConfig(configPath) || isLocalConfig(configPath);

// HU-5572 (ADR 0078): the Sonar secrets in effect above a repo yml: for the local yml, the project yml's, else the global's (key by key).
// HU-5656: `cloud` is the sonarcloud.token in effect above it, the same way.
async function outrankingSonar(configPath) {
  const globalFile = await loadGlobalConfigFile();
  const global = { ...globalFile?.sonarqube, cloud: globalFile?.sonarcloud?.token };
  if (!isLocalConfig(configPath)) return global;
  const projectFile = await readYamlIfPresent(path.join(path.dirname(configPath), "kj.config.yml"));
  const project = projectFile?.sonarqube ?? {};
  return { token: project.token || global.token, admin_password: project.admin_password || global.admin_password, cloud: projectFile?.sonarcloud?.token || global.cloud };
}

/** HU-5557: no kj.config.yml holds a secret; a Sonar one goes to the home first (a withheld one never; a repo yml's never over a differing one in effect, ADR 0078). @returns {Promise<{strippedSecrets: string[], notKeptSecrets: string[]}>} */
export async function writeConfig(configPath, config) {
  await ensureDir(path.dirname(configPath));
  const sanitized = stripRuntimeOnlyKeys(config);
  const repo = isRepoConfig(configPath);
  const outranking = repo ? await outrankingSonar(configPath) : {};
  const notKeptSecrets = [
    ...await keepSonarSecrets(sanitized?.sonarqube ?? {}, { replace: !repo, outranking }), // throws, with this file untouched, when the home cannot keep it
    ...await keepSonarcloudToken(sanitized?.sonarcloud?.token, { replace: !repo, outranking: outranking.cloud }),
  ];
  const toWrite = isProjectConfig(configPath) ? putBack(sanitized, config?.[WITHHELD]) : sanitized;
  const { out, stripped: strippedSecrets } = stripSecrets(toWrite, repo ? notKeptSecrets : []);
  await fs.writeFile(configPath, yaml.dump(out, { lineWidth: 120 }), "utf8");
  return { strippedSecrets, notKeptSecrets };
}

// Declarative mappings for applyRunOverrides to reduce cognitive complexity.

