/**
 * HU-9: Karajan is activated per project, so `kj go` first checks that the folder it runs
 * in is one. Plain checks, before anything is written: no model judges the folder and no
 * question is asked, since without a terminal it would wait on a board nobody has open.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { listChildRepos } from "../harden/transversal.mjs";
import { gitOrNull, samePath } from "../utils/main-checkout.js";
import { PENDING_EXIT_CODE, renderPendingBlock } from "../utils/pending-user-action.js";

const GENERAL_FOLDERS = ["Desktop", "Documents", "Downloads"];
const GROUP_DEPTH = 2; // ~/work/<repo> and ~/work/<team>/<repo>

const WHY = {
  personal: "this folder is not a project (it is your home folder, one above it, or a general one such as Downloads)",
  several: "this folder holds several projects, and Karajan is set up one project at a time",
  empty: "this folder is empty, so it is either a new project or the wrong folder",
};

const isPersonal = (dir, home) => {
  const down = path.relative(dir, home);
  const above = !path.isAbsolute(down) && down.split(path.sep)[0] !== "..";
  return above || path.dirname(dir) === dir;
};

/** The root of the repo dir is in; dir itself outside git, without git, or when that repo is the home folder's. */
function projectRoot(dir, home) {
  let top;
  try { top = gitOrNull(["rev-parse", "--show-toplevel"], dir); } catch (err) {
    if (err.cause?.code !== "ENOENT") throw err; // no git installed: kj bootstrap says so
  }
  return top && !isPersonal(realpathSync(top), home) ? realpathSync(top) : dir;
}

const isEmpty = (dir) => readdirSync(dir).every((name) => name.startsWith("."))
  && !(existsSync(path.join(dir, ".git")) && gitOrNull(["rev-list", "-n", "1", "--all"], dir));

/**
 * @param {string} cwd
 * @param {{home?: string, isNew?: boolean}} [opts] isNew: the person said an empty folder is a new project
 * @returns {{dir: string, stop: null|"personal"|"several"|"empty"}} the folder to prepare, or why it must not be
 */
export function judgeProjectFolder(cwd, { home = os.homedir(), isNew = false } = {}) {
  const realHome = existsSync(home) ? realpathSync(home) : path.resolve(home);
  const here = realpathSync(cwd);
  if (isPersonal(here, realHome)) return { dir: here, stop: "personal" };
  const dir = projectRoot(here, realHome);
  if (existsSync(path.join(dir, ".karajan"))) return { dir, stop: null };
  if (GENERAL_FOLDERS.some((name) => samePath(dir, path.join(realHome, name)))) return { dir, stop: "personal" };
  if (!existsSync(path.join(dir, ".git")) && listChildRepos(dir, GROUP_DEPTH).length > 1) return { dir, stop: "several" };
  return { dir, stop: !isNew && isEmpty(dir) ? "empty" : null };
}

const say = (text) => process.stdout.write(`${text}\n`);

/** Stands in the project's folder, or says what is missing and leaves exit code 3. @returns {boolean} whether to go on */
export function enterProjectFolder({ flags = {}, cwd = process.cwd(), home, print = say, chdir = process.chdir } = {}) {
  const { dir, stop } = judgeProjectFolder(cwd, { home, isNew: Boolean(flags.new) });
  if (stop) {
    const pending = [{ tool: "use a project you have", reason: "in its folder", command: "cd <your project> && kj go" }];
    if (stop === "empty") pending.push({ tool: "start a new project here", reason: dir, command: "kj go --new" });
    else pending.push({ tool: "start a new project", reason: "in a folder of its own", command: "mkdir <name> && cd <name> && kj go --new" });
    print(renderPendingBlock(pending, { why: WHY[stop], retry: "kj go" }));
    process.exitCode = PENDING_EXIT_CODE;
    return false;
  }
  if (!samePath(dir, realpathSync(cwd))) {
    print(`Estás en una subcarpeta: preparo el proyecto entero, en ${dir}.`);
    chdir(dir);
  }
  return true;
}
