// Claude Code settings patcher (KJC-TSK-0390 commit 3). Idempotently
// adds a PreToolUse hook entry that pipes Bash commands through
// `kj-trash hook`. Preserves any unrelated keys and existing hooks so
// the user's other settings are untouched.

import { spawnSync } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readIfPresent, writeFileAtomic } from "./atomic-write.js";

const LOCAL_SETTINGS = ".claude/settings.local.json";
export const userSettingsPath = () => join(homedir(), ".claude", "settings.json");

// KJC-BUG-0095: the bare command fails SILENTLY when the bin drops off PATH
// (nvm switch, global reinstall), so the installed line says the net is down.
// HU-5206: it blocks (exit 2) only in the project that asked for it; in the
// user settings it would block every project, so there it only warns, with a
// systemMessage (on exit 0 nobody sees stderr).
export const LEGACY_HOOK_COMMAND = "kj-trash hook";
const GUARD = "if command -v kj-trash >/dev/null 2>&1; then exec kj-trash hook; fi; ";
function hookLine({ settings, blocking }) {
  const warning = `kj-trash: bin not on PATH, the anti-delete net is DOWN. Fix: npm i -g @karajan-family/code (or remove this hook from ${settings}).`;
  return GUARD + (blocking ? `echo '${warning}' >&2; exit 2` : `echo '{"systemMessage":"${warning}"}'; exit 0`);
}
export const PROJECT_HOOK_COMMAND = hookLine({ settings: LOCAL_SETTINGS, blocking: true });
export const USER_HOOK_COMMAND = hookLine({ settings: "~/.claude/settings.json", blocking: false });
const MATCHER = "Bash";

/** A line kj-trash installed, in any of the versions it has had. */
export const isOwn = (h) => h?.type === "command" && (h.command === LEGACY_HOOK_COMMAND || String(h.command).startsWith(GUARD));

/** The entry with its kj-trash lines turned into a single `command`, in place. */
function upgradeEntry(entry, command) {
  if (!Array.isArray(entry?.hooks)) return entry;
  const first = entry.hooks.findIndex(isOwn);
  const hooks = entry.hooks.filter((h, i) => !isOwn(h) || i === first);
  return { ...entry, hooks: hooks.map((h) => (isOwn(h) ? { ...h, command } : h)) };
}

/** Upgrades the lines already there; with `add`, also puts one when there is none. */
export function patchSettings(settings, command = PROJECT_HOOK_COMMAND, { add = true } = {}) {
  const before = Array.isArray(settings.hooks?.PreToolUse) ? settings.hooks.PreToolUse : [];
  let after = before.map((entry) => upgradeEntry(entry, command));
  if (add && !after.some((e) => e?.matcher === MATCHER && e.hooks?.some(isOwn))) {
    const line = { type: "command", command };
    const target = after.find((e) => e?.matcher === MATCHER);
    after = target
      ? after.map((e) => (e === target ? { ...e, hooks: [...(e.hooks ?? []), line] } : e))
      : [...after, { matcher: MATCHER, hooks: [line] }];
  }
  if (JSON.stringify(after) === JSON.stringify(before)) return { settings, mutated: false };
  return { settings: { ...settings, hooks: { ...settings.hooks, PreToolUse: after } }, mutated: true };
}

export async function installClaudeCodeHook({ path, command = PROJECT_HOOK_COMMAND, add = true }) {
  const text = await readIfPresent(path);
  const { settings: next, mutated } = patchSettings(text === null ? {} : JSON.parse(text), command, { add });
  if (!mutated) return { path, mutated: false };
  await writeFileAtomic(path, JSON.stringify(next, null, 2) + "\n", text);
  return { path, mutated: true };
}

/** An existing global hook stops blocking, in place; with none there, nothing is written. */
export const migrateGlobalHook = () => installClaudeCodeHook({ path: userSettingsPath(), command: USER_HOOK_COMMAND, add: false });

function git(cwd, ...args) {
  const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** The hook is this developer's: the clone's own exclude file keeps it out of a commit. */
async function keepOutOfGit(top) {
  if (git(top, "ls-files", "--", LOCAL_SETTINGS) !== "") throw new Error(`${LOCAL_SETTINGS} is tracked by git, the hook would reach your team's commits: untrack it (git rm --cached ${LOCAL_SETTINGS}) or use --global`);
  if (git(top, "check-ignore", "--no-index", LOCAL_SETTINGS) !== null) return;
  const exclude = git(top, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude");
  if (exclude === null) throw new Error(`git does not say where its exclude file is: ignore ${LOCAL_SETTINGS} by hand`);
  await mkdir(dirname(exclude), { recursive: true });
  await appendFile(exclude, `\n/${LOCAL_SETTINGS}\n`);
}

/** Installs in the local settings of the project `cwd` is in; null outside a repository. */
export async function installInProject(cwd) {
  const top = git(cwd, "rev-parse", "--show-toplevel");
  if (top === null) return null;
  await keepOutOfGit(top);
  return installClaudeCodeHook({ path: join(top, LOCAL_SETTINGS) });
}
