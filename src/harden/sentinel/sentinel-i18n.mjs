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
    lanes_held: "karajan sentinel: what it cannot read is denied while another live session holds another lane of this repo: {lanes} (ADR 0071).",
    lanes_unreadable: "karajan sentinel: what it cannot read is denied while it cannot be known which lanes other live sessions hold (ADR 0071).",
    cd_mutator_warn: "karajan sentinel: warning: cd/pushd in a mutating command: the lane guard (MONO-0) could not check the paths after it and let it through. Suggestion: git -C / npm --prefix / ABSOLUTE paths without cd.",
    redirect_variable_warn: "karajan sentinel: warning: redirection with a target after a variable or substitution: the lane guard (MONO-0) could not check it and let it through. Suggestion: a LITERAL path.",
    command_substitution_warn: "karajan sentinel: warning: command substitution or a quoted path with spaces in a mutating command: the lane guard (MONO-0) could not check it and let it through. Suggestion: LITERAL values and paths with no substitution. If it is text (title, description, error) with code quotes or a dollar sign, put it in SINGLE quotes: in double quotes the shell runs it.",
    shell_expansion_tool_warn: "karajan sentinel: warning: shell expansion in a generic file/interpreter tool: the lane guard (MONO-0) could not check the target and let it through. Suggestion: LITERAL paths or a toolchain runner.",
    bash_write_repo: "karajan sentinel: writing repo files from Bash ({files}) skips the Edit/Write gates: use the Edit/Write tool; to rename, git mv; outside the repo (/tmp, scratchpad) Bash is free.",
    policy_no_kj: "karajan sentinel: .karajan/policy.yml declares enforcement but kj is not executable: the policy cannot be evaluated; restore kj on the PATH (npm i -g @karajan-family/code, or the legacy name karajan-code) or remove the policy on purpose.",
    commit_no_flag: "karajan sentinel: the commit gate is not switched off with a flag: the cross-AI review and the policy run in the hook, and skipping them leaves the diff without a verdict. If the hook is broken, fix it; if skipping it is truly needed, your user does it in their own terminal.",
    env_injection: "karajan sentinel: giving {names} a value loads code into Node or the shell before git or kj runs, so the commit check would not be the one that answers: run the command without setting it.",
    stage_commit_together: "karajan sentinel: stage and commit in separate commands: the verdict is checked against what is already staged, and this command stages while it commits (git add/rm/mv, -a or paths in git commit). Stage by name, run kj review --staged, then git commit.",
    commit_no_verdict: "karajan sentinel: commit without an approved verdict: {why}.",
    git_add_all: "karajan sentinel: git add -A / . / -u stages what you have not reviewed: stage by name (git add -- <path>...) and check git diff --cached --stat before committing.",
    runtime_file: "karajan sentinel: {runtime} is agent runtime (.claude locks, .kj/, local identity, Sentinel state) and is not committed: out of the stage.",
    board_sync_carried: "karajan sentinel: board-sync carries {card} ({why}), it will move when it is closed",
    merge_blocked: "karajan sentinel: merge: {why}\nWait for the PR's CI to finish green, or use gh pr merge --auto, which waits on GitHub.",
    release_lifted: "karajan sentinel: release check red ONLY for what this command repairs ({lifted}): it passes, and the rest stays green",
    identity_lock: "karajan sentinel: identity lock (ADR 0005):{problems}\n(no escape, ADR 0015: put the account in the command)",
    cross_lane: "karajan sentinel: {what} lives in another lane ({lane}) of this repo {why}{refusal}. No escape (ADR 0015): a deliberate crossing is done by your user in their terminal.",
    policy_deny: "karajan sentinel: policy deny [{rule}] {reason} (no escape: if the rule misfires, your user fixes .karajan/policy.yml by PR)",
    policy_deny_security: "karajan sentinel: policy deny [{rule}] {reason} [security: no escape and no arbitration]",
    policy_deny_reason: "the tool call violates the project's policy",
    kj_broken_repair: "karajan sentinel: kj does not start ({error}{where}): the policy cannot be evaluated, so only fixing THAT file is allowed. Fix it and come back.",
    kj_broken: "karajan sentinel: kj does not start ({error}{where}), so the policy cannot be evaluated and NOTHING ELSE passes: edit {file} to fix it. It is not a policy deny, it is kj broken.",
    kj_broken_at: " at {at}",
    kj_broken_file: "the file that breaks kj",
    policy_eval_failed: "karajan sentinel: kj policy eval failed (exit {status}): the declared policy could not be evaluated, deny by default; diagnose with kj policy check; your user fixes .karajan/policy.yml outside the session.",
    steward_block: "karajan sentinel: steward: the project's state blocks starting (sweep {sweptAt}):\n{items}\n(no escape, ADR 0015: if the work goes on, your user switches method_gates.steward to inform)",
    card_first_base: "karajan sentinel: sources are not edited on the base branch '{branch}': create the card (kj hu add) and the branch: git checkout -b feat/<CARD-ID>-description.",
    card_first_nocard: "karajan sentinel: the branch '{branch}' references no card: create or move the card to running (kj hu add | kj hu move) and use a feat/<CARD-ID>-description branch.",
    card_take: "karajan sentinel: card {card} is not in progress and kj could not take it: {reason}. Solve that and try again (kj hu take {card}); no code is written on a card nobody marked in progress.",
    delegate: "karajan sentinel: delegate: card {card} was planned with tier {tier}: kj code writes it with a clean context and the model of its tier, cheaper than in this session. Launch it: kj code --card {card} --brief; then kj review --staged (if it rejects: kj code --card {card} --retry --brief). Writing it yourself? Try again: it passes and is recorded.",
    rag_blind: "karajan sentinel: rag-first: {why}: you are not required to query what the index cannot hold; the gate records it and goes on",
    rag_indexed: "karajan sentinel: rag-first: kj has indexed {file}; query it now before touching it: kj_rag_query / kj rag query <what {file} does>",
    rag_kj_silent: "no answer from kj",
    rag_index_failed: "karajan sentinel: rag-first: the index does not hold {file} yet and kj could not index it ({why}). Index it from your terminal, outside the sandbox: kj rag index --file {file}; then query: kj_rag_query / kj rag query <what {file} does>",
    rag_outside: " The last query returned {count} hit(s) outside this tree ({root}): {sample}. The index was built from another path; reindex from this one: kj rag index --with-sources.",
    rag_unanswered: "karajan sentinel: rag-first: the RAG has not answered about {file} in this session; query it before touching it: kj_rag_query / kj rag query <what {file} does and where else that concept lives>.{outside}",
    board_sync_block: "karajan sentinel: board-sync: the method does not advance with merged cards left unmoved:\n{pending}",
    replica_pending: "karajan sentinel: board-sync: the taken card's replica is not In Progress on its board yet:\n{pending}\nMove it to In Progress through that board's MCP; if that MCP does not connect, stop and ask your user to reconnect it.",
    replica_seen: " (the board last showed it as: {status})",
    claims_refuted: "karajan sentinel: claims: a figure in the PR body is REFUTED by this turn's outputs:\n{detail}\nVerify it or mark it as unchecked before creating the PR. Detail: kj claims check --transcript {transcript} --file {body}",
    release_no_answer: "karajan sentinel: release check without an answer: kj could not check it ({why}), so nothing is published or deployed.",
    release_signal: "signal {signal}",
    release_red: "karajan sentinel: release check RED: nothing is published or deployed until it is resolved:{items}\n(no escape: what the check names is repaired)",
    release_red_hint: "run kj release check for the detail",
    fail_closed: "karajan sentinel: a gate failed while checking this ({error}) and nothing runs unchecked. If it happens again, tell your user or use kj report-issue.",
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
    lanes_held: "karajan sentinel: lo que no puede leer se deniega mientras otra sesión viva tenga otro carril de este repo: {lanes} (ADR 0071).",
    lanes_unreadable: "karajan sentinel: lo que no puede leer se deniega mientras no se pueda saber qué carriles tienen otras sesiones vivas (ADR 0071).",
    cd_mutator_warn: "karajan sentinel: aviso: cd/pushd en un comando mutador: el guard de carriles (MONO-0) no ha podido comprobar las rutas posteriores y lo ha dejado pasar. Sugerencia: git -C / npm --prefix / rutas ABSOLUTAS sin cd.",
    redirect_variable_warn: "karajan sentinel: aviso: redirección con destino tras variable o sustitución: el guard de carriles (MONO-0) no ha podido comprobarla y la ha dejado pasar. Sugerencia: una ruta LITERAL.",
    command_substitution_warn: "karajan sentinel: aviso: sustitución de comandos o ruta entrecomillada con espacios en un comando mutador: el guard de carriles (MONO-0) no ha podido comprobarla y la ha dejado pasar. Sugerencia: valores y rutas LITERALES sin sustitución. Si es texto (título, descripción, error) con comillas de código o dólar, ponlo entre comillas SIMPLES: entre dobles la shell lo ejecuta.",
    shell_expansion_tool_warn: "karajan sentinel: aviso: expansión de shell en una herramienta genérica de fichero o intérprete: el guard de carriles (MONO-0) no ha podido comprobar el destino y lo ha dejado pasar. Sugerencia: rutas LITERALES o un runner del toolchain.",
    bash_write_repo: "karajan sentinel: escribir ficheros del repo desde Bash ({files}) se salta los gates de Edit/Write: usa la tool Edit/Write; para renombrar, git mv; fuera del repo (/tmp, scratchpad) Bash es libre.",
    policy_no_kj: "karajan sentinel: .karajan/policy.yml declara enforcement pero kj no es ejecutable: la policy no se puede evaluar; restaura kj en el PATH (npm i -g @karajan-family/code, o el nombre legacy karajan-code) o retira la policy conscientemente.",
    commit_no_flag: "karajan sentinel: el gate de commit no se apaga con una bandera: el review cruzado y la policy corren en el hook, y saltárselos deja el diff sin veredicto. Si el hook está roto, arréglalo; si de verdad hace falta saltarlo, lo hace tu usuario en su terminal.",
    env_injection: "karajan sentinel: dar valor a {names} carga código en Node o en la shell antes de que corra git o kj, así que no respondería la comprobación del commit: lanza el comando sin darle valor.",
    stage_commit_together: "karajan sentinel: stagea y commitea en comandos separados: el veredicto se comprueba sobre lo que ya está stageado, y este comando stagea a la vez que commitea (git add/rm/mv, -a o rutas en git commit). Stagea por nombre, pasa kj review --staged y luego git commit.",
    commit_no_verdict: "karajan sentinel: commit sin veredicto aprobado: {why}.",
    git_add_all: "karajan sentinel: git add -A / . / -u stagea lo que no has revisado: stagea por nombre (git add -- <ruta>...) y mira git diff --cached --stat antes de commitear.",
    runtime_file: "karajan sentinel: {runtime} es runtime del agente (locks de .claude, .kj/, identidad local, estado del Sentinel) y no se commitea: fuera del stage.",
    board_sync_carried: "karajan sentinel: board-sync arrastra {card} ({why}), se moverá al cerrarla",
    merge_blocked: "karajan sentinel: merge: {why}\nEspera a que el CI de la PR termine en verde, o usa gh pr merge --auto, que espera GitHub.",
    release_lifted: "karajan sentinel: release check en rojo SOLO por lo que este comando repara ({lifted}): pasa, y el resto sigue en verde",
    identity_lock: "karajan sentinel: identity lock (ADR 0005):{problems}\n(sin escape, ADR 0015: pon la cuenta en el comando)",
    cross_lane: "karajan sentinel: {what} vive en otro carril ({lane}) de este repo {why}{refusal}. Sin escape (ADR 0015): un cruce deliberado lo hace tu usuario en su terminal.",
    policy_deny: "karajan sentinel: policy deny [{rule}] {reason} (sin escape: si la regla falla, tu usuario corrige .karajan/policy.yml por PR)",
    policy_deny_security: "karajan sentinel: policy deny [{rule}] {reason} [security: sin escape ni arbitraje]",
    policy_deny_reason: "la tool call viola la policy del proyecto",
    kj_broken_repair: "karajan sentinel: kj no arranca ({error}{where}): la policy no se puede evaluar, así que solo se permite arreglar ESE fichero. Arréglalo y vuelve.",
    kj_broken: "karajan sentinel: kj no arranca ({error}{where}), así que la policy no se puede evaluar y NADA MÁS pasa: edita {file} para arreglarlo. No es un deny de policy, es kj roto.",
    kj_broken_at: " en {at}",
    kj_broken_file: "el fichero que rompe kj",
    policy_eval_failed: "karajan sentinel: kj policy eval falló (exit {status}): la policy declarada no se pudo evaluar, deny por defecto; diagnostica con kj policy check; .karajan/policy.yml lo corrige tu usuario fuera de la sesión.",
    steward_block: "karajan sentinel: steward: el estado del proyecto bloquea empezar (barrido {sweptAt}):\n{items}\n(sin escape, ADR 0015: si el trabajo sigue, tu usuario cambia method_gates.steward a inform)",
    card_first_base: "karajan sentinel: no se editan fuentes en la rama base '{branch}': crea la card (kj hu add) y la rama: git checkout -b feat/<CARD-ID>-descripcion.",
    card_first_nocard: "karajan sentinel: la rama '{branch}' no referencia ninguna card: crea o mueve la card a running (kj hu add | kj hu move) y usa una rama feat/<CARD-ID>-descripcion.",
    card_take: "karajan sentinel: la card {card} no está en curso y kj no ha podido cogerla: {reason}. Resuélvelo y vuelve a intentarlo (kj hu take {card}); no se escribe código sobre una card que nadie ha marcado en curso.",
    delegate: "karajan sentinel: delegate: la card {card} se planificó con nivel {tier}: la escribe kj code con contexto limpio y el modelo de su nivel, más barato que en esta sesión. Lánzalo: kj code --card {card} --brief; luego kj review --staged (si rechaza: kj code --card {card} --retry --brief). ¿La escribes tú? Vuelve a intentarlo: pasa y queda anotado.",
    rag_blind: "karajan sentinel: rag-first: {why}: no se te exige consultar lo que el índice no puede tener; el gate lo anota y sigue",
    rag_indexed: "karajan sentinel: rag-first: kj ha indexado {file}; consulta ahora antes de tocarlo: kj_rag_query / kj rag query <qué hace {file}>",
    rag_kj_silent: "sin respuesta de kj",
    rag_index_failed: "karajan sentinel: rag-first: el índice aún no tiene {file} y kj no ha podido indexarlo ({why}). Indéxalo desde tu terminal, fuera del sandbox: kj rag index --file {file}; después consulta: kj_rag_query / kj rag query <qué hace {file}>",
    rag_outside: " La última consulta devolvió {count} hit(s) fuera de este árbol ({root}): {sample}. El índice se construyó desde otra ruta; reindexa desde esta: kj rag index --with-sources.",
    rag_unanswered: "karajan sentinel: rag-first: el RAG no ha respondido sobre {file} en esta sesión; consulta antes de tocarlo: kj_rag_query / kj rag query <qué hace {file} y dónde más vive ese concepto>.{outside}",
    board_sync_block: "karajan sentinel: board-sync: el método no avanza con cards mergeadas sin mover:\n{pending}",
    replica_pending: "karajan sentinel: board-sync: la réplica de la card tomada aún no está In Progress en su board:\n{pending}\nMuévela a In Progress con el MCP de ese board; si ese MCP no conecta, para y pide a tu usuario que lo reconecte.",
    replica_seen: " (la última lectura del board la mostró como: {status})",
    claims_refuted: "karajan sentinel: claims: un dato del cuerpo de la PR está DESMENTIDO por las salidas de este turno:\n{detail}\nVerifícalo o márcalo como no comprobado antes de crear la PR. Detalle: kj claims check --transcript {transcript} --file {body}",
    release_no_answer: "karajan sentinel: release check sin respuesta: kj no pudo comprobarlo ({why}), así que no se publica ni despliega.",
    release_signal: "señal {signal}",
    release_red: "karajan sentinel: release check en ROJO: no se publica ni despliega hasta resolverlo:{items}\n(sin escape: se repara lo que el check nombra)",
    release_red_hint: "corre kj release check para el detalle",
    fail_closed: "karajan sentinel: un gate falló al comprobar esto ({error}) y no se ejecuta sin comprobar. Si se repite, díselo a tu usuario o usa kj report-issue.",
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
