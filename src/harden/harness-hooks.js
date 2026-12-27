/**
 * harness-hooks — the TOOL gate (KJC-TSK-0710, from proposal KJC-PRP-0013).
 * Field case 2026-08-02: text rules were not enough — the environment must
 * impose them AT TOOL TIME. `kj harden` writes a PreToolUse script and wires
 * it into the project's `.claude/settings.json` (merged, never clobbered):
 * Write over an existing file blocks ("use Edit"), with no escape (ADR 0015).
 * Writes through Bash are the Sentinel's bash-write guard (KJC-BUG-0237), which
 * replaced the JSON-reserialization guard that lived here.
 * Claude-only v1 — the abstraction arrives with the second host that
 * supports tool hooks.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isSea } from "node:sea";

import { mainCheckout } from "../utils/main-checkout.js";
import { isExecutableFile, shellPathDirs } from "../utils/provisioned-wrappers.js";

// KJC-TSK-1204 (ADR 0030): the tool gate is a module of the package, like the
// Sentinel's guards, so kj-hook can run it from there.
const SCRIPT_BODY = readFileSync(new URL("./sentinel/pretooluse.mjs", import.meta.url), "utf8");

/** Write a managed hook script under .karajan/harness/ and return its path. */
/**
 * KJC-BUG-0211: el cuerpo canonico de los guardias que instala ESTE modulo,
 * para que quien verifica un sello pueda RECOMPUTAR en vez de fiarse del hash.
 */
export const HARNESS_BODIES = { "pretooluse.mjs": SCRIPT_BODY };

export function writeHarnessScript(projectDir, name, body) {
  const dir = join(projectDir, ".karajan", "harness");
  mkdirSync(dir, { recursive: true });
  const abs = join(dir, name);
  writeFileSync(abs, body, { mode: 0o755 });
  return abs;
}

/**
 * KJC-TSK-1204 (ADR 0030): the hook runs the guard from the installed kj, never
 * a copy in the project. npm installs have kj-hook; the single-file kj, or an
 * install whose kj-hook is not on the PATH yet (a linked kj predating it), runs
 * it through `kj sentinel hook`, which exists wherever kj harden ran. Without
 * the runner, a hook before a tool blocks (no kj, no governance: the
 * maintainer's decision) and any other one warns.
 * HU-4781: failOpen (a stage entry, it governs nothing) never exits 2: an installed kj-hook
 * older than the wiring answers an unknown guard with exit 2, and that blocked every prompt.
 */
// HU-6167: ~/.karajan/node/bin is on kj's PATH only because the wrapper kj runs from puts it
// there; the shell that starts the agent does not have it, so a kj-hook found only there is not
// reachable from the hook and wiring a bare kj-hook would block every tool call.
export const kjHookOnPath = () => shellPathDirs().some((dir) => isExecutableFile(join(dir, "kj-hook")));

export function guardCommand(guard, { blocking = false, viaKj = isSea() || !kjHookOnPath(), failOpen = false } = {}) {
  const [bin, run] = viaKj ? ["kj", `kj sentinel hook ${guard}`] : ["kj-hook", `kj-hook ${guard}`];
  const missing = `echo "karajan: ${bin} no está en el PATH — instala kj (npm i -g @karajan-family/code); sin él el Sentinel no gobierna esta sesión" >&2`;
  if (failOpen) return `if command -v ${bin} >/dev/null 2>&1; then ${run} || true; else ${missing}; fi`;
  return `if command -v ${bin} >/dev/null 2>&1; then ${run}; else ${missing}${blocking ? "; exit 2" : ""}; fi`;
}

/** HU-4781: every command kj writes or wrote for an entry, both runners; a stage entry adds its fail-open form. */
const kjCommandsOf = ({ event, script, stage }) => {
  const guard = script.replace(/\.mjs$/, "");
  const blocking = event === "PreToolUse";
  const forms = [true, false].flatMap((viaKj) => [guardCommand(guard, { blocking, viaKj }), ...(stage ? [guardCommand(guard, { viaKj, failOpen: true })] : [])]);
  return [`node ${join(".karajan", "harness", script)}`, ...forms];
};

/**
 * Drop the commands that ran this guard some other way: node on the project's copy
 * (before ADR 0030) or the other runner (KJC-BUG-0403: switching runner must not
 * leave the guard wired twice).
 */
const withoutStale = (list, stale, scope = () => true) => list.flatMap((e) => {
  if (!scope(e) || !Array.isArray(e?.hooks) || !e.hooks.some((h) => stale.includes(h?.command))) return [e];
  const hooks = e.hooks.filter((h) => !stale.includes(h?.command));
  return hooks.length ? [{ ...e, hooks }] : [];
});

/**
 * KJC-TSK-1206 (ADR 0030): the wiring is what decides which guard runs, so it is
 * what gets verified. Every expected entry must call its guard, by the package
 * runner or by the old `node .karajan/harness/<script>`; `missing` names each
 * one that does not, and an unreadable settings file is missing everything.
 * "files" = some entry still runs the project's copies, so those copies are live
 * and verified as before; "wiring" = every entry runs the installed kj.
 */
// KJC-TSK-1444 (ADR, 6-nov): the wiring is personal. It lives in settings.local.json, which git
// ignores, so a teammate who uses Claude Code without kj is not blocked by a versioned file.
export const LOCAL_SETTINGS = join(".claude", "settings.local.json");
export const SHARED_SETTINGS = join(".claude", "settings.json");

/** The hooks of both settings files, merged per event; null when neither has readable hooks. */
function hooksOf(projectDir) {
  const merged = {};
  let found = false;
  for (const file of [LOCAL_SETTINGS, SHARED_SETTINGS]) {
    let hooks;
    try { hooks = JSON.parse(readFileSync(join(projectDir, file), "utf8"))?.hooks; } catch { continue; }
    if (!hooks || typeof hooks !== "object") continue;
    found = true;
    for (const [event, list] of Object.entries(hooks)) if (Array.isArray(list)) merged[event] = [...(merged[event] ?? []), ...list];
  }
  return found ? merged : null;
}

/**
 * KJC-BUG-0528: a running Sentinel hook proves its wiring sits in a settings file Claude Code
 * loaded. A lane with no readable hooks at all (created before KJC-TSK-1444) was opened from the
 * main checkout, so that is the wiring in effect. Narrow on purpose: a lane with hooks of its own
 * is judged on them alone, and the main checkout itself has nothing to fall back to.
 */
function effectiveHooks(projectDir, mainOf) {
  const own = hooksOf(projectDir);
  if (own) return own;
  const main = mainOf(projectDir);
  return main && resolve(main) !== resolve(projectDir) ? hooksOf(main) : null;
}

const HARNESS_CALL = /^node\s+(?:"?\$CLAUDE_PROJECT_DIR"?\/)?\.karajan\/harness\/([\w.-]+)$/;

/**
 * HU-4768: every hook command, in either settings file of the project, that runs a
 * `.karajan/harness/<file>` copy: `{ file, event, command, script }`.
 */
export function harnessCalls(projectDir) {
  const calls = [];
  for (const file of [LOCAL_SETTINGS, SHARED_SETTINGS]) {
    let hooks;
    try { hooks = JSON.parse(readFileSync(join(projectDir, file), "utf8"))?.hooks; } catch { continue; }
    for (const [event, list] of Object.entries(hooks && typeof hooks === "object" ? hooks : {})) {
      for (const entry of Array.isArray(list) ? list : []) {
        for (const { command } of Array.isArray(entry?.hooks) ? entry.hooks : []) {
          const script = HARNESS_CALL.exec(typeof command === "string" ? command.trim() : "")?.[1];
          if (script) calls.push({ file: file.split(sep).join("/"), event, command, script });
        }
      }
    }
  }
  return calls;
}

/** HU-4768: the calls whose harness file is gone, as `<settings file> <event> → <command>`. */
const danglingCalls = (projectDir) => harnessCalls(projectDir)
  .filter(({ script }) => !existsSync(join(projectDir, ".karajan", "harness", script)))
  .map(({ file, event, command }) => `${file} ${event} → ${command}`);

/** A lane's `.git` is a file pointing at the common dir; any other dir has no main checkout to ask. */
const laneMainCheckout = (dir) => (statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isFile() ? mainCheckout(dir) : null);

/** HU-5920: git tracks this path of the checkout. */
export const isTracked = (projectDir, rel) => spawnSync("git", ["-C", projectDir, "ls-files", "--error-unmatch", "--", rel], { stdio: "ignore" }).status === 0;

/** HU-5920: git ignores this path of the checkout (a tracked one never is). */
export const isIgnored = (projectDir, rel) => spawnSync("git", ["-C", projectDir, "check-ignore", "-q", "--", rel], { stdio: "ignore" }).status === 0;

const KJ_HOOK_COMMAND = /kj-hook|kj sentinel hook|\.karajan\/harness\//;

/** HU-5920: a shared settings file that says nothing of kj: absent, or readable with no kj command in its hooks. */
function sharedSilentOnKj(file) {
  if (!existsSync(file)) return true;
  try { return !KJ_HOOK_COMMAND.test(JSON.stringify(JSON.parse(readFileSync(file, "utf8"))?.hooks ?? null)); } catch { return false; }
}

/** HU-6168: the record the Sentinel's installer leaves in `.karajan/harness` once it wired the hooks, before any guard runs. */
export const SENTINEL_WIRED_RECORD = "sentinel-wired.json";

/**
 * HU-6168: what only the Sentinel or its installer writes in `.karajan/harness`, by who writes it. Any of
 * them there proves the Sentinel was installed in this checkout. What kj review, kj test or kj rag write
 * there proves nothing.
 */
export const SENTINEL_HARNESS_FILES = [
  "sentinel-state.json", // the guards' session state (sentinel/sentinel-lib.mjs STATE)
  "host-beats.json", // the host's beats (sentinel/sentinel-activity.mjs traceHost)
  "denials.jsonl", // the log of denials, where the PreToolUse guard of an older kj wrote it
  "installed.json", // the record of the guard copies kj wrote (sentinel-hooks.js INSTALLED_RECORD)
  SENTINEL_WIRED_RECORD, // the installer's record of the wiring (sentinel-hooks.js installSentinelHooks), git-ignored
];

/**
 * HU-6168: a guard's `.mjs` (writeHarnessScript) or a file of SENTINEL_HARNESS_FILES in the dir's harness,
 * or a harness with nothing in it, which is what an older kj's installer leaves. Only a missing harness
 * says the Sentinel was never installed there: one that cannot be read may hold its files, so it counts
 * as installed and the check fails closed.
 */
function sentinelInstalledIn(dir) {
  let names;
  try { names = readdirSync(join(dir, ".karajan", "harness")); } catch (err) { return err?.code !== "ENOENT"; }
  return names.length === 0 || names.some((name) => name.endsWith(".mjs") || SENTINEL_HARNESS_FILES.includes(name));
}

/**
 * HU-5920: the Sentinel was never installed here. Narrow on purpose: no local settings file in the
 * checkout nor in its main checkout, no kj hook in their shared one, and (HU-6168) no harness of theirs
 * that holds what only the Sentinel or its installer writes, or that is empty. A settings file still
 * there with the wiring gone, or a Sentinel installed that lost its wiring, is tampering, never this.
 */
export function sentinelNeverInstalled(projectDir, mainOf = laneMainCheckout) {
  const main = mainOf(projectDir);
  const dirs = main && resolve(main) !== resolve(projectDir) ? [projectDir, main] : [projectDir];
  return dirs.every((dir) => !existsSync(join(dir, LOCAL_SETTINGS)) && sharedSilentOnKj(join(dir, SHARED_SETTINGS)) && !sentinelInstalledIn(dir));
}

/** The hook commands of an event's entries whose matcher passes the test. */
const commandsUnder = (list, test) => (Array.isArray(list) ? list : [])
  .filter((e) => test(e?.matcher))
  .flatMap((e) => (Array.isArray(e?.hooks) ? e.hooks : []));

export function wiringState({ projectDir, entries, mainOf = laneMainCheckout }) {
  // A repo not migrated yet still has the wiring in settings.json: it counts until kj harden moves it.
  const hooks = effectiveHooks(projectDir, mainOf);
  const dangling = danglingCalls(projectDir);
  if (!hooks) return { mode: "wiring", missing: [`${LOCAL_SETTINGS} (sin hooks legibles)`], outdated: [], dangling };
  const missing = [];
  const outdated = [];
  let legacy = false;
  for (const { event, matcher, script, replaces } of entries) {
    const guard = script.replace(/\.mjs$/, "");
    const runner = [true, false].map((viaKj) => guardCommand(guard, { blocking: event === "PreToolUse", viaKj }));
    const old = `node ${join(".karajan", "harness", script)}`;
    const here = commandsUnder(hooks[event], (m) => m === matcher);
    if (here.some((h) => runner.includes(h?.command))) continue;
    if (here.some((h) => h?.command === old)) legacy = true;
    // HU-5540: kj's own guard under a matcher this entry replaces is an older kj's wiring, not tampering.
    else if (Array.isArray(replaces) && commandsUnder(hooks[event], (m) => replaces.includes(m)).some((h) => runner.includes(h?.command))) outdated.push(`${event} → ${guard}`);
    else missing.push(`${event} → ${guard}`);
  }
  return { mode: legacy ? "files" : "wiring", missing: [...new Set(missing)], outdated: [...new Set(outdated)], dangling };
}

/**
 * Merge hook entries into .claude/settings.json. Preserve, never clobber:
 * invalid JSON or a hook event with an unexpected (non-array) shape is the
 * user's business — the file is left alone and the caller wires manually.
 * entries: [{ event, matcher?, script, replaces? }] where script is a .karajan/harness
 * basename and replaces names older matchers whose wiring of it this one supersedes;
 * an entry is present when that script already appears under the same event (and matcher, when given).
 * moveShared: false leaves a versioned settings.json as it is (KJC-BUG-0537: a lane wires
 * itself without editing the branch's files; kj harden moves kj's hooks out and commits it).
 */
export function mergeClaudeHooks({ projectDir, logger = console, entries, viaKj = isSea() || !kjHookOnPath(), moveShared = true, gitIgnore = true }) {
  const settingsPath = join(projectDir, LOCAL_SETTINGS);
  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    } catch {
      logger.warn?.(`kj harden: ${settingsPath} is not valid JSON — leaving it untouched (hook scripts written, wire them manually)`);
      return { wired: false };
    }
  }
  settings.hooks = settings.hooks || {};
  for (const { event } of entries) {
    if (event in settings.hooks && !Array.isArray(settings.hooks[event])) {
      logger.warn?.(`kj harden: ${settingsPath} has a non-array hooks.${event} — leaving it untouched (hook scripts written, wire them manually)`);
      return { wired: false };
    }
  }
  for (const { event, matcher, script, stage, replaces } of entries) {
    const guard = script.replace(/\.mjs$/, "");
    const blocking = event === "PreToolUse";
    const failOpen = Boolean(stage);
    const command = guardCommand(guard, { blocking, viaKj, failOpen });
    const stale = [`node ${join(".karajan", "harness", script)}`, guardCommand(guard, { blocking, viaKj: !viaKj, failOpen })];
    let list = withoutStale(Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [], stale);
    // HU-4781: the old blocking form of a stage command goes, but only under its own matcher: a
    // governing entry of the same guard (posttooluse on Bash) runs that very command and keeps it.
    if (stage) list = withoutStale(list, kjCommandsOf({ event, script }), (e) => e?.matcher === matcher);
    // KJC-TSK-1888: a widened matcher takes over the guard wired under the matchers it replaces.
    if (replaces) list = withoutStale(list, kjCommandsOf({ event, script, stage }), (e) => replaces.includes(e?.matcher));
    const present = list.some(
      (e) => (e?.hooks || []).some((h) => h?.command === command) && (matcher === undefined || e?.matcher === matcher),
    );
    if (!present) {
      const cmd = { type: "command", command };
      list.push(matcher === undefined ? { hooks: [cmd] } : { matcher, hooks: [cmd] });
    }
    settings.hooks[event] = list;
  }
  mkdirSync(join(projectDir, ".claude"), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  if (gitIgnore) ignoreLocalSettings(projectDir);
  moveOutOfShared(projectDir, entries, moveShared);
  return { wired: true };
}

/**
 * settings.local.json is the developer's: git must ignore it. The clone's own exclude file, never
 * the versioned .gitignore, so wiring a clone leaves no change behind for anyone to commit.
 */
export const ignoreLocalSettings = (projectDir) => ignoreInClone(projectDir, ".claude/settings.local.json");

/** HU-6168: what git does not ignore yet at `rel` (from the root, with `/`) goes into the clone's exclude file. */
export function ignoreInClone(projectDir, rel) {
  if (isIgnored(projectDir, rel)) return;
  const common = spawnSync("git", ["-C", projectDir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  if (common.status !== 0) return;
  const file = join(common.stdout.trim(), "info", "exclude");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  mkdirSync(join(common.stdout.trim(), "info"), { recursive: true });
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}/${rel}\n`);
}

/** KJC-TSK-1444: a versioned settings.json loses kj's hook commands, and keeps everything else. */
function moveOutOfShared(projectDir, entries, enabled) {
  if (enabled) stripKjHooks(join(projectDir, SHARED_SETTINGS), entries);
}

/** Take kj's hook commands for entries out of a settings file, keeping everything else. @returns {boolean} changed */
export function stripKjHooks(file, entries) {
  let shared;
  try { shared = JSON.parse(readFileSync(file, "utf8")); } catch { return false; }
  const changed = withoutKjHooks(shared, entries);
  if (changed) writeFileSync(file, `${JSON.stringify(shared, null, 2)}\n`);
  return changed;
}

/**
 * HU-4654: the same, on parsed settings (changed in place), so the seal check can recompute what
 * kj harden leaves in a settings file. @returns {boolean} changed
 */
export function withoutKjHooks(shared, entries) {
  if (!shared?.hooks || typeof shared.hooks !== "object") return false;
  const kj = entries.flatMap(kjCommandsOf);
  let changed = false;
  for (const event of new Set(entries.map((e) => e.event))) {
    if (!Array.isArray(shared.hooks[event])) continue;
    const kept = withoutStale(shared.hooks[event], kj);
    if (kept.length === shared.hooks[event].length && JSON.stringify(kept) === JSON.stringify(shared.hooks[event])) continue;
    changed = true;
    if (kept.length) shared.hooks[event] = kept;
    else delete shared.hooks[event];
  }
  return changed;
}

/**
 * La raiz del proyecto: el toplevel de git, o el directorio dado si no hay git.
 * Vive aqui y no se importa de sentinel-hooks porque ese modulo importa de
 * este: el ciclo rompe la carga.
 */
function resolveProjectRoot(dir) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || dir;
  } catch {
    return dir;
  }
}

/** The tool gate's place in the host settings. */
export const HARNESS_WIRING = [
  { event: "PreToolUse", matcher: "Write", script: "pretooluse.mjs" },
  { event: "PreToolUse", matcher: "Bash", script: "pretooluse.mjs" },
];

/**
 * Merge the tool gate's PreToolUse entries into .claude/settings.json. KJC-TSK-1208
 * (ADR 0030): the gate runs from the installed kj, so the copy an older kj wrote
 * into the project is retired once the hooks call the package's.
 */
export function installHarnessHooks({ projectDir = process.cwd(), logger = console, moveShared = true, keepTracked = false } = {}) {
  // KJC-BUG-0223: el harness es del proyecto y vive en su raiz. Instalado desde
  // un subdirectorio sembraba ahi un segundo `.karajan/harness` que no gobierna
  // nada, y el gate seguia mirando otro sitio.
  const root = resolveProjectRoot(projectDir);
  if (root !== projectDir) logger?.info?.(`kj harden: el harness es del proyecto, se instala en su raíz (${root})`);
  projectDir = root;
  const { wired } = mergeClaudeHooks({ projectDir, logger, entries: HARNESS_WIRING, moveShared });
  const copy = join(projectDir, ".karajan", "harness", "pretooluse.mjs");
  const caller = harnessCalls(projectDir).find(({ script }) => script === "pretooluse.mjs");
  if (caller) logger?.info?.(`kj harden: ${caller.file} still runs pretooluse.mjs, so the copy stays; run kj harden from the main checkout to move that wiring out`);
  // HU-5920: `kj sentinel install` never deletes a tracked file.
  else if (wired && existsSync(copy) && !(keepTracked && isTracked(projectDir, ".karajan/harness/pretooluse.mjs"))) rmSync(copy);
  return { wired };
}
