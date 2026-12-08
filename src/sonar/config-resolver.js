/**
 * Centralized SonarQube configuration resolution.
 *
 * Single source of truth for host URL, token, and admin credentials.
 * Consumers: scanner.js, preflight-checks.js, api.js.
 */

import fs from "node:fs";
import path from "node:path";
import { loadSonarCredentials } from "./credentials.js";
import { getKarajanHome } from "../utils/paths.js";

/** KJC-BUG-0266: the places a token is looked for, named in every "no token" message. */
export const sonarTokenSources = () =>
  `KJ_SONAR_TOKEN, sonarqube.token in kj.config.yml, SONAR_TOKEN, ${path.join(getKarajanHome(), "sonar-credentials.json")} or ${sonarTokenFilePath()}`;

const DEFAULT_HOST = "http://localhost:9000";

/**
 * Normalize SonarQube host URL for API calls (replace Docker-internal hostname).
 * @param {string|undefined} rawHost - Raw host from config or env
 * @returns {string} Normalized host URL without trailing slash
 */
export function resolveSonarHost(rawHost) {
  const host = String(rawHost || DEFAULT_HOST)
    .replaceAll(/host\.docker\.internal/g, "localhost")
    .replace(/\/+$/, "");
  return host;
}

/** The only form of a host that is printed: a URL may carry credentials. */
export const serverAddress = (host) => addressOf(host) ?? "the configured host";
const addressOf = (host) => {
  const url = URL.canParse(host) ? new URL(host) : null;
  return url && url.origin !== "null" ? `${url.origin}${url.pathname.replace(/\/+$/, "")}` : null;
};

const renewedTokens = new Map(); // HU-5157: by host origin and context path, so a renewed token never reaches another server.
// An unparseable host keys as written: sharing the printed placeholder would mix servers.
const renewedKey = (rawHost) => addressOf(resolveSonarHost(rawHost)) ?? resolveSonarHost(rawHost);
export const rememberRenewedToken = (rawHost, token) => renewedTokens.set(renewedKey(rawHost), token);
/** @internal */
export const __resetRenewedSonarTokensForTests = () => renewedTokens.clear();

/**
 * Resolve SonarQube auth token from (in priority order):
 *   1. The token renewed in this process for config.sonarqube.host
 *   2. KJ_SONAR_TOKEN env var
 *   3. config.sonarqube.token
 *   4. SONAR_TOKEN env var
 *
 * For async resolution (including credentials file), use resolveSonarTokenAsync.
 *
 * @param {object} [config={}] - Karajan config object
 * @returns {string|null} Token string or null if none found
 */
export function resolveSonarToken(config = {}) {
  const token =
    renewedTokens.get(renewedKey(config.sonarqube?.host)) ||
    process.env.KJ_SONAR_TOKEN ||
    config.sonarqube?.token ||
    process.env.SONAR_TOKEN ||
    null;
  return token || null;
}

/**
 * Async version of resolveSonarToken that also checks the credentials file
 * for previously generated tokens.
 *
 * @param {object} [config={}] - Karajan config object
 * @returns {Promise<string|null>} Token string or null if none found
 */
export async function resolveSonarTokenAsync(config = {}) {
  const syncToken = resolveSonarToken(config);
  if (syncToken) return syncToken;

  // Check credentials file for persisted token
  const fileCreds = (await loadSonarCredentials()) || {};
  return fileCreds.token || readSonarTokenFile() || null;
}

/** Where the token bootstrap saves the token (mode 0600), in the active Karajan home. */
export const sonarTokenFilePath = () => path.join(getKarajanHome(), "sonar.token");

/**
 * KJC-BUG-0266: the token bootstrap persisted the token to <karajan home>/sonar.token
 * and no resolver read it back, so a home with only that file looked tokenless.
 */
export const readSonarTokenFile = () => readSecretFile(sonarTokenFilePath());
export const readSonarAdminPasswordFile = () => readSecretFile(path.join(getKarajanHome(), "sonar.admin-password"));

function readSecretFile(file) {
  try { return fs.readFileSync(file, "utf8").trim() || null; } catch { return null; }
}

/**
 * Resolve SonarQube admin credentials from (in priority order):
 *   1. Env vars: KJ_SONAR_ADMIN_USER / KJ_SONAR_ADMIN_PASSWORD
 *   2. Config: sonarqube.admin_user / sonarqube.admin_password
 *   3. Credentials file: ~/.karajan/sonar-credentials.json
 *   4. The password kj rotated admin to: <karajan home>/sonar.admin-password
 *
 * Returns all candidate passwords (de-duped) so callers can try each.
 *
 * @param {object} [config={}] - Karajan config object
 * @returns {Promise<{ user: string|null, passwords: string[] }>}
 */
export async function resolveSonarCredentials(config = {}) {
  const fileCreds = (await loadSonarCredentials()) || {};

  const user =
    process.env.KJ_SONAR_ADMIN_USER ||
    config.sonarqube?.admin_user ||
    fileCreds.user ||
    "admin"; // Default for fresh SonarQube installs

  const candidates = [
    process.env.KJ_SONAR_ADMIN_PASSWORD,
    config.sonarqube?.admin_password,
    fileCreds.password,
    readSonarAdminPasswordFile(),
    "admin", // Default password for fresh SonarQube installs (zero-config)
  ].filter(Boolean);

  return { user, passwords: [...new Set(candidates)] };
}
