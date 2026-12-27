/**
 * sentinel-hooks — SEN-A (KJC-TSK-0713, epic KJC-PCS-0071 Karajan Sentinel).
 * v3 had authority without intelligence; v4 intelligence without authority.
 * The Sentinel separates them: a deterministic PROGRAM (zero LLM) supervises
 * the agent through the harness's synchronous hooks — PostToolUse records
 * method facts per session, Stop BLOCKS ending the turn while violations are
 * open. Claude Code only: it is the one harness with synchronous blocking
 * hooks, which is why the guaranteed level requires Claude as host (ADR).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { HARNESS_BODIES, HARNESS_WIRING, LOCAL_SETTINGS, SENTINEL_WIRED_RECORD, harnessCalls, ignoreInClone, ignoreLocalSettings, installHarnessHooks, isIgnored, isTracked, mergeClaudeHooks, sentinelNeverInstalled, wiringState, writeHarnessScript } from "./harness-hooks.js";

/** The harness lives at the PROJECT root — resolve it even from a subdir. */
export function resolveSentinelRoot(dir = process.cwd()) {
  try {
    return (
      execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || dir
    );
  } catch {
    return dir;
  }
}

// KJC-TSK-0915 (ADR 0014), KJC-BUG-0402 (ADR 0030): every guard is a real module,
// copied byte for byte under the SAME name (so they can import each other in both
// places). Being here, the installed record, the tamper check and the human seal
// cover them; being files, they can also run from the installed package.
// Each read stays a literal: the single-file build inlines exactly that form.
const SCRIPT_BODIES = {
  "sentinel-lib.mjs": readFileSync(new URL("./sentinel/sentinel-lib.mjs", import.meta.url), "utf8"),
  "posttooluse.mjs": readFileSync(new URL("./sentinel/posttooluse.mjs", import.meta.url), "utf8"),
  "stop.mjs": readFileSync(new URL("./sentinel/stop.mjs", import.meta.url), "utf8"),
  "pretooluse-sentinel.mjs": readFileSync(new URL("./sentinel/pretooluse-sentinel.mjs", import.meta.url), "utf8"),
  "sentinel-shell.mjs": readFileSync(new URL("./sentinel/sentinel-shell.mjs", import.meta.url), "utf8"),
  "sentinel-discard.mjs": readFileSync(new URL("./sentinel/sentinel-discard.mjs", import.meta.url), "utf8"),
  // HU-5055: the Sentinel's messages in the configured language (the pretooluse guard imports it).
  "sentinel-i18n.mjs": readFileSync(new URL("./sentinel/sentinel-i18n.mjs", import.meta.url), "utf8"),
  "sentinel-bash-write.mjs": readFileSync(new URL("./sentinel/sentinel-bash-write.mjs", import.meta.url), "utf8"),
  "sentinel-reminders.mjs": readFileSync(new URL("./sentinel/sentinel-reminders.mjs", import.meta.url), "utf8"),
  "sessionstart.mjs": readFileSync(new URL("./sentinel/sessionstart.mjs", import.meta.url), "utf8"),
  // KJC-TSK-0946 (ADR 0016): the rules gate and its hook, for every tool call.
  "sentinel-rules.mjs": readFileSync(new URL("./sentinel/sentinel-rules.mjs", import.meta.url), "utf8"),
  "pretooluse-rules.mjs": readFileSync(new URL("./sentinel/pretooluse-rules.mjs", import.meta.url), "utf8"),
  // KJC-TSK-1434 (ADR 0048): the host's trace for kj stage, noted by the guards above.
  "sentinel-activity.mjs": readFileSync(new URL("./sentinel/sentinel-activity.mjs", import.meta.url), "utf8"),
  // KJC-TSK-1475: what waits for the user, read by the stop and tool guards.
  "sentinel-handoffs.mjs": readFileSync(new URL("./sentinel/sentinel-handoffs.mjs", import.meta.url), "utf8"),
  // HU-4210: the link mail that waits, read from a file by the stop guard.
  "sentinel-mail.mjs": readFileSync(new URL("./sentinel/sentinel-mail.mjs", import.meta.url), "utf8"),
  // HU-4745: the presence beat, the sessions open for kj stage.
  "presence.mjs": readFileSync(new URL("./sentinel/presence.mjs", import.meta.url), "utf8"),
  // KJC-TSK-1825: the test-run note, red or green, for kj stage.
  "testrun.mjs": readFileSync(new URL("./sentinel/testrun.mjs", import.meta.url), "utf8"),
};

/**
 * Tamper detection (KJC-TSK-0715): compare the on-disk harness scripts with
 * what THIS kj install would write. The root of trust is the installed kj
 * package — outside the project tree, beyond the session's tool reach —
 * because nothing under .karajan can vouch for itself.
 */
const PROVENANCE_PATH = ".karajan/supervisor-provenance.json";

/**
 * KJC-BUG-0211: el cuerpo que kj escribiria para ese guardia, venga de las
 * plantillas del Sentinel o de las del harness. Quien verifica un sello
 * recomputa con esto; sin el, un sello que cubre los guardias (KJC-BUG-0197)
 * no se puede ni commitear, porque nadie sabe comprobarlos.
 */
export const canonicalHarnessBody = (name) => SCRIPT_BODIES[name] ?? HARNESS_BODIES[name] ?? null;

/**
 * KJC-BUG-0197: what did a human actually seal, per guard?
 *
 * Read from **git**, never from the working tree. The provenance is tracked and
 * written only by `kj harden --commit` (a human act with four layers, ADR 0009),
 * so the committed copy is the external reference; the copy on disk is as
 * forgeable as the guard it would vouch for, and the review caught exactly that.
 * No git, no commit, no seal: then nothing is forgiven and the check fails
 * closed, which is the safe direction.
 *
 * The map is keyed BY PATH: a hash sealed for one file never vouches for
 * another (also the review's catch).
 *
 * @returns {Map<string, string>} relative path → sealed sha256
 */
function sealedByPath(projectDir, gitShowFn) {
  try {
    const raw = gitShowFn
      ? gitShowFn(projectDir, PROVENANCE_PATH)
      : execFileSync("git", ["-C", projectDir, "show", `HEAD:${PROVENANCE_PATH}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const files = JSON.parse(raw)?.files;
    const out = new Map();
    for (const entry of Array.isArray(files) ? files : []) {
      if (typeof entry?.file === "string" && typeof entry?.sha256 === "string") out.set(entry.file, entry.sha256);
    }
    return out;
  } catch {
    return new Map();
  }
}

/**
 * KJC-BUG-0224: la procedencia PROPIA del harness, lo que `kj harden` escribio
 * (sha256 por guardia). Distinto del sello humano: no concede nada, solo dice
 * "esto lo puso kj", y lo unico que habilita es regenerar desde el kj
 * instalado. Forjarlo, por tanto, solo consigue que el guardia se restaure.
 */
const INSTALLED_RECORD = "installed.json";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function readInstalledRecord(dir) {
  try {
    const files = JSON.parse(readFileSync(join(dir, INSTALLED_RECORD), "utf8"))?.files;
    return files && typeof files === "object" ? files : {};
  } catch {
    return {};
  }
}

function writeInstalledRecord(dir) {
  const files = {};
  for (const name of Object.keys(SCRIPT_BODIES)) {
    try { files[name] = sha256(readFileSync(join(dir, name), "utf8")); } catch { /* sin fichero no hay nada que registrar */ }
  }
  writeFileSync(join(dir, INSTALLED_RECORD), `${JSON.stringify({ files }, null, 2)}\n`);
}

/**
 * @returns {{ok: boolean, mismatched: string[], drift?: string[], regenerated?: string[], outdated?: string[], reason?: string}}
 *   `mismatched` is TAMPERING: a guard holds content nobody sealed, and that is
 *   what the hooks block on. `drift` is a sealed guard whose templates have
 *   moved on, which `kj harden` applies and which is not a defect.
 */
export function verifySentinelScripts({ projectDir, readFileFn = readFileSync, gitShowFn = null } = {}) {
  const root = projectDir || resolveSentinelRoot();
  // KJC-TSK-1206 (ADR 0030): wired to the package runner, the guard that runs is
  // the installed kj's, so the wiring is what can be tampered with and is checked.
  // The governing guards; the tool gate (Write over an existing file) is a convenience.
  const wiring = wiringState({ projectDir: root, entries: GOVERNING_WIRING });
  // HU-5540: a guard kj wired under a matcher its entry now replaces is outdated, never tampered.
  const withOutdated = (res) => (wiring.outdated?.length ? { ...res, outdated: wiring.outdated } : res);
  if (wiring.missing.length > 0) {
    // HU-5920: never installed is not tampered, and it still fails closed: `mismatched` keeps
    // what is missing, so the guards reading it (stop, sessionstart) lift no gate.
    if (sentinelNeverInstalled(root)) return { ok: false, mismatched: wiring.missing, wiring: true, notInstalled: true, reason: SENTINEL_NOT_INSTALLED };
    return withOutdated({ ok: false, mismatched: wiring.missing, wiring: true, reason: "hooks de .claude/settings.json que ya no llaman a su guardia — restaura con kj harden" });
  }
  if (wiring.mode === "wiring") return withOutdated({ ok: true, mismatched: [], wiring: true });
  return withOutdated(verifyHarnessFiles(root, readFileFn, gitShowFn));
}

/** The project's guard copies, live while some hook still runs them: tampered, drifted or regenerated. */
function verifyHarnessFiles(root, readFileFn, gitShowFn) {
  const dir = join(root, ".karajan", "harness");
  const installed = new Map();
  const mismatched = [];
  for (const [name, body] of Object.entries(SCRIPT_BODIES)) {
    try {
      const text = readFileFn(join(dir, name), "utf8");
      installed.set(name, text);
      if (text !== body) mismatched.push(name);
    } catch {
      mismatched.push(name); // missing: there is no content for a seal to cover
    }
  }
  if (mismatched.length === 0) return { ok: true, mismatched: [] };

  // A mismatch is only forgiven when what sits there is something a human
  // sealed. Editing a guard produces content no seal covers, so the forgiveness
  // cannot be borrowed by also editing a template: that was the hole in the
  // first attempt at this fix, and the review was right to reject it.
  const sealed = sealedByPath(root, gitShowFn);
  const ownRecord = readInstalledRecord(dir);
  const hasRecord = existsSync(join(dir, INSTALLED_RECORD));
  const drift = [];
  const tampered = [];
  const regenerated = [];
  for (const name of mismatched) {
    const text = installed.get(name);
    const hash = text === undefined ? null : sha256(text);
    if (hash && sealed.get(`.karajan/harness/${name}`) === hash) drift.push(name);
    else if (hash && ownRecord[name] === hash) regenerated.push(name);
    // KJC-TSK-0915: absent from an install kj RECORDED (installed.json exists), never
    // recorded and never sealed = a guard newer than this install, not a deleted
    // one. Writing it only adds. A dir with no record is not a kj install at all.
    else if (!hash && hasRecord && !Object.hasOwn(ownRecord, name) && !sealed.has(`.karajan/harness/${name}`)) regenerated.push(name);
    else tampered.push(name);
  }
  // KJC-BUG-0224 caso 1: lo que kj escribio y nadie sello ni toco se pone al
  // dia solo. Es lo que hacia el ritual de `kj harden`, hecho por la maquina.
  if (regenerated.length > 0) {
    for (const name of regenerated) writeHarnessScript(root, name, SCRIPT_BODIES[name]);
    writeInstalledRecord(dir);
  }
  const done = regenerated.length ? { regenerated } : {};
  if (tampered.length > 0) return { ok: false, mismatched: tampered, ...(drift.length ? { drift } : {}), ...done };
  if (drift.length === 0) {
    return { ok: true, mismatched: [], ...done, reason: `kj avanzó y estos guardias eran los que kj escribió: regenerados (${regenerated.join(", ")})` };
  }
  return {
    ...done,
    ok: true,
    mismatched: [],
    drift,
    // KJC-BUG-0222: `kj harden` NO pone al dia un guard sellado, lo deja en paz
    // a proposito (KJC-BUG-0193), asi que mandarlo era un bucle: ejecutas,
    // sale "unchanged" y el gate repite lo mismo. El que resuelve ESTE estado
    // es `kj harden --commit`, y es acto del humano.
    reason: "el harness instalado está sellado y las plantillas de este árbol van por delante — no es manipulación, y `kj harden` lo deja como está a propósito: quien lo avanza es el humano con `kj harden --commit`",
  };
}

/** What `kj sentinel verify` prints: tampering and drift read apart (KJC-BUG-0197), outdated wiring on its own line (HU-5540). */
export function verifyReportLines(res) {
  const lines = [];
  if (res.notInstalled) lines.push(`sentinel verify: ${res.reason}`);
  else if (!res.ok) lines.push(`sentinel verify: modificados fuera de kj harden: ${res.mismatched.join(", ")} — restaura con kj harden`);
  else if (res.drift?.length) lines.push(`sentinel verify: scripts sellados, con desfase (${res.drift.join(", ")}) — ${res.reason}`);
  else if (res.regenerated?.length) lines.push(`sentinel verify: ${res.reason}`);
  else if (!res.outdated?.length) lines.push("sentinel verify: scripts intactos");
  if (res.outdated?.length) lines.push(`sentinel verify: cableado desfasado (${res.outdated.join(", ")}): lo dejó un kj anterior bajo un matcher ya sustituido; ejecuta kj harden para ponerlo al día`);
  return lines;
}

/**
 * What `kj sentinel verify` exits with: 0 intact, 1 tampered. HU-6168: never installed still
 * fails, with a code of its own (3) that a script can tell from tampering.
 */
export function verifyExitCode(res) {
  if (res.notInstalled) return 3;
  return res.ok ? 0 : 1;
}

/**
 * Wire the Sentinel's hooks to the guards of the installed kj (ADR 0030).
 *
 * KJC-TSK-1208: no guard is copied into the project any more; what runs is the
 * package's. Once the hooks call it, the copies an older kj wrote are dead code
 * and are retired; the session state and the denial log stay. The next seal
 * records them as deleted. Not wired (unreadable settings), nothing is removed.
 * HU-6168: wired, it writes its record (WIRED_RECORD) before retiring them, and a failure to write
 * it is thrown. Where git would not ignore that record, it wires nothing and says why.
 * @returns {{wired: boolean, retired: string[], reason?: string}}
 */
export function installSentinelHooks({ projectDir = process.cwd(), logger = console, moveShared = true, keepTracked = false } = {}) {
  // KJC-BUG-0223: instalado desde un subdirectorio, esto sembraba un segundo
  // `.karajan/harness` ahi, y el gate (que mira otro sitio) pasaba a verlo. El
  // ritual quedaba "arreglado" y el arbol se llenaba de arneses huerfanos que
  // no gobiernan nada. El harness es del proyecto: va a su raiz.
  const root = resolveSentinelRoot(projectDir);
  if (root !== projectDir) logger?.info?.(`kj harden: el harness es del proyecto, se instala en su raíz (${root})`);
  projectDir = root;
  const refused = wiredRecordRefusal(projectDir);
  if (refused) return { wired: false, retired: [], reason: refused };
  mkdirSync(join(projectDir, ".karajan", "harness"), { recursive: true });
  const { wired } = mergeClaudeHooks({ projectDir, logger, entries: SENTINEL_WIRING, moveShared });
  if (wired) writeFileSync(join(projectDir, WIRED_RECORD), `${JSON.stringify({ wiredAt: new Date().toISOString() }, null, 2)}\n`);
  const retired = wired ? retireGuardCopies(projectDir, [...Object.keys(SCRIPT_BODIES), INSTALLED_RECORD], logger, { keepTracked }) : [];
  if (retired.length > 0) logger?.info?.(`kj harden: los guardias corren desde el kj instalado; retiradas las copias del proyecto (${retired.join(", ")})`);
  return { wired, retired };
}

/**
 * HU-6168: the record of the wiring, the proof that the Sentinel was installed here which no guard has
 * to run to leave: with the settings file deleted afterwards, verify reads tampering, never "never installed".
 */
const WIRED_RECORD = `.karajan/harness/${SENTINEL_WIRED_RECORD}`;

const RECORD_NOT_IGNORED = `git does not ignore ${WIRED_RECORD} here, so kj wires no Sentinel, as that record must never reach a commit: drop the .gitignore line that re-includes it (!), then install again`;

/** HU-6168: git answers in dir. Outside a repository, or with no git, there is no commit to stop. */
function inGitRepo(dir) {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: dir, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * HU-6168: git is asked before anything is wired, so the record never reaches a commit, also in a
 * repository that versions the harness. The clone's exclude file gets it first; a .gitignore line that
 * re-includes it (it outranks that file) refuses the install. @returns {string|null} why it is refused
 */
function wiredRecordRefusal(projectDir) {
  if (!inGitRepo(projectDir)) return null;
  ignoreInClone(projectDir, WIRED_RECORD);
  return isIgnored(projectDir, WIRED_RECORD) ? null : RECORD_NOT_IGNORED;
}

/** HU-5920: what verify says of a checkout where the Sentinel was never wired. */
export const SENTINEL_NOT_INSTALLED = "el Sentinel no está instalado en este checkout (ningún fichero de ajustes lo cablea); instálalo con kj sentinel install";

const NOT_IGNORED = `git does not ignore ${LOCAL_SETTINGS} here, so kj does not write it: put /.claude/settings.local.json in .git/info/exclude, drop any .gitignore line that re-includes it (!), and run kj sentinel install again`;

/**
 * HU-5920: `kj sentinel install` wires this checkout as a new lane is wired (lane-setup): only the
 * git-ignored settings.local.json, never the shared settings, and a tracked guard copy stays.
 * Nothing is written before git ignores that file (codex on the review): the clone's exclude file
 * gets it first, and a .gitignore line re-including it (it outranks that file) refuses the install.
 * @returns {{wired: boolean, guards?: string[], reason?: string}}
 */
export function installSentinelLocally({ projectDir = process.cwd(), logger = console } = {}) {
  // The installers write the root's settings, so the tracked check reads that same file.
  const root = resolveSentinelRoot(projectDir);
  if (isTracked(root, LOCAL_SETTINGS)) return { wired: false, reason: `git tracks ${LOCAL_SETTINGS}: kj only writes it when git ignores it` };
  ignoreLocalSettings(root);
  if (!isIgnored(root, LOCAL_SETTINGS)) return { wired: false, reason: NOT_IGNORED };
  const opts = { projectDir: root, logger: { info: () => {}, warn: (m) => logger.warn?.(m) }, moveShared: false, keepTracked: true };
  const unwired = `the hooks were not wired (unreadable ${LOCAL_SETTINGS}?)`;
  // HU-6168: in turn, so a Sentinel refused (its record not git-ignored) leaves the tool gate unwired too.
  const sentinel = installSentinelHooks(opts);
  if (!sentinel.wired) return { wired: false, reason: sentinel.reason ?? unwired };
  if (!installHarnessHooks(opts).wired) return { wired: false, reason: unwired };
  return { wired: true, guards: [...new Set([...SENTINEL_WIRING, ...HARNESS_WIRING].map((e) => e.script.replace(/\.mjs$/, "")))] };
}

/** KJC-TSK-1208: remove the named files from .karajan/harness, returning those that were there. */
export function retireGuardCopies(projectDir, names, logger = null, { keepTracked = false } = {}) {
  const dir = join(projectDir, ".karajan", "harness");
  const calls = harnessCalls(projectDir);
  return names.filter((name) => {
    if (!existsSync(join(dir, name))) return false;
    if (keepTracked && isTracked(projectDir, `.karajan/harness/${name}`)) return false;
    // HU-4768: a settings file that still runs the copy would crash node on every tool call.
    const caller = calls.find(({ script }) => script === name);
    if (caller) {
      logger?.info?.(`kj harden: ${caller.file} still runs ${name}, so the copy stays; run kj harden from the main checkout (moveShared) to move that wiring out`);
      return false;
    }
    rmSync(join(dir, name));
    return true;
  });
}

/** The Sentinel's place in the host settings: which guard each event runs. */
export const SENTINEL_WIRING = [
  { event: "PreToolUse", matcher: "Write|Edit|MultiEdit|NotebookEdit", script: "pretooluse-sentinel.mjs" },
  { event: "PreToolUse", matcher: "Bash", script: "pretooluse-sentinel.mjs" },
  // KJC-TSK-0946 (ADR 0016): no matcher. The rules of the MD files are checked
  // before EVERY tool call, MCP ones included.
  { event: "PreToolUse", script: "pretooluse-rules.mjs" },
  { event: "PostToolUse", matcher: "Write|Edit|MultiEdit|NotebookEdit", script: "posttooluse.mjs" },
  // KJC-TSK-0765 board-sync: the merge (Bash) and the tracker move (MCP
  // update_card) are observed AFTER the fact — found live: with only the
  // edit matchers wired, the board-sync recorder never ran in production.
  // KJC-TSK-1888: and every board tool that confirms a replica moved (Planning Game
  // update/get_card, Linear save/update/get_issue). It replaces the old
  // update_card-only matcher, so a reinstall leaves one entry, not two.
  { event: "PostToolUse", matcher: "Bash", script: "posttooluse.mjs" },
  { event: "PostToolUse", matcher: "mcp__.*__(update_card|get_card|save_issue|update_issue|get_issue)", script: "posttooluse.mjs", replaces: ["mcp__.*__update_card"] },
  // KJC-BUG-0236 (#1886): the rag-first ledger records MCP answers here;
  // unwired, the official tool never satisfied the gate.
  { event: "PostToolUse", matcher: "mcp__.*__kj_rag_query", script: "posttooluse.mjs" },
  // KJC-TSK-1434 (ADR 0048): a subagent coming back, for kj stage. It governs
  // nothing, so a project wired before it is not tampered with (stage: true).
  { event: "PostToolUse", matcher: "Agent|Task", script: "posttooluse.mjs", stage: true },
  { event: "Stop", script: "stop.mjs" },
  // KJC-TSK-0918 (ADR 0014): the critical rules back after a compaction or a resume.
  { event: "SessionStart", matcher: "compact", script: "sessionstart.mjs" },
  { event: "SessionStart", matcher: "resume", script: "sessionstart.mjs" },
  // KJC-TSK-0949: a new session hears of MD rules with no gate, and nothing else.
  { event: "SessionStart", matcher: "startup", script: "sessionstart.mjs" },
  // HU-4745: presence for kj stage, the sessions open and waiting for the user. Governs nothing.
  { event: "SessionStart", script: "presence.mjs", stage: true },
  { event: "UserPromptSubmit", script: "presence.mjs", stage: true },
  { event: "SessionEnd", script: "presence.mjs", stage: true },
  // KJC-TSK-1825: each test run, red or green, for kj stage. A Bash call that exits 0 fires
  // PostToolUse; one that exits non-zero fires PostToolUseFailure. Governs nothing.
  { event: "PostToolUse", matcher: "Bash", script: "testrun.mjs", stage: true },
  { event: "PostToolUseFailure", matcher: "Bash", script: "testrun.mjs", stage: true },
  // KJC-TSK-1853: the start of a test run ("running"), so the stage lights TDD amber. testrun.mjs
  // prints nothing, so it never answers the PreToolUse decision. Governs nothing.
  { event: "PreToolUse", matcher: "Bash", script: "testrun.mjs", stage: true },
];

/** The wiring that governs: what the checks demand. kj harden installs SENTINEL_WIRING whole. */
export const GOVERNING_WIRING = SENTINEL_WIRING.filter((e) => !e.stage);
