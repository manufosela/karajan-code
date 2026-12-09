/**
 * HU-5580: git rerere, on for the repo. A conflict resolved in one lane is replayed in the
 * others because rr-cache lives in the repo's common dir. rerere.enabled is set in the repo
 * config only, and rerere.autoupdate is kept off (false in the repo config when another config
 * turns it on), so a replayed resolution is never staged on its own and still goes through
 * `kj review --staged`. Both are checked against the value git really uses: a setting that
 * outranks the repo config (worktree, command line) is reported, never claimed as done.
 */
import { execFileSync } from "node:child_process";

const ENABLED = "rerere.enabled";
const AUTOUPDATE = "rerere.autoupdate";
export const RERERE_COMMAND = `git config --local ${ENABLED} true`;
export const AUTOUPDATE_OFF_COMMAND = `git config --local ${AUTOUPDATE} false`;

const git = (projectDir, args) =>
  execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const insideRepo = (projectDir) => {
  try {
    git(projectDir, ["rev-parse", "--git-dir"]);
    return true;
  } catch {
    return false;
  }
};

/** `--bool --get` of a key in the given scope flags (none: the value git uses): true, or false when off or unset. */
function readBool(projectDir, key, ...scope) {
  try {
    return git(projectDir, ["config", ...scope, "--bool", "--get", key]) === "true";
  } catch {
    return false;
  }
}

/** Which config gives a key the value git uses, e.g. "the worktree config (file:…) sets rerere.enabled to false". */
function sourceOf(projectDir, key) {
  try {
    const [scope, origin, value] = git(projectDir, ["config", "--show-scope", "--show-origin", "--get", key]).split("\t");
    return `the ${scope} config (${origin}) sets ${key} to ${value}`;
  } catch {
    return `a config that outranks the repo one decides it (git config --show-origin --get ${key} says which)`;
  }
}

/** The rerere settings git uses for the repo, { enabled, autoupdate }; null outside a git repo. */
export const rerereState = (projectDir) =>
  insideRepo(projectDir) ? { enabled: readBool(projectDir, ENABLED), autoupdate: readBool(projectDir, AUTOUPDATE) } : null;

/** rerere.autoupdate on ⇒ false in the repo config (a dry run only reports it), then the value git uses is checked. */
function keepAutoupdateOff(projectDir, dryRun) {
  if (!readBool(projectDir, AUTOUPDATE)) return { action: "off" };
  if (dryRun) return { action: "would-turn-off" };
  git(projectDir, ["config", "--local", AUTOUPDATE, "false"]);
  if (readBool(projectDir, AUTOUPDATE)) return { action: "stays-on", reason: sourceOf(projectDir, AUTOUPDATE) };
  return { action: "turned-off" };
}

/** Turns rerere.enabled on in the repo config only, keeps rerere.autoupdate off, and says when git still disagrees. */
export function enableRerere({ projectDir, dryRun = false }) {
  if (!insideRepo(projectDir)) return { action: "skipped", reason: "not a git repository" };
  const autoupdate = keepAutoupdateOff(projectDir, dryRun);
  // A global "false" must be overridden, so the repo's own value decides whether to write.
  const localOn = readBool(projectDir, ENABLED, "--local");
  if (!localOn && dryRun) return { action: "would-enable", autoupdate };
  if (!localOn) git(projectDir, ["config", "--local", ENABLED, "true"]);
  // The repo value can still be outranked (worktree config, command line): the one git uses decides.
  if (!readBool(projectDir, ENABLED)) return { action: "stays-off", reason: sourceOf(projectDir, ENABLED), autoupdate };
  return { action: localOn ? "kept" : "enabled", autoupdate };
}

const NOTES = {
  enabled: () => ["info", "kj harden: git rerere enabled in the repo config"],
  "would-enable": () => ["info", "kj harden (dry-run): would enable git rerere in the repo config"],
  "stays-off": ({ reason }) => ["warn", `⚠ kj harden: git rerere stays OFF because ${reason}: a conflict resolved in one lane is not replayed in the others`],
  "turned-off": () => ["info", "kj harden: rerere.autoupdate was on, now false in the repo config, so a replayed resolution is never staged on its own"],
  "would-turn-off": () => ["info", "kj harden (dry-run): rerere.autoupdate is on, would set it to false in the repo config"],
  "stays-on": ({ reason }) => ["warn", `⚠ kj harden: rerere.autoupdate stays ON because ${reason}: a replayed resolution is staged on its own, without kj review --staged`],
};

/** Says what enableRerere did: a change as info, a setting git still overrides as a loud warning. */
export function logRerere(result, logger) {
  for (const part of [result, result.autoupdate]) {
    const [level, line] = (part && NOTES[part.action]?.(part)) ?? [];
    if (line) logger[level]?.(line);
  }
}
