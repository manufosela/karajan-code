import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { runCommand } from "../utils/process.js";
import { isSonarcloudEnabled, isSonarcloudKey, requiredSonarcloudKey } from "./sonarcloud.js";

function slug(value) {
  return String(value || "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9._:-]+/g, "-")
    .replaceAll(/-{2,}/g, "-")
    .replaceAll(/(^-+)|(-+$)/g, "");
}

function normalizeProjectKey(value) {
  const out = slug(value);
  if (!out) return "kj-default";
  return /[a-z]/.test(out) ? out : `kj-${out}`;
}

function digest(input) {
  return crypto.createHash("sha1").update(String(input)).digest("hex").slice(0, 12);
}

function parseScpLikeRemote(remoteUrl) {
  // Example: git@github.com:owner/repo.git
  const match = /^(?:[^@]+@)?([^:]+):(.+)$/.exec(String(remoteUrl || "").trim());
  if (!match) return null;
  return { host: match[1], path: match[2] };
}

function parseUrlLikeRemote(remoteUrl) {
  try {
    const parsed = new URL(String(remoteUrl || "").trim());
    return { host: parsed.hostname, path: parsed.pathname.replace(/^\/+/, "") };
  } catch { /* not a valid URL */
    return null;
  }
}

function canonicalRepoId(remoteUrl) {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return null;

  const parsed = raw.includes("://") ? parseUrlLikeRemote(raw) : (parseScpLikeRemote(raw) || parseUrlLikeRemote(raw));
  if (!parsed) return null;

  const host = String(parsed.host || "").trim().toLowerCase();
  const cleanPath = String(parsed.path || "")
    .trim()
    .replaceAll(/(^\/+)|(\/+$)/g, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  const segments = cleanPath.split("/").filter(Boolean);
  if (!host || segments.length < 2) return null;

  // Keep full repository path (owner/subgroups/repo) to avoid collisions in nested groups.
  return `${host}/${segments.join("/")}`;
}

/**
 * KJC-BUG-0226 (issue #1838) — la clave que el REPO declara en su
 * sonar-project.properties es la que el servidor conoce, porque es con la que
 * el scanner sube el analisis. Sin leerla aqui, kj escaneaba un proyecto y
 * preguntaba por otro (una clave derivada del remote), y el audit acababa
 * listando issues de repos ajenos del mismo SonarQube.
 *
 * Sincrono y tolerante: sin fichero, ilegible o sin la clave, se sigue por
 * donde se iba.
 */
function declaredProjectKey(cwd) {
  try {
    const raw = fs.readFileSync(path.join(cwd, "sonar-project.properties"), "utf8");
    for (const line of raw.split("\n")) {
      const m = /^\s*sonar\.projectKey\s*=\s*(.+?)\s*$/.exec(line);
      if (m) return m[1];
    }
  } catch { /* sin properties legible: se deriva como siempre */ }
  return null;
}

// HU-5656: the key SonarCloud knows the project by, used as written: never lowercased, rewritten nor derived from the remote.
// The resolver and the preflight pick it and validate it the same way, so the preflight never passes a key the resolver rejects.
const writtenSonarcloudKey = (config, options) => options.projectKey || config.sonarcloud.project_key;
const sonarcloudProjectKey = (config, options) =>
  requiredSonarcloudKey(writtenSonarcloudKey(config, options), "sonarcloud.project_key");

/** HU-5656: the key of the server resolveSonarTarget names, for it alone: SonarCloud's as written, else SonarQube's. */
export async function resolveSonarProjectKey(config, options = {}) {
  if (isSonarcloudEnabled(config)) return sonarcloudProjectKey(config, options);
  return resolveSonarqubeProjectKey(config, options);
}

// HU-5656: SonarQube's key alone, whatever sonarcloud says: scanner.js, api.js, the audit and `kj sonar open` send it to its host.
export async function resolveSonarqubeProjectKey(config, options = {}) {
  const explicit = String(
    options.projectKey || process.env.KJ_SONAR_PROJECT_KEY || config?.sonarqube?.project_key || ""
  ).trim();
  if (explicit) {
    return normalizeProjectKey(explicit);
  }

  // KJC-BUG-0226: lo que el repo declara manda sobre lo que kj derivaria, que
  // es justo lo que el scanner ya hace al subir el analisis. Solo con un `cwd`
  // explicito: quien no dice que directorio le importa se queda como estaba, y
  // asi esto no cambia el comportamiento de nadie mas que el de la consulta.
  if (options.cwd) {
    const declared = declaredProjectKey(options.cwd);
    if (declared) return normalizeProjectKey(declared);
  }

  const remote = await runCommand("git", ["config", "--get", "remote.origin.url"]);
  const remoteUrl = String(remote.stdout || "").trim();
  if (remote.exitCode !== 0 || !remoteUrl) {
    throw new Error(
      "Missing git remote.origin.url. Configure remote origin or set sonarqube.project_key explicitly."
    );
  }

  const repoId = canonicalRepoId(remoteUrl);
  if (!repoId) {
    throw new Error(
      "Unable to parse git remote.origin.url. Use a valid SSH/HTTPS remote or set sonarqube.project_key explicitly."
    );
  }

  const repo = slug(repoId.split("/").pop());
  return normalizeProjectKey(`kj-${repo}-${digest(repoId)}`);
}

/**
 * Non-throwing predicate: can a SonarQube project key be resolved for `config`?
 *
 * Used by callers (audit collector, run-loop SonarStage) that want to skip
 * the Sonar work cleanly instead of letting `resolveSonarqubeProjectKey` throw
 * "Missing git remote.origin.url" deep inside the scanner. The scanner's
 * thrown error is fine for an explicit `kj sonar` call (the user asked
 * for it), but for implicit pipeline gates it produces a noisy "Sonar
 * scan failed" loop in fresh /tmp/... repos.
 *
 * Returns true when EITHER:
 *   - an explicit `project_key` is set (env var, config, or per-call option),
 *   - OR `git config --get remote.origin.url` succeeds with a non-empty value.
 *
 * Side-effect-free apart from the git probe.
 *
 * @param {object} config
 * @param {object} [options]
 * @param {string} [options.projectKey]
 * @returns {Promise<boolean>}
 */
export async function canResolveSonarqubeProjectKey(config, options = {}) {
  const explicit = String(
    options.projectKey || process.env.KJ_SONAR_PROJECT_KEY || config?.sonarqube?.project_key || ""
  ).trim();
  if (explicit) return true;
  // try/catch (instead of `.catch(...)`) tolerates two legitimate test
  // realities: a runCommand mock that returns undefined, and a real
  // promise rejection from a missing git binary. Either way we treat
  // it as "no remote available" and let the caller skip Sonar cleanly.
  let remote;
  try { remote = await runCommand("git", ["config", "--get", "remote.origin.url"]); }
  catch { return false; }
  if (!remote) return false;
  return remote.exitCode === 0 && String(remote.stdout || "").trim().length > 0;
}

/** HU-5656: resolveSonarProjectKey's preflight: SonarCloud's key as written, else canResolveSonarqubeProjectKey's answer. */
export async function canResolveSonarProjectKey(config, options = {}) {
  if (isSonarcloudEnabled(config)) return isSonarcloudKey(writtenSonarcloudKey(config, options));
  return canResolveSonarqubeProjectKey(config, options);
}
