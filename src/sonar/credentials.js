/**
 * Load SonarQube credentials from ~/.karajan/sonar-credentials.json.
 *
 * File format (any subset):
 * {
 *   "user": "admin",
 *   "password": "your-password",
 *   "token": "squ_..."
 * }
 *
 * Returns { user, password, token } with each field null when missing.
 *
 * The `token` field is consumed by resolveSonarTokenAsync as the
 * lowest-priority fallback. Until v2.7.5 it was not extracted here, which
 * meant a token persisted to the credentials file by `kj init` was never
 * actually used at scan time — Karajan would silently fall back to the
 * stale token in kj.config.yml or fail with a 401.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getKarajanHome } from "../utils/paths.js";

const CREDENTIALS_FILENAME = "sonar-credentials.json";

export async function loadSonarCredentials() {
  try {
    const filePath = path.join(getKarajanHome(), CREDENTIALS_FILENAME);
    const raw = await fs.readFile(filePath, "utf8");
    const data = JSON.parse(raw);
    return {
      user: data.user || null,
      password: data.password || null,
      token: data.token || null
    };
  } catch { /* credentials file may not exist */
    return { user: null, password: null, token: null };
  }
}

export function credentialsPath() {
  return path.join(getKarajanHome(), CREDENTIALS_FILENAME);
}

/**
 * Save a generated token to ~/.karajan/sonar-credentials.json so it persists across sessions.
 * Merges with existing credentials (preserves user/password if present).
 */
export async function saveSonarToken(token) {
  await updateSonarCredentials(() => ({ set: { token } }));
}

/**
 * HU-5561: reads, decides and writes the credentials file in one step, so `decide(saved)` sees what the file holds
 * right before the write. It returns `{set}`, the fields to write, plus what the caller wants back.
 * Writes from separate kj processes are not serialized: writeConfig runs from interactive commands, and the atomic
 * temp + rename keeps the file whole without a lockfile a crashed kj could leave behind, blocking every later update.
 * @template {{set: object}} Decision
 * @param {(saved: object) => Decision} decide @returns {Promise<Decision>} what `decide` returned
 */
export async function updateSonarCredentials(decide) {
  const filePath = credentialsPath();
  const { saved, unreadable } = await readSaved(filePath);
  const decision = decide(saved);
  if (Object.keys(decision.set).length === 0) return decision;
  if (unreadable) throw unreadable; // written over, it would lose the fields kj could not read
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writePrivate(filePath, JSON.stringify({ ...saved, ...decision.set }, null, 2));
  return decision;
}

// Only a missing file is an empty store. One kj cannot read or parse holds nothing in effect (as loadSonarCredentials
// reads it), so it is decided as empty, and it is kept as it is.
async function readSaved(filePath) {
  let raw;
  try { raw = await fs.readFile(filePath, "utf8"); } catch (err) {
    return { saved: {}, unreadable: err.code === "ENOENT" ? null : err };
  }
  const saved = parseObject(raw);
  return saved ? { saved } : { saved: {}, unreadable: Object.assign(new Error(`${filePath} is not a JSON object; fix or delete it`), { code: "ENOTJSON" }) };
}

// Never JSON.parse's own error: its message quotes the file, secrets included.
function parseObject(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/** A temp created exclusively 0600 then renamed over the file: the result is 0600 whatever mode the old file had. @param {string} filePath @param {string} text */
export async function writePrivate(filePath, text) {
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.rename(temp, filePath);
  } catch (err) {
    await fs.rm(temp, { force: true });
    throw err;
  }
}
