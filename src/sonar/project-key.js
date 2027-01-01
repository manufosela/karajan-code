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

// HU-6231: with no cwd, git runs where the process does and is launched as always, with no options argument.
const runGit = (cwd, args) => (cwd ? runCommand("git", args, { cwd }) : runCommand("git", args));

// HU-6231: the real common git dir of the clone (its lanes share it), or null outside git. Only an absolute
// path that exists counts: anything else git answers, or a probe that throws, is "outside git".
async function commonGitDir(cwd) {
  try {
    const probe = await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const gitDir = probe?.exitCode === 0 ? String(probe.stdout || "").trim() : "";
    return path.isAbsolute(gitDir) ? fs.realpathSync(gitDir) : null;
  } catch {
    return null;
  }
}

// HU-6231: kj-local-<12 hex of sha256 of the real common git dir>: stable across lanes, no path text, nothing stored.
const localKeyOf = (gitDir) => `kj-local-${crypto.createHash("sha256").update(gitDir).digest("hex").slice(0, 12)}`;

async function originUrl(cwd) {
  const remote = await runGit(cwd, ["config", "--get", "remote.origin.url"]);
  return remote?.exitCode === 0 ? String(remote.stdout || "").trim() : "";
}

function remoteKeyOf(repoId) {
  const repo = slug(repoId.split("/").pop());
  return normalizeProjectKey(`kj-${repo}-${digest(repoId)}`);
}

const keySetByHand = (config, options) =>
  String(options.projectKey || process.env.KJ_SONAR_PROJECT_KEY || config?.sonarqube?.project_key || "").trim();

/** HU-6232: the keys kj derives for the clone at `cwd`, each null when it cannot; both null when a key is set by hand or declared. */
export async function derivedSonarqubeKeys(config, cwd) {
  if (keySetByHand(config, {}) || declaredProjectKey(cwd)) return { localKey: null, remoteKey: null };
  const gitDir = await commonGitDir(cwd);
  const repoId = canonicalRepoId(await originUrl(cwd));
  return { localKey: gitDir ? localKeyOf(gitDir) : null, remoteKey: repoId ? remoteKeyOf(repoId) : null };
}

// HU-5656: SonarQube's key alone, whatever sonarcloud says: scanner.js, api.js, the audit and `kj sonar open` send it to its host.
export async function resolveSonarqubeProjectKey(config, options = {}) {
  const explicit = keySetByHand(config, options);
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

  const remoteUrl = await originUrl(options.cwd);
  const repoId = canonicalRepoId(remoteUrl);
  if (!repoId) {
    // HU-6231: no origin, or one that is not SSH/HTTPS, keys the project by its clone; outside git, the errors as always.
    const gitDir = await commonGitDir(options.cwd);
    if (gitDir) return localKeyOf(gitDir);
    throw new Error(remoteUrl
      ? "Unable to parse git remote.origin.url. Use a valid SSH/HTTPS remote or set sonarqube.project_key explicitly."
      : "Missing git remote.origin.url. Configure remote origin or set sonarqube.project_key explicitly.");
  }

  return remoteKeyOf(repoId);
}

/**
 * Non-throwing predicate: can a SonarQube project key be resolved for `config`?
 *
 * Used by callers (audit collector, run-loop SonarStage) that want to skip
 * the Sonar work cleanly outside a git repository, where no key can be derived.
 *
 * True exactly when resolveSonarqubeProjectKey resolves: a declared or
 * configured key, an SSH/HTTPS origin remote, or (HU-6231) any git repository,
 * which with no usable origin gets its own local `kj-local-` key. A git that
 * cannot run (no binary) is false too.
 *
 * Side-effect-free apart from the git probes.
 *
 * @param {object} config
 * @param {object} [options]
 * @param {string} [options.projectKey]
 * @param {string} [options.cwd]
 * @returns {Promise<boolean>}
 */
export async function canResolveSonarqubeProjectKey(config, options = {}) {
  try {
    await resolveSonarqubeProjectKey(config, options);
    return true;
  } catch {
    return false;
  }
}

/** HU-5656: resolveSonarProjectKey's preflight: SonarCloud's key as written, else canResolveSonarqubeProjectKey's answer. */
export async function canResolveSonarProjectKey(config, options = {}) {
  if (isSonarcloudEnabled(config)) return isSonarcloudKey(writtenSonarcloudKey(config, options));
  return canResolveSonarqubeProjectKey(config, options);
}
