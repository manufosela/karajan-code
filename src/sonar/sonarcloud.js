// HU-5656: SonarCloud's settings and token. Its token has its own sources, never a yml and never SonarQube's,
// so the two tokens never mix.
import fs from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { getKarajanHome } from "../utils/paths.js";
import { writePrivate } from "./credentials.js";

const CLOUD_KEY = "sonarcloud.token";

/** SonarCloud is the target only when the config says so; without it every SonarQube resolution is as it was. */
export const isSonarcloudEnabled = (config) => config?.sonarcloud?.enabled === true;

/** A SonarCloud setting as written, trimmed; "" when it is blank or not a string. @returns {string} */
export const sonarcloudSetting = (value) => (typeof value === "string" ? value.trim() : "");

/** HU-5657: the SonarCloud host kj sends the code and the token to, without a trailing slash. */
export const sonarcloudHost = (config) => sonarcloudSetting(config?.sonarcloud?.host).replace(/\/+$/, "") || "https://sonarcloud.io";

/** A SonarCloud setting that must be written, trimmed; a missing one fails naming the key to set. */
export function requiredSonarcloudSetting(value, key) {
  const text = sonarcloudSetting(value);
  if (!text) throw new Error(`SonarCloud is enabled but ${key} is not set; set ${key} in kj.config.yml.`);
  return text;
}

// SonarCloud's rule for a key: letters, digits, -, _, . and :, at least one non-digit. Anything else (a space, a leading -,
// a quote) is refused, never rewritten: the key is joined into SONAR_SCANNER_OPTS, where it would add a JVM option.
const ALLOWED_KEY = /^(?!-)(?!\d+$)[\w.:-]+$/;

/** An organization or project key that SonarCloud allows, as written (trimmed). @returns {boolean} */
export const isSonarcloudKey = (value) => ALLOWED_KEY.test(sonarcloudSetting(value));

/** A key that must be written and that SonarCloud allows, kept as written; a wrong one fails naming the key, never its value. */
export function requiredSonarcloudKey(value, key) {
  const text = requiredSonarcloudSetting(value, key);
  if (!ALLOWED_KEY.test(text)) {
    throw new Error(`${key} has a character SonarCloud does not allow: only letters, digits, -, _, . and :, with at least one non-digit and no leading -; fix ${key} in kj.config.yml.`);
  }
  return text;
}

/** Where the SonarCloud token is kept (mode 0600), in the active Karajan home. */
export const sonarcloudTokenFilePath = () => path.join(getKarajanHome(), "sonarcloud.token");

/**
 * Only a missing file holds no token. One kj cannot read holds none in effect either (as the SonarQube home files),
 * but it comes back as `unreadable`, so it is never written over. @returns {{held: string|null, unreadable: Error|null}}
 */
const readHeld = () => {
  try { return { held: fs.readFileSync(sonarcloudTokenFilePath(), "utf8").trim() || null, unreadable: null }; } catch (err) {
    return { held: null, unreadable: err.code === "ENOENT" ? null : err };
  }
};

/** KJ_SONARCLOUD_TOKEN, else <karajan home>/sonarcloud.token. @returns {string|null} */
export const resolveSonarcloudToken = () => process.env.KJ_SONARCLOUD_TOKEN || readHeld().held;

// As keepSonarSecrets decides: the global yml's value replaces the home's unless KJ_SONARCLOUD_TOKEN was in effect over it;
// a repo yml's stays when it differs from the one in effect (ADR 0078).
const stays = (value, held, { replace, outranking }) => {
  if (replace) return Boolean(held) && value !== held && Boolean(process.env.KJ_SONARCLOUD_TOKEN);
  const effect = outranking || held;
  return Boolean(effect) && value !== String(effect);
};

/**
 * Keeps a yml's sonarcloud.token in the home before the yml drops it; a failure leaves the yml as it was.
 * @param {unknown} token @param {{replace?: boolean, outranking?: unknown}} [options]
 * @returns {Promise<string[]>} ["sonarcloud.token"] when it was not moved to the home (a name, never a value)
 */
export async function keepSonarcloudToken(token, { replace = true, outranking = null } = {}) {
  if (!token) return [];
  const value = String(token), { held, unreadable } = readHeld();
  if (stays(value, held, { replace, outranking })) return [CLOUD_KEY];
  if (value === held) return [];
  const file = sonarcloudTokenFilePath();
  try {
    if (unreadable) throw unreadable; // written over, it would lose a token kj could not compare with the yml's
    await mkdir(path.dirname(file), { recursive: true });
    await writePrivate(file, `${value}\n`);
  } catch (err) {
    throw new Error(`kj could not keep the SonarCloud token in ${file} (${err.code ?? err.name}), so the config is left as it was`, { cause: err });
  }
  return [];
}
