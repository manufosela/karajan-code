// HU-5558 (ADR 0077, 0078): installing or updating kj migrates the home and every project it governs;
// the first kj command in a project the pass missed migrates that one before its own work.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { trustStorePath } from "../trust/store.js";
import { gitOrNull } from "../utils/main-checkout.js";
import { getKarajanHome } from "../utils/paths.js";
import { runCommand } from "../utils/process.js";
import { hasPendingMigrations, runHomeMigrations, runProjectMigrations } from "./runner.js";

const toStderr = (line) => process.stderr.write(`${line}\n`);
const realpathOrNull = (dir) => { try { return realpathSync(dir); } catch { return null; } };

/** git's own answer in `dir`: its work tree's toplevel and git common dir, realpaths; null outside git; undefined when git cannot say. */
function workTreeOf(dir) {
  try {
    const out = gitOrNull(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], dir);
    if (out === null) return null;
    const [top, commonDir] = out.split("\n").map(realpathOrNull);
    return top && commonDir ? { top, commonDir } : undefined;
  } catch { return undefined; }
}

// A trust store key is a repo's git common dir, else the folder of a project outside git. An entry names the folder kj was
// asked from (`dir`); an older entry, the key's own: `<x>` for `<x>/.git`. Only `dir` tells a --separate-git-dir named .git
// from a repo: git, run in the folder that holds that git dir, answers the folder as its work tree.
function folderNamed(key, entry) {
  if (typeof entry?.dir === "string" && path.isAbsolute(entry.dir)) return entry.dir;
  return path.basename(key) === ".git" ? path.dirname(key) : key;
}

// A git dir's own layout: a git that cannot read one answers there as outside git, so its failed lookup proves nothing.
const isGitDir = (folder) => ["HEAD", "objects", "refs"].every((name) => existsSync(path.join(folder, name)));

// The folder when git, run there, agrees: the toplevel of a work tree whose common dir is the key, or, for a key outside git,
// a folder in no work tree and no git dir. What fails is skipped: the first kj command in its real work tree migrates it.
function verified(key, folder) {
  const tree = workTreeOf(folder);
  if (tree === null) return folder === key && !isGitDir(folder) ? folder : null;
  return tree?.top === realpathOrNull(folder) && tree.commonDir === realpathOrNull(key) ? folder : null;
}

/** The folders of the projects the home's trusted-repos.json lists, as git places them now; none when it cannot be read. */
export function governedProjects(home = getKarajanHome()) {
  let store;
  try { store = JSON.parse(readFileSync(trustStorePath(home), "utf8")); } catch { return []; }
  const entries = typeof store === "object" && store !== null ? Object.entries(store) : [];
  const folders = entries.filter(([key]) => path.isAbsolute(key)).map(([key, entry]) => verified(key, folderNamed(key, entry)));
  return [...new Set(folders)].filter((folder) => folder !== null);
}

/** One line per home or project a migration changed or failed in: each part names its file, never a value. */
function say(write, { reports, failures }) {
  const parts = [...reports, ...failures];
  if (parts.length) write(`kj migrations: ${parts.join(" | ")}`);
}

async function migrate(folders, write) {
  say(write, await runHomeMigrations());
  for (const folder of folders) say(write, await runProjectMigrations(folder));
}

/** The install/update pass: the home, then each governed project; a project that fails never stops the others. */
export const migrateGoverned = ({ write = toStderr } = {}) => migrate(governedProjects(), write);

// The git work tree around `cwd`, keyed by its common dir; outside git, `cwd` itself, keyed by its realpath as the trust store and the ledger do.
async function projectAround(cwd) {
  const res = await runCommand("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
  const [top, commonDir] = res?.exitCode === 0 ? res.stdout.trim().split("\n") : [];
  if (top && commonDir) return { folder: top, key: realpathSync(commonDir), inGit: true };
  const folder = realpathSync(cwd);
  return { folder, key: folder, inGit: false };
}

/** Before a command: the project around `cwd`, if it or the home has a migration pending; outside git, only a folder kj governs. */
export async function migrateCurrentProject({ cwd = process.cwd(), write = toStderr } = {}) {
  const { folder, key, inGit } = await projectAround(cwd);
  if (hasPendingMigrations(key) && (inGit || governedProjects().includes(folder))) await migrate([folder], write);
}
