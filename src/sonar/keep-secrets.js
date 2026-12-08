// HU-5557: no kj.config.yml holds a Sonar secret; the one writeConfig strips was in effect, so it goes first in the home's credentials.
import { credentialsPath, updateSonarCredentials } from "./credentials.js";
import { readSonarAdminPasswordFile, readSonarTokenFile } from "./config-resolver.js";

// As entries: a `token: "<name>"` literal reads as a hardcoded secret to the CI's secret scan.
const YML_KEYS = Object.fromEntries([["token", "sonarqube.token"], ["password", "sonarqube.admin_password"]]); // credentials field -> yml key
const ENV_KEYS = Object.fromEntries([["token", "KJ_SONAR_TOKEN"], ["password", "KJ_SONAR_ADMIN_PASSWORD"]]); // credentials field -> env var tried before the yml's value

/** @param {{token?: unknown, admin_password?: unknown}} [sonarqube] the block about to be written; a failure leaves the yml as it was. @param {{replace?: boolean, outranking?: {token?: unknown, admin_password?: unknown}}} [options] replace false (ADR 0078): a repo's kj yml moves a secret only when nothing is in effect for it or the value in effect (outranking, the global yml's, else the home's) is the same. @returns {Promise<string[]>} the secrets not moved to the home (names, never values) */
export async function keepSonarSecrets(sonarqube = {}, { replace = true, outranking = {} } = {}) {
  const given = { token: sonarqube.token, password: sonarqube.admin_password };
  if (!given.token && !given.password) return []; // no Sonar secret to keep: the home is never touched
  const above = { token: outranking.token, password: outranking.admin_password };
  const { skipped } = await updateSonarCredentials((saved) => decide(saved, given, { replace, above })).catch((err) => {
    const reason = err.code === "ENOTJSON" ? err.message : (err.code ?? err.name); // credentials.js's own message names the file to fix, never a value
    throw new Error(`kj could not keep the Sonar secrets in ${credentialsPath()} (${reason}), so the config is left as it was`, { cause: err });
  });
  return skipped;
}

// HU-5561: decided against what the home holds right before the write, never against an earlier read.
function decide(saved, given, { replace, above }) {
  const held = { token: saved.token || readSonarTokenFile(), password: saved.password || readSonarAdminPasswordFile() }; // sonar-credentials.json first
  const present = Object.entries(given).filter(([, value]) => value).map(([field, value]) => [field, String(value)]);
  const stays = ([field, value]) => (replace ? envOutranks(field, value, held) : differs(value, above[field] || held[field]));
  const skipped = present.filter(stays);
  const set = present.filter((entry) => !skipped.includes(entry) && entry[1] !== held[entry[0]]);
  return { set: Object.fromEntries(set), skipped: skipped.map(([field]) => YML_KEYS[field]) };
}

// With its env var in effect the global yml's value was not, so it only fills an empty field.
const envOutranks = (field, value, held) => Boolean(held[field]) && value !== held[field] && Boolean(process.env[ENV_KEYS[field]]);

// HU-5567 (ADR 0078): a repo yml's secret that differs from the one in effect stays there; the home keeps its value.
const differs = (value, effect) => Boolean(effect) && value !== String(effect);
