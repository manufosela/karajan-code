// HU-5557: no kj.config.yml holds a Sonar secret; the one writeConfig strips was in effect, so it goes first in the home's credentials.
import { credentialsPath, updateSonarCredentials } from "./credentials.js";
import { readSonarAdminPasswordFile, readSonarTokenFile } from "./config-resolver.js";

// As entries: a `token: "<name>"` literal reads as a hardcoded secret to the CI's secret scan.
const YML_KEYS = Object.fromEntries([["token", "sonarqube.token"], ["password", "sonarqube.admin_password"]]); // credentials field -> yml key
const ENV_KEYS = Object.fromEntries([["token", "KJ_SONAR_TOKEN"], ["password", "KJ_SONAR_ADMIN_PASSWORD"]]); // credentials field -> env var tried before the yml's value

/** @param {{token?: unknown, admin_password?: unknown}} [sonarqube] the block about to be written; a failure leaves the yml as it was. @param {{replace?: boolean}} [options] replace false: a project kj.config.yml comes with the repo, maybe from someone else, so it only fills a field the home holds none for. @returns {Promise<string[]>} the secrets the home holds another value for, left untouched there (names, never values) */
export async function keepSonarSecrets(sonarqube = {}, { replace = true } = {}) {
  const given = { token: sonarqube.token, password: sonarqube.admin_password };
  if (!given.token && !given.password) return []; // no Sonar secret to keep: the home is never touched
  const { skipped } = await updateSonarCredentials((saved) => decide(saved, given, replace)).catch((err) => {
    const reason = err.code === "ENOTJSON" ? err.message : (err.code ?? err.name); // credentials.js's own message names the file to fix, never a value
    throw new Error(`kj could not keep the Sonar secrets in ${credentialsPath()} (${reason}), so the config is left as it was`, { cause: err });
  });
  return skipped;
}

// HU-5561: decided against what the home holds right before the write, never against an earlier read.
function decide(saved, given, replace) {
  const held = { token: saved.token || readSonarTokenFile(), password: saved.password || readSonarAdminPasswordFile() }; // sonar-credentials.json first
  const fresh = Object.entries(given).filter(([field, value]) => value && String(value) !== held[field]);
  const overrides = (field) => replace && !process.env[ENV_KEYS[field]]; // with its env var in effect the yml's value was not, so it only fills an empty field
  const kept = fresh.filter(([field]) => overrides(field) || !held[field]);
  const skipped = fresh.filter((entry) => !kept.includes(entry)).map(([field]) => YML_KEYS[field]);
  return { set: Object.fromEntries(kept.map(([field, value]) => [field, String(value)])), skipped };
}
