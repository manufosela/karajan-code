/**
 * Centralized SonarQube configuration resolution.
 *
 * Single source of truth for host URL, token, and admin credentials.
 * Consumers: scanner.js, preflight-checks.js, api.js.
 */

import fs from "node:fs";
import path from "node:path";
import { loadSonarCredentials } from "./credentials.js";
import { isSonarcloudEnabled, requiredSonarcloudKey, resolveSonarcloudToken } from "./sonarcloud.js";
import { resolveSonarProjectKey } from "./project-key.js";
import { getKarajanHome } from "../utils/paths.js";

/** KJC-BUG-0266: the places a token is looked for, named in every "no token" message. */
export const sonarTokenSources = () =>
  `KJ_SONAR_TOKEN, sonarqube.token in kj.config.yml, ${credentialsFilePath()}, ${sonarTokenFilePath()} or SONAR_TOKEN`;

const credentialsFilePath = () => path.join(getKarajanHome(), "sonar-credentials.json");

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

const SONARCLOUD_HOST = "https://sonarcloud.io";

/**
 * HU-5656: the one Sonar server kj talks to. With sonarcloud.enabled it is SonarCloud (organization and
 * project_key required, the key as written); without it, SonarQube exactly as before.
 * @param {object} [config={}] @param {{projectKey?: string, cwd?: string}} [options]
 * @returns {Promise<{kind: "cloud"|"sonarqube", host: string, organization: string|null, projectKey: string}>}
 */
export async function resolveSonarTarget(config = {}, options = {}) {
  if (!isSonarcloudEnabled(config)) {
    return { kind: "sonarqube", host: resolveSonarHost(config.sonarqube?.host), organization: null, projectKey: await resolveSonarProjectKey(config, options) };
  }
  const cloud = config.sonarcloud;
  const organization = requiredSonarcloudKey(cloud.organization, "sonarcloud.organization");
  const host = String(cloud.host || "").trim().replace(/\/+$/, "") || SONARCLOUD_HOST;
  return { kind: "cloud", host, organization, projectKey: await resolveSonarProjectKey(config, options) };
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
 *   4. The Karajan home's credentials: sonar-credentials.json `token`, then sonar.token
 *   5. SONAR_TOKEN env var
 *
 * HU-5561: writeConfig moves a yml token into the home, so the home takes the yml's place (ADR 0077),
 * ahead of SONAR_TOKEN, and saving a config never switches the token in effect.
 *
 * HU-5656: SonarQube's alone, whatever sonarcloud says: it is what api.js, scanner.js and token-recovery.js send to
 * a SonarQube server, so the SonarCloud token never reaches one.
 *
 * @param {object} [config={}] - Karajan config object
 * @returns {string|null} Token string or null if none found
 */
export function resolveSonarqubeToken(config = {}) {
  const token =
    renewedTokens.get(renewedKey(config.sonarqube?.host)) ||
    process.env.KJ_SONAR_TOKEN ||
    config.sonarqube?.token ||
    readCredentialsToken() ||
    readSonarTokenFile() ||
    process.env.SONAR_TOKEN ||
    null;
  return token || null;
}

/**
 * HU-5656: the token of the server resolveSonarTarget names. With sonarcloud.enabled, only KJ_SONARCLOUD_TOKEN or
 * <karajan home>/sonarcloud.token, never a yml nor a SonarQube source; without it, resolveSonarqubeToken's.
 * No SonarQube caller uses it: the SonarCloud transport (HU-5657) switches the token together with the host.
 * @param {object} [config={}] - Karajan config object
 * @returns {string|null} Token string or null if none found
 */
export function resolveSonarToken(config = {}) {
  return isSonarcloudEnabled(config) ? resolveSonarcloudToken() : resolveSonarqubeToken(config);
}

/**
 * The same resolution as resolveSonarToken, kept for its async callers.
 * @param {object} [config={}] - Karajan config object
 * @returns {Promise<string|null>} Token string or null if none found
 */
export async function resolveSonarTokenAsync(config = {}) {
  return resolveSonarToken(config);
}

// A credentials file kj cannot read or parse holds no token in effect, as loadSonarCredentials reads it.
function readCredentialsToken() {
  try { return JSON.parse(fs.readFileSync(credentialsFilePath(), "utf8"))?.token || null; } catch { return null; }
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
