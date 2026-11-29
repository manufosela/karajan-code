// HU-5055: the Sentinel's messages in the configured language, or the system's.
// It runs as a hook, so it uses only node built-ins.
import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const SUPPORTED = ["en", "es"];
const FALLBACK = "en";
const LOCALE_VARS = ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"];
const HOME_VARS = ["KARAJAN_HOME", "KJ_HOME"];
const LANGUAGE_LINE = /^language:\s*["']?([A-Za-z-]+)/m;

const CATALOG = {
  en: {
    governs: "karajan: Karajan governs and is obeyed. Do not go around the gate or change the policy to pass it; if you think it is unfair, tell your user or use kj report-issue.",
    governance_file: "karajan sentinel: {file} is governance configuration (policies, gates, exclusions): your user changes it, not the session. If a gate seems unfair, propose it to your user or use kj report-issue.",
    supervisor_file: "karajan sentinel: {file} is part of the supervisor: only the human dismantles the sentinel, edit it outside the session.",
    supervisor_bash: "karajan sentinel: the supervisor's files are not touched from Bash: read them with the Read/Grep tools; only the human modifies them, outside the session.",
    attribution_unreadable: "karajan sentinel: cannot read {file} for the attribution scan: without the scan nothing is published.",
    attribution_found: "karajan sentinel: AI attribution found in content to PUBLISH (PR/issue/release): forbidden by the project's deterministic rule, clean the text.",
    report_issue_only: "karajan sentinel: issues for karajan-code go through kj report-issue (it sanitizes and looks for similar issues), not gh issue create.",
    phone_key: "karajan sentinel: the phone key (layer 5) belongs to the human: supervisor-phone.json is not touched from the session; enrolling is kj identity enroll-phone from their terminal.",
    nested_discard: "karajan sentinel: a git discard inside $( ), backticks, eval, xargs or sh -c cannot be verified: run it as a simple command.",
    stash_drop: "karajan sentinel: git stash drop/clear deletes saved work that may not be this session's: ask your user.",
    foreign_discard: "karajan sentinel: that command discards changes this session did not make ({files}): they may be uncommitted work of your user. If they get in the way, keep them recoverable (git stash push -- <files>) and tell them; if the change is yours over their work, undo it with Edit. No escape: it is data loss.",
    raw_worktree: "karajan sentinel: git worktree add/remove/prune is not run from a session: it is repo structure, no escape; use kj worktree start|done.",
    cd_mutator: "karajan sentinel: cd/pushd in a mutating command: the paths after it cannot be checked by the lane guard (MONO-0); use git -C / npm --prefix / ABSOLUTE paths without cd.",
    redirect_variable: "karajan sentinel: redirection with a target after a variable or substitution: the lane guard cannot verify it (MONO-0); use a LITERAL path.",
    command_substitution: "karajan sentinel: command substitution or a quoted path with spaces in a mutating command: not verifiable by the lane guard (MONO-0); use LITERAL values and paths with no substitution. If it is text (title, description, error) with code quotes or a dollar sign, put it in SINGLE quotes: in double quotes the shell runs it.",
    shell_expansion_tool: "karajan sentinel: shell expansion in a generic file/interpreter tool: the target is not verifiable by the lane guard (MONO-0); use LITERAL paths or a toolchain runner.",
    bash_write_repo: "karajan sentinel: writing repo files from Bash ({files}) skips the Edit/Write gates: use the Edit/Write tool; to rename, git mv; outside the repo (/tmp, scratchpad) Bash is free.",
    policy_no_kj: "karajan sentinel: .karajan/policy.yml declares enforcement but kj is not executable: the policy cannot be evaluated; restore kj on the PATH (npm i -g @karajan-family/code, or the legacy name karajan-code) or remove the policy on purpose.",
    commit_no_flag: "karajan sentinel: the commit gate is not switched off with a flag: the cross-AI review and the policy run in the hook, and skipping them leaves the diff without a verdict. If the hook is broken, fix it; if skipping it is truly needed, your user does it in their own terminal.",
    stage_commit_together: "karajan sentinel: stage and commit in separate commands: the verdict is checked against what is already staged, and this command stages while it commits (git add/rm/mv, -a or paths in git commit). Stage by name, run kj review --staged, then git commit.",
    commit_no_verdict: "karajan sentinel: commit without an approved verdict: {why}.",
    git_add_all: "karajan sentinel: git add -A / . / -u stages what you have not reviewed: stage by name (git add -- <path>...) and check git diff --cached --stat before committing.",
    runtime_file: "karajan sentinel: {runtime} is agent runtime (.claude locks, .kj/, local identity, Sentinel state) and is not committed: out of the stage.",
    board_sync_carried: "karajan sentinel: board-sync carries {card} ({why}), it will move when it is closed",
    merge_blocked: "karajan sentinel: merge: {why}\nWait for the PR's CI to finish green, or use gh pr merge --auto, which waits on GitHub.",
    release_lifted: "karajan sentinel: release check red ONLY for what this command repairs ({lifted}): it passes, and the rest stays green",
  },
  es: {
    governs: "karajan: Karajan gobierna y se le obedece. No rodees el gate ni cambies la política para pasarlo; si te parece injusto, díselo a tu usuario o usa kj report-issue.",
    governance_file: "karajan sentinel: {file} es configuración de gobierno (políticas, gates, exclusiones): la cambia tu usuario, no la sesión. Si un gate te parece injusto, propónselo a tu usuario o usa kj report-issue.",
    supervisor_file: "karajan sentinel: {file} es parte del supervisor: solo el humano desmonta el sentinel; edítalo fuera de la sesión.",
    supervisor_bash: "karajan sentinel: los ficheros del supervisor no se tocan desde Bash: consúltalos con la tool Read/Grep; solo el humano los modifica, fuera de la sesión.",
    attribution_unreadable: "karajan sentinel: no puedo leer {file} para el escaneo de atribución: sin escaneo no se publica.",
    attribution_found: "karajan sentinel: atribución a IA detectada en contenido a PUBLICAR (PR/issue/release): prohibida por la regla determinista del proyecto; limpia el texto.",
    report_issue_only: "karajan sentinel: las issues para karajan-code salen por kj report-issue (sanitiza y busca issues parecidas), no por gh issue create.",
    phone_key: "karajan sentinel: la clave del móvil (capa 5) es del humano: supervisor-phone.json no se toca desde la sesión; enrolar es kj identity enroll-phone desde su terminal.",
    nested_discard: "karajan sentinel: un descarte git dentro de $( ), backticks, eval, xargs o sh -c no es verificable: ejecútalo como comando simple.",
    stash_drop: "karajan sentinel: git stash drop/clear borra trabajo guardado que puede no ser de esta sesión: pídeselo a tu usuario.",
    foreign_discard: "karajan sentinel: ese comando descarta cambios que esta sesión no hizo ({files}): pueden ser trabajo sin commitear de tu usuario. Si estorban, guárdalos recuperables (git stash push -- <ficheros>) y avísale; si el cambio es tuyo sobre su trabajo, deshazlo con Edit. Sin escape: es pérdida de datos.",
    raw_worktree: "karajan sentinel: git worktree add/remove/prune no se ejecuta desde una sesión: es estructura del repo, sin escape; usa kj worktree start|done.",
    cd_mutator: "karajan sentinel: cd/pushd en un comando mutador: las rutas posteriores no son verificables por el guard de carriles (MONO-0); usa git -C / npm --prefix / rutas ABSOLUTAS sin cd.",
    redirect_variable: "karajan sentinel: redirección con destino tras variable o sustitución: el guard de carriles no puede verificarlo (MONO-0); usa una ruta LITERAL.",
    command_substitution: "karajan sentinel: sustitución de comandos o ruta entrecomillada con espacios en un comando mutador: no verificable por el guard de carriles (MONO-0); usa valores y rutas LITERALES sin sustitución. Si es texto (título, descripción, error) con comillas de código o dólar, ponlo entre comillas SIMPLES: entre dobles la shell lo ejecuta.",
    shell_expansion_tool: "karajan sentinel: expansión de shell en una herramienta genérica de fichero o intérprete: el destino no es verificable por el guard de carriles (MONO-0); usa rutas LITERALES o un runner del toolchain.",
    bash_write_repo: "karajan sentinel: escribir ficheros del repo desde Bash ({files}) se salta los gates de Edit/Write: usa la tool Edit/Write; para renombrar, git mv; fuera del repo (/tmp, scratchpad) Bash es libre.",
    policy_no_kj: "karajan sentinel: .karajan/policy.yml declara enforcement pero kj no es ejecutable: la policy no se puede evaluar; restaura kj en el PATH (npm i -g @karajan-family/code, o el nombre legacy karajan-code) o retira la policy conscientemente.",
    commit_no_flag: "karajan sentinel: el gate de commit no se apaga con una bandera: el review cruzado y la policy corren en el hook, y saltárselos deja el diff sin veredicto. Si el hook está roto, arréglalo; si de verdad hace falta saltarlo, lo hace tu usuario en su terminal.",
    stage_commit_together: "karajan sentinel: stagea y commitea en comandos separados: el veredicto se comprueba sobre lo que ya está stageado, y este comando stagea a la vez que commitea (git add/rm/mv, -a o rutas en git commit). Stagea por nombre, pasa kj review --staged y luego git commit.",
    commit_no_verdict: "karajan sentinel: commit sin veredicto aprobado: {why}.",
    git_add_all: "karajan sentinel: git add -A / . / -u stagea lo que no has revisado: stagea por nombre (git add -- <ruta>...) y mira git diff --cached --stat antes de commitear.",
    runtime_file: "karajan sentinel: {runtime} es runtime del agente (locks de .claude, .kj/, identidad local, estado del Sentinel) y no se commitea: fuera del stage.",
    board_sync_carried: "karajan sentinel: board-sync arrastra {card} ({why}), se moverá al cerrarla",
    merge_blocked: "karajan sentinel: merge: {why}\nEspera a que el CI de la PR termine en verde, o usa gh pr merge --auto, que espera GitHub.",
    release_lifted: "karajan sentinel: release check en rojo SOLO por lo que este comando repara ({lifted}): pasa, y el resto sigue en verde",
  },
};

const normalize = (code) => {
  const lang = String(code).slice(0, 2).toLowerCase();
  return SUPPORTED.includes(lang) ? lang : FALLBACK;
};

const configLanguage = (file) => {
  if (!existsSync(file)) return null;
  const match = LANGUAGE_LINE.exec(readFileSync(file, "utf8"));
  return match ? match[1] : null;
};

const localeLanguage = (env) => LOCALE_VARS.map((name) => env[name]).find(Boolean) ?? null;

/** Mirrors paths.js (the hook cannot import karajan-core). @param {Record<string, string | undefined>} [env] @returns {string} */
export const karajanHome = (env = process.env) => {
  const set = HOME_VARS.map((name) => env[name]).find(Boolean);
  return set === undefined ? join(homedir(), ".karajan") : resolve(set);
};

/** @param {{ projectDir: string, home?: string, env?: Record<string, string | undefined> }} options @returns {"en" | "es"} */
export const sentinelLang = ({ projectDir, env = process.env, home = karajanHome(env) }) => {
  const found = configLanguage(join(projectDir, ".karajan", "kj.config.yml")) ?? configLanguage(join(home, "kj.config.yml")) ?? localeLanguage(env);
  return found === null ? FALLBACK : normalize(found);
};

const lookup = (lang, key) => (Object.hasOwn(CATALOG[lang] ?? {}, key) ? CATALOG[lang][key] : CATALOG[FALLBACK][key]);

const fillParams = (template, params) => template.replace(/\{(\w+)\}/g, (_, name) => {
  if (!Object.hasOwn(params, name)) throw new Error(`sentinel-i18n: missing parameter {${name}}`);
  return String(params[name]);
});

/** @param {string} key @param {"en" | "es"} lang @param {Record<string, string | number>} [params] @returns {string} */
export const t = (key, lang, params = {}) => {
  const template = lookup(lang, key);
  if (template === undefined) throw new Error(`sentinel-i18n: unknown message key "${key}"`);
  return fillParams(template, params);
};
