// HU-5983: kj test and kj code name the project's package manager to the agent, and fail when
// another one changed the installed dependencies, the root's or a nested package's.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { declaredPackageManager, hasLockfile, LOCKFILES } from "../harden/workflow-engine.js";
import { PM_COMMANDS } from "../harden/workflow-templates.js";
import { gitOrNull } from "../utils/main-checkout.js";
import { HOOK_RUNNERS } from "./harden.js";

/** The project's root, among its packages' directories (relative to it, as git names them). */
const ROOT = ".";

/** What each manager leaves in node_modules when it installs. */
const MARKS = {
  npm: [".package-lock.json"],
  pnpm: [".modules.yaml"],
  yarn: [".yarn-integrity", ".yarn-state.yml"],
  bun: [".bun"],
};

/** Who can install without leaving a mark (bun's hoisted installer), with the lockfiles in a package's directory that name it. */
const UNMARKED = { bun: LOCKFILES.bun };

/** The command that installs what the package's lockfile says or, as that one fails without a lockfile, a plain install. */
const restoreCommand = (packageDir, pm) => {
  if (!hasLockfile(packageDir, pm)) return `${pm} install`;
  // bun is not in PM_COMMANDS: adding it there would change the CI workflows kj harden writes.
  return PM_COMMANDS[pm]?.install ?? "bun install --frozen-lockfile";
};

const stamp = (file) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : null;
};

const readStamps = (dir, namesByManager) =>
  Object.entries(namesByManager).flatMap(([pm, names]) => names.map((name) => ({ pm, stamp: stamp(join(dir, name)) })));

/**
 * Which directory (or link) a package is: its inode and, since a freed one is reused, its birth. Never the mtime, which
 * a tool that only writes inside it (npm rebuild) moves. Where the file system records no birth (birthtimeMs is 0) the
 * inode decides alone: a missed replacement is better there than accusing that tool.
 */
const identity = (path) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.birthtimeMs}` : null;
};

/** The packages in node_modules and in its @scope folders (not through a linked one); the dot entries (.bin, .cache, .vite) are the tools'. */
const installedPackages = (dir) =>
  (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).filter(({ name }) => !name.startsWith(".")).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.name.startsWith("@") && entry.isDirectory() ? installedPackages(path) : `${path} ${identity(path)}`;
  });

const snapshot = (packageDir) => {
  const modules = join(packageDir, "node_modules");
  return {
    gone: !existsSync(packageDir),
    marks: readStamps(modules, MARKS),
    lockfiles: readStamps(packageDir, UNMARKED),
    packages: new Set(installedPackages(modules)),
  };
};

/** The root and every directory whose package.json git tracks, never one inside node_modules; outside a git repository, only the root. */
function packageDirs(projectDir) {
  if (gitOrNull(["rev-parse", "--git-dir"], projectDir) === null) return [ROOT];
  const options = { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  const listed = execFileSync("git", ["ls-files", "-z", "--", ":(glob)**/package.json"], options);
  const manifests = listed.split("\0").filter((file) => file && !file.split("/").includes("node_modules"));
  return [...new Set([ROOT, ...manifests.map((file) => posix.dirname(file))])]; // git lists a file in conflict once per version
}

/** The directories above one, nearest first, up to the root. */
const dirsAbove = (dir) => (dir === ROOT ? [] : [posix.dirname(dir), ...dirsAbove(posix.dirname(dir))]);

/**
 * The packages that declare their manager. `dirs`: the package and those below it that declare none and have no nearer one;
 * a package with none above it is in no list. `above`: the install roots it is in, which may have it as a workspace.
 * `restore`: the command that restores its dependencies, by the lockfile it has now: the agent can add or delete it.
 */
function installRoots(projectDir) {
  const managers = new Map(packageDirs(projectDir).map((dir) => [dir, declaredPackageManager(join(projectDir, dir))]));
  const rootsAmong = (dirs) => dirs.filter((dir) => managers.get(dir)).map((dir) => ({ dir, pm: managers.get(dir) }));
  const members = Map.groupBy(managers.keys(), (dir) => rootsAmong([dir, ...dirsAbove(dir)])[0]?.dir);
  return rootsAmong([...managers.keys()]).map((root) => ({
    ...root,
    dirs: members.get(root.dir),
    above: rootsAmong(dirsAbove(root.dir)),
    restore: restoreCommand(join(projectDir, root.dir), root.pm),
  }));
}

function hasTestScript(packageDir) {
  try {
    return Boolean(JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).scripts?.test);
  } catch {
    return false; // no or unreadable package.json: no test command to name
  }
}

/**
 * What the agent is told: the root's manager, and a line for each nested install root whose manager is not the root's, or not
 * that of an install root it is in. Null when no package declares one.
 */
function promptSection(projectDir, roots) {
  const testCommand = ({ dir, pm }) => (hasTestScript(join(projectDir, dir)) ? [`Run its tests with \`${HOOK_RUNNERS[pm].test}\`.`] : []);
  const root = roots.find(({ dir }) => dir === ROOT);
  const own = root ? [
    `This project's package manager is ${root.pm}.`,
    ...testCommand(root),
    "Never install or change dependencies with any other package manager.",
  ] : [];
  const nested = roots.filter(({ pm, above }) => [root, ...above].some((outer) => outer?.pm !== pm)).map((inner) => [
    `In ${inner.dir} the package manager is ${inner.pm}.`,
    ...testCommand(inner),
    "Never install or change its dependencies with any other.",
  ].join(" "));
  return roots.length ? ["## Package manager", ...own, ...nested].join("\n") : null;
}

/** The managers with a file that appeared or changed. */
const changedBy = (before, now) => now.filter((file, i) => file.stamp && file.stamp !== before[i].stamp).map((file) => file.pm);

/** Whether packages were added, removed or replaced; a package the agent deleted or moved took its node_modules along, no install did. */
const packagesChanged = (before, now) => !now.gone && before.packages.symmetricDifference(now.packages).size > 0;

/** Whether an install by the install root's own manager shows: it leaves a mark, and what was installed before the run has it. */
const ownInstallShows = (pm, snapshots) => !(pm in UNMARKED)
  && (snapshots.every(({ packages }) => packages.size === 0) || snapshots.some(({ marks }) => marks.some((mark) => mark.pm === pm && mark.stamp)));

/**
 * `others`: who changed the node_modules of an install root's packages between two snapshots, other than its manager.
 * `changed`: which of those packages, the ones with another's mark or, with no such mark, the ones whose contents changed.
 * Both are empty when nobody did.
 */
function foreignChanges({ pm, dirs, above }, before, now) {
  const installersIn = (dir) => changedBy(before.get(dir).marks, now.get(dir).marks);
  const others = new Set(dirs.flatMap((dir) => [...installersIn(dir), ...changedBy(before.get(dir).lockfiles, now.get(dir).lockfiles)]));
  others.delete(pm);
  const marked = dirs.filter((dir) => installersIn(dir).some((name) => name !== pm));
  const replaced = dirs.filter((dir) => packagesChanged(before.get(dir), now.get(dir)));
  // A workspace's own install writes its mark only in the workspace's root: one above, if this one declares its manager too.
  const ownInstall = [...dirs, ...above.map((outer) => outer.dir)].some((dir) => installersIn(dir).includes(pm));
  // Both may install in one run: the own mark explains the packages only when no other manager left a trace.
  const unexplained = replaced.length > 0 && (others.size > 0 || (!ownInstall && ownInstallShows(pm, dirs.map((dir) => before.get(dir)))));
  if (!unexplained && !marked.length) return { others: [], changed: [] };
  return { others: others.size ? [...others] : ["another package manager"], changed: marked.length ? marked : replaced };
}

function violationMessage({ dir, pm, restore, others, changed }) {
  const modules = changed.map((name) => posix.join(name, "node_modules")).join(" and ");
  const [owner, where] = dir === ROOT ? ["this project", ""] : [dir, ` (run it in ${dir})`];
  return `${modules} ${changed.length > 1 ? "were" : "was"} changed by ${others.join(" and ")}, but ${owner} uses ${pm}. Restore the dependencies with: ${restore}${where}.`;
}

/**
 * Take it BEFORE the agent runs: the agent can add the lockfile that would change the answer.
 * `watch(run)` returns `{ result }`, or `{ violation }` when the dependencies were changed (a line for each
 * install root), also when `run` threw. With no declared package manager there is no section and nothing to check.
 */
export function packageManagerGuard(projectDir) {
  const roots = installRoots(projectDir);
  const snapshots = () => new Map(roots.flatMap(({ dirs }) => dirs).map((dir) => [dir, snapshot(join(projectDir, dir))]));
  const before = snapshots();
  const watch = async (run) => {
    let result;
    let failure = null;
    try { result = await run(); } catch (err) { failure = err; }
    const now = snapshots();
    const violations = roots.map((root) => ({ ...root, ...foreignChanges(root, before, now) })).filter(({ others }) => others.length);
    if (violations.length) {
      const agentError = failure?.message ?? (result.ok ? null : result.error);
      const failed = agentError ? ` The agent also failed: ${agentError}` : "";
      return { violation: violations.map(violationMessage).join("\n") + failed };
    }
    if (failure) throw failure;
    return { result };
  };
  return { section: promptSection(projectDir, roots), watch };
}
