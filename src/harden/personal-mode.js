// HU-5001 (maxwell#282): personal mode, kj in a repo shared with a team that does not use it; kj harden versions nothing.
import { execFileSync } from "node:child_process";
import { getConfigPath, getProjectConfigPath, loadConfig } from "../config.js";

export const PERSONAL_REASON = "personal mode: the supervisor lives only in this clone, nothing to commit";
export const PERSONAL_NOTICE = "kj harden: personal mode, the supervisor lives only in this clone: skipped the CI workflows, the agent guidelines (AGENTS.md, CLAUDE.md, GEMINI.md, .gemini/settings.json, the agent skill), the lint/format configs and .gitignore; .karajan/ goes to .git/info/exclude";
export const PERSONAL_ENV_NOTICE = "kj env: personal mode, no team file is written: no playbook in AGENTS.md, no CLAUDE.md or GEMINI.md migration, no contract commit";
export const PERSONAL_NO_INTERACTIVE = "personal mode writes no team-versioned file and --interactive only adopts those (lint/format configs, method pieces): run kj harden without --interactive";
// HU-5124: the team contract (CI workflows, guidelines, configs, the .gitignore block) is not kj's here.
export const PERSONAL_UNCHECKED = "personal mode: the team contract is not checked";

/**
 * Throws when the team versions what kj would write here: anything under .karajan/ or .claude/settings.local.json.
 * HU-5124: a tracked .claude/settings.json is the team's; personal mode wires only the local settings and leaves it as it is.
 */
export function assertNothingTracked(projectDir) {
  const tracked = execFileSync("git", ["ls-files", "--", ".karajan", ".claude/settings.local.json", ":(top).karajan", ":(top).claude/settings.local.json"], { cwd: projectDir, encoding: "utf8" }).split("\n").filter(Boolean);
  if (tracked.length > 0) throw new Error(`personal mode is for a repo whose team does not version kj: ${tracked.slice(0, 5).join(", ")} are tracked here; use the normal mode, or untrack them first`);
}

/**
 * Whether the kj config turns personal mode on (opt-in; no config, off). A config that does not load
 * throws naming the files: guessing "off" would write the team-versioned changes personal mode prevents.
 * @param {string} projectDir
 * @param {(dir: string) => Promise<{config?: object}>} [load]
 * @returns {Promise<boolean>}
 */
export async function isPersonalMode(projectDir, load = loadConfig) {
  let config;
  try {
    config = (await load(projectDir))?.config;
  } catch (err) {
    const files = `${getProjectConfigPath(projectDir)} over ${getConfigPath()}`;
    throw new Error(`cannot tell whether personal mode is on, the kj config (${files}) did not load: ${err?.message ?? err}`, { cause: err });
  }
  return config?.harden?.personal === true;
}
