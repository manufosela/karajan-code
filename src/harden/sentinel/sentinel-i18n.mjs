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
