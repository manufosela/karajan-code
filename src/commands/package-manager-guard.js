// HU-5983: kj test and kj code name the project's package manager to the agent, and fail when
// another one changed the installed dependencies.
import { readFileSync, statSync } from "node:fs";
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

// bun is not in PM_COMMANDS: adding it there would change the CI workflows kj harden writes.
const restoreCommand = (pm) => PM_COMMANDS[pm]?.install ?? "bun install --frozen-lockfile";

const stamp = (file) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : null;
};

const readMarks = (projectDir) =>
  Object.entries(MARKS).flatMap(([pm, names]) =>
    names.map((name) => ({ pm, name, stamp: stamp(join(projectDir, "node_modules", name)) })));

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

/** The managers other than the project's whose mark appeared or changed since `before`. */
function foreignChanges(projectDir, pm, before) {
  const changed = readMarks(projectDir).filter((mark, i) => mark.pm !== pm && mark.stamp && mark.stamp !== before[i].stamp);
  return [...new Set(changed.map((mark) => mark.pm))];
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
  const before = readMarks(projectDir);
  const watch = async (run) => {
    let result;
    let failure = null;
    try { result = await run(); } catch (err) { failure = err; }
    const others = foreignChanges(projectDir, pm, before);
    if (others.length) return { violation: violationMessage(pm, others, failure?.message ?? (result.ok ? null : result.error)) };
    if (failure) throw failure;
    return { result };
  };
  return { section: promptSection(projectDir, pm), watch };
}
