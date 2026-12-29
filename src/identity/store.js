/**
 * Identity lock — store (IDN-A, KJC-TSK-0762, epic KJC-PCS-0079).
 *
 * Each CLONE declares the identity it is worked with: the gh account and the
 * git email. It is per developer, not per project, so it lives in
 * `.karajan/identity.local.yml`, never tracked (this module keeps it out of
 * git, see ensureIgnored). Born from the 2026-08-20 incident: one `gh` call without an
 * explicit account switch posted as a client account on a public repo.
 */

import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import yaml from "js-yaml";
import { openPlainFile } from "../utils/plain-dir.js";

export const IDENTITY_FILE = ".karajan/identity.local.yml";

/** @param {string} projectDir */
export function identityPath(projectDir) {
  return join(projectDir, ".karajan", "identity.local.yml");
}

/**
 * @param {string} projectDir
 * @returns {{gh_user: string, git_email: string, declared_at: string, gh_config_dir?: string}|null}
 */
export function readIdentity(projectDir) {
  const p = identityPath(projectDir);
  if (!existsSync(p)) return null;
  let parsed;
  try {
    parsed = yaml.load(readFileSync(p, "utf8"));
  } catch {
    return null; // corrupt or half-written file = no identity (review catch)
  }
  if (!parsed || typeof parsed !== "object" || !parsed.gh_user || !parsed.git_email) return null;
  const identity = { gh_user: String(parsed.gh_user), git_email: String(parsed.git_email), declared_at: String(parsed.declared_at || "") };
  // KJC-BUG-0530: the gh config dir that holds this clone's account, when it is not gh's default one.
  if (typeof parsed.gh_config_dir === "string" && parsed.gh_config_dir) identity.gh_config_dir = expandHome(parsed.gh_config_dir);
  return identity;
}

const expandHome = (dir) => (dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir);

/**
 * Write the declaration and make sure it never gets tracked. Fails loud on
 * an incomplete identity — a half-declared lock is no lock.
 * @param {string} projectDir
 * @param {{gh_user: string, git_email: string}} identity
 */
export function writeIdentity(projectDir, identity) {
  for (const field of ["gh_user", "git_email"]) {
    if (!identity?.[field] || typeof identity[field] !== "string") {
      throw new Error(`identity: "${field}" is required (got ${JSON.stringify(identity?.[field])})`);
    }
  }
  // Ignore FIRST, write SECOND (review catch): if the ignore step fails, no
  // unignored identity file is ever left on disk for git to pick up.
  ensureIgnored(projectDir);
  mkdirSync(join(projectDir, ".karajan"), { recursive: true });
  const record = { gh_user: identity.gh_user, git_email: identity.git_email, declared_at: new Date().toISOString() };
  if (identity.gh_config_dir) record.gh_config_dir = identity.gh_config_dir;
  writeFileSync(identityPath(projectDir), yaml.dump(record, { lineWidth: 120 }), "utf8");
  return record;
}

/** HU-6277: in a git repo, nothing when git already ignores the identity, else a line in .git/info/exclude; outside git, the .gitignore. */
function ensureIgnored(projectDir) {
  const git = (...args) => execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  let exclude;
  try {
    exclude = join(git("rev-parse", "--path-format=absolute", "--git-common-dir").trim(), "info", "exclude"); // --git-path would resolve a link
  } catch {
    return ignoreInGitignore(projectDir);
  }
  if (ignoredByGit(git)) return;
  const line = `**/${IDENTITY_FILE}`;
  mkdirSync(dirname(exclude), { recursive: true });
  appendLine(exclude, line);
  if (!ignoredByGit(git)) throw new Error(`identity: git still does not ignore ${IDENTITY_FILE}: it is tracked, or a .gitignore rule such as !/${IDENTITY_FILE} wins over ${exclude}. Fix that, then run kj identity set again`);
}

/** Reads and appends through one descriptor of a plain file: a link or a FIFO there is refused. */
function appendLine(exclude, line) {
  let fd;
  try { fd = openPlainFile(exclude, constants.O_APPEND | constants.O_CREAT | constants.O_RDWR); } catch (err) {
    throw new Error(`identity: ${exclude} is a link or not a plain file: add the line ${line} to it by hand and run kj identity set again`, { cause: err });
  }
  try { const text = readFileSync(fd, "utf8");
    if (!text.split("\n").some((existing) => existing.trim() === line)) writeSync(fd, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`); } finally { closeSync(fd); }
}

/** git check-ignore: 0 ignored, 1 not ignored; anything else is a git that cannot answer. */
function ignoredByGit(git) {
  try {
    git("check-ignore", "-q", "--", IDENTITY_FILE);
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw new Error(`identity: git could not say whether ${IDENTITY_FILE} is ignored (${err.message})`, { cause: err });
  }
}

function ignoreInGitignore(projectDir) {
  const ignorePath = join(projectDir, ".gitignore");
  const current = existsSync(ignorePath) ? readFileSync(ignorePath, "utf8") : "";
  if (current.split("\n").some((line) => line.trim() === IDENTITY_FILE)) return;
  const sep = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  writeFileSync(ignorePath, `${current}${sep}${IDENTITY_FILE}\n`, "utf8");
}
