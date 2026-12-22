// HU-5983: kj test and kj code name the project's package manager to the agent, and fail when
// another one changed the installed dependencies.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { declaredPackageManager } from "../harden/workflow-engine.js";
import { PM_COMMANDS } from "../harden/workflow-templates.js";
import { HOOK_RUNNERS } from "./harden.js";

/** What each manager leaves in node_modules when it installs. */
const MARKS = {
  npm: [".package-lock.json"],
  pnpm: [".modules.yaml"],
  yarn: [".yarn-integrity", ".yarn-state.yml"],
  bun: [".bun"],
};

/** Who can install without leaving a mark (bun's hoisted installer), with the lockfiles in the project's root that name it. */
const UNMARKED = { bun: ["bun.lock", "bun.lockb"] };

// bun is not in PM_COMMANDS: adding it there would change the CI workflows kj harden writes.
const restoreCommand = (pm) => PM_COMMANDS[pm]?.install ?? "bun install --frozen-lockfile";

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

const snapshot = (projectDir) => {
  const modules = join(projectDir, "node_modules");
  return { marks: readStamps(modules, MARKS), lockfiles: readStamps(projectDir, UNMARKED), packages: new Set(installedPackages(modules)) };
};

function hasTestScript(projectDir) {
  try {
    return Boolean(JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8")).scripts?.test);
  } catch {
    return false; // no or unreadable package.json: no test command to name
  }
}

function promptSection(projectDir, pm) {
  const test = hasTestScript(projectDir) ? `Run its tests with \`${HOOK_RUNNERS[pm].test}\`.` : null;
  return [
    "## Package manager",
    `This project's package manager is ${pm}.`,
    test,
    "Never install or change dependencies with any other package manager.",
  ].filter(Boolean).join("\n");
}

/** The managers with a file that appeared or changed. */
const changedBy = (before, now) => now.filter((file, i) => file.stamp && file.stamp !== before[i].stamp).map((file) => file.pm);

/** Whether an install by the project's own manager shows: it leaves a mark, and what was installed before the run has it. */
const ownInstallShows = (pm, { marks, packages }) =>
  !(pm in UNMARKED) && (packages.size === 0 || marks.some((mark) => mark.pm === pm && mark.stamp));

/** Who changed node_modules between two snapshots, other than the project's manager; empty when nobody did. */
function foreignChanges(pm, before, now) {
  const installers = changedBy(before.marks, now.marks);
  const packagesChanged = before.packages.symmetricDifference(now.packages).size > 0;
  const others = new Set([...installers, ...changedBy(before.lockfiles, now.lockfiles)]);
  others.delete(pm);
  // Both may install in one run: the project's own mark explains the packages only when no other manager left a trace.
  const unexplained = packagesChanged && (others.size > 0 || (!installers.includes(pm) && ownInstallShows(pm, before)));
  if (!unexplained && installers.every((name) => name === pm)) return [];
  return others.size ? [...others] : ["another package manager"];
}

function violationMessage(pm, others, agentError) {
  const failed = agentError ? ` The agent also failed: ${agentError}` : "";
  return `node_modules was changed by ${others.join(" and ")}, but this project uses ${pm}. Restore the dependencies with: ${restoreCommand(pm)}.${failed}`;
}

/**
 * Take it BEFORE the agent runs: the agent can add the lockfile that would change the answer.
 * `watch(run)` returns `{ result }`, or `{ violation }` when the dependencies were changed, also
 * when `run` threw. With no declared package manager there is no section and nothing to check.
 */
export function packageManagerGuard(projectDir) {
  const pm = declaredPackageManager(projectDir);
  if (!pm) return { section: null, watch: async (run) => ({ result: await run() }) };
  const before = snapshot(projectDir);
  const watch = async (run) => {
    let result;
    let failure = null;
    try { result = await run(); } catch (err) { failure = err; }
    const others = foreignChanges(pm, before, snapshot(projectDir));
    if (others.length) return { violation: violationMessage(pm, others, failure?.message ?? (result.ok ? null : result.error)) };
    if (failure) throw failure;
    return { result };
  };
  return { section: promptSection(projectDir, pm), watch };
}
