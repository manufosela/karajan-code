// HU-5180 (KJC-BUG-0694): a team's hooks in another folder (husky, .githooks) stop running once core.hooksPath is .karajan/hooks.
// kj's hooks chain the common .git/hooks, so kj harden leaves a shim there per hook name it manages; no template changes (ADR 0069).
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import { runCommand } from "../utils/process.js";
import { SHEBANG } from "./hook-templates.js";

const KJ_HOOKS = ".karajan/hooks";
const SHIM_HEAD = `${SHEBANG}\n# kj:team-hook (kj harden, HU-5180): runs the team's hook of the folder below.\n`;
const GIT_HOOKS = new Set("applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push post-rewrite pre-auto-gc reference-transaction push-to-checkout sendemail-validate post-index-change".split(" "));

/** POSIX sh. `folder` and `hook` hold only safe characters (isSafe, PROFILE_HOOKS). It never calls itself nor kj's own hook. */
const shimFor = (folder, hook) => `${SHIM_HEAD}kj_folder='${folder}'
kj_top="$(git rev-parse --show-toplevel)" || exit 1
kj_dir="$(cd "$kj_top/$kj_folder" 2>/dev/null && pwd -P)" || exit 0
case "$kj_dir" in "$(cd "$(dirname "$0")" && pwd -P)" | */${KJ_HOOKS}) exit 0 ;; esac
kj_hook="$kj_top/$kj_folder/${hook}"
if [ -f "$kj_hook" ] && [ -x "$kj_hook" ]; then exec "$kj_hook" "$@"; fi
`;

const statOf = (path) => statSync(path, { throwIfNoEntry: false });
const isDir = (path) => statOf(path)?.isDirectory() === true;
const isKjFolder = (folder) => folder === KJ_HOOKS || folder.endsWith(`/${KJ_HOOKS}`);
/** A link can leave the working tree though its path does not. A folder this worktree lacks is no escape. */
const staysInside = (folder) => (root) =>
  !isDir(join(root, folder)) || `${realpathSync(join(root, folder))}${sep}`.startsWith(`${realpathSync(root)}${sep}`);
const isSafe = (folder, roots) => /^(?!\/|\.\.(\/|$))[\w./-]+$/.test(folder) && roots.every(staysInside(folder));

/** Whether .git/hooks/<hook> holds what kj never overwrites: anything but its own shim, or a path through a link. */
function isForeign(file) {
  if (lstatSync(dirname(file), { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return Boolean(stat) && !(stat.isFile() && readFileSync(file, "utf8").startsWith(SHIM_HEAD));
}

/** The clone before kj sets core.hooksPath; null when git does not know this repo. */
async function readClone(projectDir) {
  const git = async (...args) => (await runCommand("git", args, { cwd: projectDir })).stdout?.trim() ?? "";
  const common = await git("rev-parse", "--git-common-dir");
  if (!common) return null;
  // The value git honours: a global one is the machine's folder, which kj's hooks already chain; a worktree one wins over kj's.
  const [scope, value] = (await git("config", "--show-scope", "--type=path", "--get", "core.hooksPath")).split("\t");
  const configured = ["local", "worktree"].includes(scope) && value ? posix.normalize(value).replace(/(?<=.)\/$/, "") : "";
  const roots = (await git("worktree", "list", "--porcelain")).split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  const global = await git("config", "--global", "--type=path", "--get", "core.hooksPath");
  return { shadows: scope === "worktree" && !isKjFolder(configured), hooksDir: join(resolve(projectDir, common), "hooks"), configured, global, roots };
}

/** kj's own shim at .git/hooks/<hook>: its text, else null (nothing there, or not kj's). */
const kjShim = (file) => (lstatSync(file, { throwIfNoEntry: false }) && !isForeign(file) ? readFileSync(file, "utf8") : null);

/** Hardened before HU-5180 the previous value is lost: kj's shims recorded it, else an installed husky (.husky/_) left a trace. */
function remembered({ hooksDir, roots }) {
  const recorded = [...GIT_HOOKS].map((hook) => /^kj_folder='(.+)'$/m.exec(kjShim(join(hooksDir, hook)) ?? "")?.[1]).find(Boolean);
  // HU-5887 (ADR 0089): a versioned .githooks folder is where the team's own checks live; it is the last resort.
  return [recorded, ".husky/_", ".githooks"].find((folder) => folder && roots.some((root) => isDir(join(root, folder)))) ?? null;
}

/** No team folder any more: kj's own shims go; any other file in .git/hooks stays. */
function dropShims(hooksDir) {
  for (const hook of GIT_HOOKS) if (kjShim(join(hooksDir, hook)) !== null) rmSync(join(hooksDir, hook));
}

const realOf = (path) => (isDir(path) ? realpathSync(path) : null);
/** The folder the clone points at, else the recovered one; the global one (same real directory) is already chained by kj's hooks. */
function teamFolder(projectDir, clone) {
  const { hooksDir, configured, global } = clone;
  const isGitOwn = configured === ".git/hooks" || resolve(projectDir, configured) === hooksDir;
  const chosen = configured && !isKjFolder(configured) && !isGitOwn ? configured : null;
  const folder = chosen ?? (!configured || isKjFolder(configured) ? remembered(clone) : null);
  const real = folder && realOf(resolve(projectDir, folder));
  return real && global && real === realOf(resolve(projectDir, global)) ? null : folder;
}

/** The team's executable hooks no shim runs: kj does not route their events (HU-5185), so the warning names them. */
function unrouted(folder, roots, installed) {
  const isRun = (name) => roots.some((root) => (statOf(join(root, folder, name))?.mode & 0o111) > 0);
  const names = roots.flatMap((root) => (isDir(join(root, folder)) ? readdirSync(join(root, folder)) : []));
  const left = [...new Set(names)].filter((name) => GIT_HOOKS.has(name) && !installed.includes(name) && isRun(name)).sort();
  return left.length ? [`the team's ${folder}/${left.join(", ")} do not run while core.hooksPath is ${KJ_HOOKS} (kj does not route those events yet)`] : [];
}

/** Chain the team's hooks folder through the common .git/hooks. Call it BEFORE core.hooksPath is overwritten.
 * @param {{projectDir: string, installed: string[], dryRun?: boolean}} args installed: the hooks kj writes in .karajan/hooks
 * @returns {Promise<{folder: string|null, hooks: string[], notes: string[]}>} hooks: the ones the folder has now that kj's shims run */
export async function chainTeamHooks({ projectDir, installed, dryRun = false }) {
  const clone = await readClone(projectDir);
  const found = clone && teamFolder(projectDir, clone);
  const folder = found && isSafe(found, clone.roots) ? found : null;
  const notes = found && !folder ? [`the hooks in ${JSON.stringify(found)} are not chained: only a relative folder inside the repo, with plain characters, is`] : [];
  if (clone?.shadows) notes.push("core.hooksPath set for this worktree still wins over kj's: run git config --worktree --unset core.hooksPath");
  const hooks = [];
  if (clone && !found && !dryRun) dropShims(clone.hooksDir);
  // Every name kj installs, so a hook the team adds later runs too; a name kj does not install is never reached.
  for (const hook of folder ? installed : []) {
    const target = join(clone.hooksDir, hook);
    const foreign = isForeign(target);
    const has = clone.roots.some((root) => statOf(join(root, folder, hook))?.isFile());
    if (has && foreign) notes.push(`the team's ${folder}/${hook} is not chained: .git/hooks/${hook} is not kj's, and kj never overwrites it`);
    else if (has) hooks.push(hook);
    if (dryRun || foreign) continue;
    mkdirSync(clone.hooksDir, { recursive: true });
    writeFileSync(target, shimFor(folder, hook));
    chmodSync(target, 0o755);
  }
  if (folder) notes.push(...unrouted(folder, clone.roots, installed));
  return { folder, hooks, notes };
}
