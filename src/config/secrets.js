/**
 * KJC-TSK-1234 (ADR 0032): the project's kj.config.yml travels with the repo, so it must never
 * hold a secret. It is judged by its parsed YAML (escaped keys, flow mappings, anchors and merge
 * keys all resolved), never by its raw text. The parse is strict: a duplicated key fails, since a
 * second empty value could hide a secret written before it.
 */
import fs from "node:fs";
import yaml from "js-yaml";

export const SECRET_PATHS = [["sonarqube", "token"], ["sonarqube", "admin_password"], ["sonarcloud", "token"]];

// HU-5557: from where kj really reads each secret (src/sonar/config-resolver.js); never another yml, never a value.
const HOME = "the Karajan home's credentials (sonar-credentials.json,";
const SECRET_ADVICE = {
  "sonarqube.token": `export KJ_SONAR_TOKEN, or keep it in ${HOME} sonar.token)`,
  "sonarqube.admin_password": `export KJ_SONAR_ADMIN_PASSWORD, or keep it in ${HOME} sonar.admin-password)`,
  "sonarcloud.token": "export KJ_SONARCLOUD_TOKEN, or keep it in the Karajan home's sonarcloud.token file",
};

// HU-5673: an agent's API key lives in the rescue store (~/.karajan/rescue.json), set from stdin or an env var.
const API_KEY_FIELDS = new Set(["api_key", "apiKey"]);
const API_KEY_ADVICE = "give the key to kj account rescue <provider> --key-stdin, or --key-env <NAME>";
const isApiKeyPath = (key) => API_KEY_FIELDS.has(key.split(".").at(-1));

/** @param {string[]} found secret paths, as configSecrets names them @returns {string[]} one removal line per secret */
export const secretAdvice = (found) => found.map((key) => `  ${key}: remove it; ${isApiKeyPath(key) ? API_KEY_ADVICE : SECRET_ADVICE[key]}`);

const holdsValue = (value) => value !== undefined && value !== null && value !== "";

/** Every api_key / apiKey holding a value, at any depth; an object reached twice (a YAML alias) is walked once. */
function apiKeyPaths(node, prefix, seen, found) {
  if (typeof node !== "object" || node === null || seen.has(node)) return found;
  seen.add(node);
  for (const [key, value] of Object.entries(node)) {
    const here = Array.isArray(node) ? `${prefix}[${key}]` : [prefix, key].filter(Boolean).join(".");
    if (API_KEY_FIELDS.has(key) && holdsValue(value)) found.push(here);
    else apiKeyPaths(value, here, seen, found);
  }
  return found;
}

/** @returns {string[]} the secret paths that hold a value (empty, null and absent are fine) */
export function configSecrets(text) {
  const doc = yaml.load(text) ?? {};
  const sonar = SECRET_PATHS
    .filter(([section, key]) => holdsValue(doc?.[section]?.[key]))
    .map((path) => path.join("."));
  return [...sonar, ...apiKeyPaths(doc, "", new WeakSet(), [])];
}

/** `kj config --check-secrets <file|->`: exit 1 naming each secret, or when the file cannot be read. */
export function checkSecretsCommand(file, { logger = console } = {}) {
  let found;
  try {
    found = configSecrets(fs.readFileSync(file === "-" ? 0 : file, "utf8"));
  } catch (err) {
    logger.error(`kj: cannot check ${file} for secrets (${err.message})`);
    process.exitCode = 1;
    return;
  }
  if (found.length === 0) return;
  logger.error([`kj: ${file} holds a secret:`, ...secretAdvice(found)].join("\n"));
  process.exitCode = 1;
}
