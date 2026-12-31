/**
 * HU-6396: kj installs itself only in a project that is already in git. In a folder with no commit that holds files of
 * the person's, the commands that install kj stop before they write anything and print how to commit the project first.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { DEFAULT_BASE_BRANCH } from "../config/base-branch.js";
import { shellQuote } from "../docs/index-first.js";
import { inRepository, repoRoot } from "../git/index-state.js";
import { isGitRepo } from "../harden/harden-engine.js";
import { isPersonalMode } from "../harden/personal-mode.js";
import { PENDING_EXIT_CODE } from "../utils/pending-user-action.js";
import { getTemplatesRoot } from "../utils/templates-root.js";
import { isContract, repoHasCommits } from "./contract-commit.js";
import { OWNERSHIP_FILE, ownedByKj, readOwnership, recordOwned } from "./contract-ownership.js";

const NAMED = 5;
const COMMIT = 'git add -A && git commit -m "chore: first commit"';

const TEXT = {
  en: {
    first: "Your project has to be in git before kj is installed. Nothing has been written.",
    files: (count, folder) => `The folder ${folder} has no commit and holds ${count} file(s) of yours:`,
    more: (count) => `and ${count} more`,
    secrets: "Check that no key or password is among them, then commit the project:",
    again: "And run kj again:",
  },
  es: {
    first: "Tu proyecto tiene que estar en git antes de instalar kj. No se ha escrito nada.",
    files: (count, folder) => `La carpeta ${folder} no tiene ningún commit y contiene ${count} fichero(s) tuyos:`,
    more: (count) => `y ${count} más`,
    secrets: "Comprueba que entre ellos no hay ninguna clave ni contraseña y haz el commit del proyecto:",
    again: "Y vuelve a ejecutar kj:",
  },
};

const git = (cwd, args, env = {}) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: Infinity, env: { ...process.env, ...env } });

/** The folder the first commit covers: the whole worktree, from a subfolder too, or projectDir when it is in no repository. */
const folderToCommit = (projectDir) => (inRepository(projectDir) ? repoRoot(projectDir) : projectDir);

/**
 * The files in projectDir `git add -A` would commit: staged ones too, but for those gone from disk, which it takes out of
 * the index. Without a repository git answers from an empty one outside the folder.
 */
function filesToCommit(projectDir) {
  const paths = (args, env) => git(projectDir, [...args, "-z"], env).split("\0").filter(Boolean);
  const list = (env, ...more) => paths(["ls-files", "--cached", "--others", "--exclude-standard", ...more], env);
  if (inRepository(projectDir)) {
    const gone = paths(["diff-files", "--name-only", "--diff-filter=D", "--relative"]); // git's own answer: a dangling link is not gone
    return [...new Set(list()).difference(new Set(gone))];
  }
  const gitDir = mkdtempSync(join(tmpdir(), "kj-project-first-"));
  try {
    git(projectDir, ["init", "-q", "--bare", gitDir]);
    return list({ GIT_DIR: gitDir, GIT_WORK_TREE: projectDir }, `--exclude=${basename(gitDir)}`); // TMPDIR can be in projectDir
  } finally {
    rmSync(gitDir, { recursive: true, force: true });
  }
}

/**
 * A workflow of kj's CI gateway (kj init --scaffold-ci) as kj wrote it: outside the contract, so never in the ownership
 * record. kj writes regular files: a link, or anything else in its place, is the person's and is never read.
 */
function isGatewayWorkflow(folder, file) {
  const template = join(getTemplatesRoot(), "workflows", basename(file));
  const onDisk = join(folder, file);
  return `/${dirname(file)}`.endsWith("/.github/workflows") && existsSync(template) && existsSync(onDisk)
    && lstatSync(onDisk).isFile() && readFileSync(template).equals(readFileSync(onDisk));
}

/** What earlier runs of kj left and nobody has changed since. Each run records its own where it ran: in `folder` or in one of those `files` are in. */
function leftByKj(folder, files) {
  const ranIn = new Set([""]);
  for (const file of files) {
    for (let at = file.indexOf("/"); at !== -1; at = file.indexOf("/", at + 1)) ranIn.add(file.slice(0, at + 1));
  }
  const recorded = [...ranIn].filter((prefix) => existsSync(join(folder, prefix, OWNERSHIP_FILE)));
  return new Set(recorded.flatMap((prefix) => {
    const dir = join(folder, prefix);
    return [...ownedByKj(dir, Object.keys(readOwnership(dir)))].map((file) => `${prefix}${file}`);
  }));
}

/** Of the files to commit in `folder`, the person's: neither in a .karajan/ nor what an earlier run of kj left. */
function personsFiles(folder) {
  const files = filesToCommit(folder).filter((file) => !`/${file}`.includes("/.karajan/") && !isGatewayWorkflow(folder, file));
  const left = leftByKj(folder, files);
  return files.filter((file) => !left.has(file));
}

/** A control character in a file name never reaches the terminal. */
const printable = (file) => file.replaceAll(/\p{Cc}/gu, "?");

/**
 * The message that stops an installation, or null when it may go on.
 * @param {{projectDir: string, args: string[], lang?: "en"|"es"}} opts args: the kj command the person ran
 */
export function projectFirstMessage({ projectDir, args, lang = "en" }) {
  if (repoHasCommits(projectDir)) return null;
  let folder;
  let files;
  try {
    folder = folderToCommit(projectDir);
    files = personsFiles(folder);
  } catch (err) {
    if (err.code === "ENOENT" && err.path === "git") return null; // no git on this machine: each command already says so
    throw err;
  }
  if (files.length === 0) return null;
  const text = TEXT[lang];
  const named = files.slice(0, NAMED).map((file) => `  ${printable(file)}`);
  if (files.length > NAMED) named.push(`  ${text.more(files.length - NAMED)}`);
  // The branch is named: git's own default can be master, and with no remote kj takes main as the base of the first lane.
  const commit = inRepository(projectDir) ? COMMIT : `git init -b ${DEFAULT_BASE_BRANCH} && ${COMMIT}`;
  return [text.first, text.files(files.length, printable(folder)), ...named, text.secrets, `  ${commit}`, text.again, `  ${["kj", ...args].map(shellQuote).join(" ")}`].join("\n");
}

/**
 * With still no commit, the contract files in the folder are kj's: the installation started only because none was the
 * person's. Recorded, the next run does not take them for the person's.
 */
async function recordLeft(projectDir) {
  try {
    if (repoHasCommits(projectDir) || (await isPersonalMode(projectDir))) return;
    await recordOwned(projectDir, filesToCommit(projectDir).filter(isContract));
  } catch (err) {
    process.stderr.write(`⚠ kj could not record the files it left (${err.message}): the next run reads them as yours\n`);
  }
}

/**
 * Runs `install` unless the project has to be committed first: then it prints how and leaves exit code 3.
 * @param {() => Promise<any>} install
 * @param {{lang?: "en"|"es", json?: boolean, recordsItself?: boolean}} [opts] recordsItself: at the root of a repository
 *   the command already records what it leaves (kj env install, kj bootstrap and kj go)
 */
export async function installInCommittedProject(install, { lang = "en", json = false, recordsItself = false } = {}) {
  const projectDir = process.cwd();
  const message = projectFirstMessage({ projectDir, args: process.argv.slice(2), lang });
  if (message) {
    process.stderr.write(`${message}\n`);
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    process.exitCode = PENDING_EXIT_CODE;
    return undefined;
  }
  const hadCommits = repoHasCommits(projectDir);
  try {
    return await install();
  } finally {
    if (!hadCommits && !(recordsItself && isGitRepo(projectDir))) await recordLeft(projectDir);
  }
}
