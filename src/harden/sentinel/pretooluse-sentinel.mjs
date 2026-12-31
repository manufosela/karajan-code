#!/usr/bin/env node
// kj sentinel pretooluse gate (KJC-TSK-0714) — managed by `kj harden`.
// Consults the session method state BEFORE the tool runs: the rule fires
// before the damage, not in the post-mortem. Exit 2 blocks (stderr says the
// remediation); read-only tools are never wired here; every honored escape
// is recorded as an auditable event. Fails OPEN on anything unexpected.
import console from "node:console";
import process from "node:process";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { doc, CODE, TESTS, ROOT, BASE_BRANCHES, CARD, STATE, branchOf, cardOf, enterLane, holdLane, laneFor, laneRefusal, lanesHeldByOthers, laneTop, load, save, session, shellDir, boardGate, pendingMoves, pendingText, stagedVerdict, runKj } from "./sentinel-lib.mjs";
// KJC-TSK-0915 (ADR 0014): the shell reader is a real, unit-tested module copied here as is.
import { commitStaging, injectedVariables, isGhIssueCreate, isPublishCommand, isReadOnlyCommand, onlyReads, optionValues, pathTokens, shellSegments, stripInertQuotes, stripTextOptionValues, stripTextOnlyCommandValues } from "./sentinel-shell.mjs";
import { DISCARD_VERBS, discardOf, foreignLost, removedFiles } from "./sentinel-discard.mjs";
import { landsOn, realRelatives, sandboxCovers, shellWrites, stdinScripts, writesRepo } from "./sentinel-bash-write.mjs";
import { blockingDeny, pendingHandoffs } from "./sentinel-handoffs.mjs";
import { karajanHome, sentinelLang, t } from "./sentinel-i18n.mjs";
const EDIT_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const inOrder = (want, got) => { let i = 0; for (const w of got) if (w === want[i] && ++i === want.length) return true; return false; };
// KJC-BUG-0333: a publish is read per simple command by the shell reader, so
// words inside a quoted argument of another command are not a publish.
const isPublish = isPublishCommand;
// KJC-TSK-1444: the wiring moved to the local settings, guarded the same (settings.json stays for repos not migrated).
// HU-5196: .karajan/reviews holds the verdicts kj review --check trusts; only kj review writes them.
// The store directory itself counts too (rm -rf, mv or ln -s on it would redirect the store).
const PROTECTED = /\.claude\/settings(\.local)?\.json\b|\.karajan\/(hooks|harness)\/|\.karajan\/reviews(?=[/"'\s;&|<>()`]|$)/;
const VERDICT_STORE = ".karajan/reviews";
// KJC-BUG-0207: a kj that cannot START (not a verdict) and the file that breaks it.
// Node locates an ESM module's error as file:///path.js:124, which is not a file path.
// An ESM startup error names its file only in a stack frame: `at file:///x.js:3:7`
// or `at fn (/x.js:3:7)`. The location is kept as `path:line`; node: internals never match.
// The line's end decides the shape, so the engine never guesses the split: a parenthesized
// frame always ends with ")", a bare one never does (it ends with `:line:column`). A path
// with parentheses then reads whole in either shape.
const FRAME_CALL = /^at .+? \(((?:file:\/\/)?\/.+\.(?:m?js|cjs|ts)):(\d+):\d+\)$/;
const FRAME_BARE = /^at ((?:file:\/\/)?\/.+\.(?:m?js|cjs|ts)):(\d+):\d+$/;
const frameAt = (line) => {
  const m = (line.endsWith(")") ? FRAME_CALL : FRAME_BARE).exec(line);
  return m ? `${m[1]}:${m[2]}` : "";
};
// The error header names the broken file as `path:line`, an absolute path with
// spaces included (or a file:// URL). It outranks any frame of the requiring module.
const HEADER = /^(?:(?:file:\/\/)?\/.+|[^ ]+)\.(?:m?js|cjs|ts):\d+$/;
// Frames only point at the failing source for SyntaxError and ReferenceError. For
// module-resolution errors they point at the requiring caller, so only the header counts.
const brokenAt = (lines, { frames = false } = {}) =>
  lines.find((l) => HEADER.test(l)) || (frames ? lines.map(frameAt).find(Boolean) : "") || "";
const kjBrokenBy = (stderr) => {
  const err = String(stderr || "");
  const broken = /SyntaxError|ReferenceError|Cannot find module|ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM/.exec(err);
  const frames = broken?.[0] === "SyntaxError" || broken?.[0] === "ReferenceError";
  const at = broken ? brokenAt(err.split("\n").map((l) => l.trim()), { frames }) : "";
  const asPath = (p) => (p.startsWith("file:") ? fileURLToPath(p) : p);
  const brokenFile = at ? asPath(at.slice(0, at.lastIndexOf(":"))) : "";
  return { broken, at, brokenFile };
};
let raw = "";
process.stdin.on("data", (d) => { raw += d; });
process.stdin.on("end", () => {
  // Read before any gate, so the fail-closed deny below speaks the same language.
  let lang = "en";
  try {
    lang = sentinelLang({ projectDir: ROOT });
    const { session_id: sid = "default", tool_name: tool, tool_input: input = {}, transcript_path: transcript = null, cwd = null } = JSON.parse(raw);
    enterLane(load(), sid, cwd);
    // KJC-BUG-0527: the record goes to .karajan/traces (the sandbox leaves it writable), next to the harness folder STATE lives in.
    const trace = (file, entry) => {
      try {
        const traces = join(dirname(dirname(STATE)), "traces");
        mkdirSync(traces, { recursive: true });
        appendFileSync(join(traces, file), JSON.stringify({ at: new Date().toISOString(), sid, tool, ...entry }) + "\n");
      } catch { /* the decision stands without its record */ }
    };
    // HU-5235 (ADR 0071): what the lane guard could not read and let through (i18n keys), and the one JSON a run prints.
    const unread = [];
    const out = {};
    // One hookSpecificOutput per run: later texts append to earlier ones instead of overwriting them.
    const addContext = (text) => {
      const prev = out.hookSpecificOutput?.additionalContext;
      out.hookSpecificOutput = { hookEventName: "PreToolUse", additionalContext: prev ? prev + "\n" + text : text };
    };
    const warnUnread = () => {
      // No text of the command (it may carry secrets): a short hash tells repeats apart.
      const sha = createHash("sha256").update(String(input.command)).digest("hex").slice(0, 12);
      for (const kind of unread) trace("warnings.jsonl", { kind, sha });
      const st = load();
      const told = (session(st, sid).lane_warned ||= {});
      const fresh = unread.filter((kind) => !told[kind]);
      if (fresh.length === 0) return;
      for (const kind of fresh) told[kind] = true;
      addContext(fresh.map((kind) => t(kind + "_warn", lang) + doc("cross-lane")).join("\n"));
      try { save(st); } catch { /* unsaved: it is said again */ }
    };
    process.on("exit", (code) => {
      if (code === 0 && unread.length > 0) warnUnread();
      if (Object.keys(out).length > 0) console.log(JSON.stringify(out));
    });
    // KJC-TSK-0920 (SNT-E): every deny ends with the same line, whatever gate it was.
    // KJC-TSK-0968 (HUM-E, ADR 0018): and leaves a record next to the state, with the
    // gate's own words: kj handoff takes the why from here, never from the agent.
    const said = [];
    const errOrig = console.error.bind(console);
    console.error = (m) => { said.push(String(m)); errOrig(m); };
    process.on("exit", (code) => {
      if (code !== 2) return;
      errOrig(t("governs", lang));
      // Only what a handoff needs: the exact Bash command, or the path an edit aimed at; never file contents.
      const what = tool === "Bash" ? { command: input.command } : { file_path: input.file_path || input.notebook_path || null };
      trace("denials.jsonl", { input: what, why: said.join("\n") });
    });
    // KJC-BUG-0238 (#1886): de quien es cada cambio. La primera vez que la
    // sesion toca un fichero se anota si estaba limpio: solo entonces un
    // descarte posterior pierde nada mas que lo de la sesion. Antes de
    // cualquier escape; git que falla cuenta como sucio (fail-closed).
    const noteFirstTouch = (relT) => {
      const st = load();
      const touch = (session(st, sid).first_touch ||= {});
      // hasOwn + defineProperty: a file named __proto__ or toString is a path, not a prototype key.
      if (Object.hasOwn(touch, relT)) return;
      // --ignored: a user's ignored .env is theirs too (git clean -x deletes it).
      const gs = spawnSync("git", ["-C", laneTop(), "status", "--porcelain", "--ignored", "--", relT], { encoding: "utf8" });
      const value = gs.status === 0 && String(gs.stdout).trim() === "" ? "clean" : "dirty";
      Object.defineProperty(touch, relT, { value, enumerable: true, writable: true, configurable: true });
      save(st);
    };
    // Self-protection (KJC-TSK-0715) rules run BEFORE any escape, including
    // KJ_SENTINEL_OFF: the sentinel is not dismantled from inside a session —
    // only the human, editing outside it.
    if (EDIT_TOOLS.includes(tool)) {
      const target = input.file_path || input.notebook_path;
      // ADR 0034: judged in the lane the write lands in (its supervisor, its config).
      const targetTop = target ? laneFor(target) : laneTop();
      const relT = target ? relative(targetTop, String(target)).replaceAll("\\", "/") : "";
      // HU-5196: a link names the file by another path, so its real path is judged too; unresolvable is denied.
      // As given: a relative target is joined to the session's cwd, never normalized ("link/.." stays).
      const given = isAbsolute(String(target)) ? String(target) : `${cwd || process.cwd()}/${target}`;
      const reals = relT ? realRelatives(given, targetTop) : [];
      // HU-5254: the store of trusted repos (src/trust/store.js) decides which commands of a config kj runs.
      if (relT && (PROTECTED.test(relT) || reals === null || reals.some((r) => PROTECTED.test(r)) || landsOn(given, join(karajanHome(), "trusted-repos.json")))) {
        console.error(t("supervisor_file", lang, { file: relT }) + doc("supervisor"));
        process.exit(2);
      }
      // KJC-TSK-0920 (SNT-E): policies, gate settings and exclusions are the human's,
      // like the supervisor: a session does not loosen the rules that govern it.
      // .karajan/rules.yml (KJC-TSK-0947, ADR 0016): the compiled rules are the user's to approve.
      // .karajan/rules.local.yml (KJC-TSK-0954, ADR 0017): the same rules, the ones from private sources.
      // .karajan/security-level.json (KJC-TSK-1054, ADR 0020): only kj security writes it, after the human layers.
      if ([".karajan/policy.yml", ".karajan/kj.config.yml", ".karajan/rules.yml", ".karajan/rules.local.yml", ".karajan/security-level.json", ".ragignore"].includes(relT) || relT.endsWith("/.ragignore")) {
        console.error(t("governance_file", lang, { file: relT }) + doc("governance"));
        process.exit(2);
      }
      // The ledger is keyed by path in the session's lane: a write the lane guard will deny records nothing.
      if (targetTop === laneTop() && relT && !relT.startsWith("..") && !relT.startsWith("/")) noteFirstTouch(relT);
    }
    // KJC-BUG-0261: rm / git rm is the session touching those files, noted before they go.
    if (tool === "Bash") for (const words of shellSegments(String(input.command || ""))) for (const f of removedFiles(words, ROOT)) noteFirstTouch(f);
    // Any Bash that NAMES the supervisor's files is denied — a write-verb
    // blocklist is bypassable (cp, dd, one-liners), and reading them is what
    // the Read/Grep tools are for. Shell indirection (variables, globs,
    // substitution) cannot be resolved from command text: that vector is
    // caught by the Stop gate's checksum verification, which blocks the turn.
    // KJC-TSK-1114: where the host sandbox denies writing them, the sandbox guards them instead.
    // KJC-BUG-0425 (ADR 0036): text a command only publishes or stores (a PR description) is not a write.
    // KJC-BUG-0429: nor is a command made only of known readers (an allow-list, not a write blocklist).
    const SUPERVISOR_PATHS = [".claude/settings.json", ".claude/settings.local.json", ".karajan/hooks", ".karajan/harness", VERDICT_STORE];
    if (tool === "Bash" && !isReadOnlyCommand(String(input.command || "")) && PROTECTED.test(stripTextOnlyCommandValues(String(input.command || "")).replaceAll("\\", "/")) && !sandboxCovers(ROOT, SUPERVISOR_PATHS)) {
      console.error(t("supervisor_bash", lang) + doc("supervisor"));
      process.exit(2);
    }
    // KJC-BUG-0164: todo gh que PUBLICA texto (pr/issue/release, create/edit/
    // comment/review) se escanea contra el patron de ATRIBUCION a IA antes de
    // salir — comando inline Y ficheros --body-file/--notes-file. Regla
    // determinista del proyecto: prohibido, sin escape. Un fichero ilegible
    // tampoco publica (fail closed).
    {
      // Regex SIN backslashes a proposito (clases de caracteres, emoji
      // literal): asi la plantilla y el fichero generado son identicos y no
      // hay doble-escape que leer mal. KJC-BUG-0402: [-] es un guion y [ ] un espacio; asi,
      // el escaneo de atribucion del pre-commit no toma al detector por una atribucion.
      const ghCmd = String(input.command || "");
      if (tool === "Bash" && /(^|[^a-zA-Z])gh([^a-zA-Z]|$)/.test(ghCmd) && /(^|[^a-z])(pr|issue|release)([^a-z]|$)/.test(ghCmd) && /(^|[^a-z])(create|edit|comment|review)([^a-z]|$)/.test(ghCmd)) {
        const attrib = /co-authored[-]by:.{0,120}(claude|gpt|copilot|gemini)|(generated|written|created) (by|with).{0,120}(claude|gpt|copilot|gemini|codex)|generated[ ]with [[]?claude|🤖/is;
        // KJC-BUG-0340: a body file's PATH is not published text (a scratch dir
        // under .../claude-1000/... read as an attribution next to a title saying
        // "generated by kj"); its content is. Each piece is judged on its own, so a
        // match never spans from the command into a file.
        const pieces = [];
        let cmdText = ghCmd;
        // KJC-BUG-0245: the shell reader ends the path at ; && | (a regex took "pr.md;").
        for (const bodyPath of optionValues(ghCmd, ["--body-file", "--notes-file", "--comment-file"])) {
          cmdText = cmdText.split(bodyPath).join(" ");
          try { pieces.push(readFileSync(bodyPath, "utf8")); } catch {
            console.error(t("attribution_unreadable", lang, { file: bodyPath }) + doc("attribution"));
            process.exit(2);
          }
        }
        pieces.push(cmdText);
        if (pieces.some((p) => attrib.test(p))) {
          console.error(t("attribution_found", lang) + doc("attribution"));
          process.exit(2);
        }
      }
    }
    // KJC-BUG-0252 (#1899): una issue para karajan-code sale por kj report-issue
    // (sanitiza y busca duplicados), nunca por gh issue create a mano.
    {
      const ghIssue = String(input.command || "");
      // KJC-BUG-0306: the subcommand itself (gh, its flags, issue create), not three words
      // anywhere: "gh pr create --title 'kj report-issue ...'" is not an issue.
      if (tool === "Bash" && isGhIssueCreate(ghIssue)) {
        // The target: --repo/-R, an inline or inherited GH_REPO, else the
        // checkout's own origin, which is what gh takes (review catches).
        const inlineRepo = /(^|[^A-Z_])GH_REPO=([^ ]+)/.exec(ghIssue);
        let target = optionValues(ghIssue, ["--repo", "-R"]).at(-1) || (inlineRepo ? inlineRepo[2] : "") || String(process.env.GH_REPO || "");
        if (!target) {
          const origin = spawnSync("git", ["config", "--get", "remote.origin.url"], { cwd: ROOT, encoding: "utf8" });
          target = String(origin.stdout || "").trim();
        }
        if (/karajan-code([^a-z0-9]|$)/i.test(target)) {
          console.error(t("report_issue_only", lang) + doc("report-issue"));
          process.exit(2);
        }
      }
    }
    // KJC-TSK-0822 v1.1: la clave del movil (capa 5) no se toca desde la sesion.
    // KJC-TSK-1084 (ADR 0015): los comandos de acto humano (kj harden --commit,
    // kj identity enroll-phone) ya no se leen aqui: la propia orden rechaza un
    // proceso que desciende de un agente (src/harden/human-act.js). Queda el
    // FICHERO de la clave, que solo esto protege hasta que el sandbox lo vete.
    {
      // KJC-BUG-0354: un titulo o un mensaje de commit que solo lo MENCIONA no es escribirlo.
      const namesPhoneFile = stripTextOnlyCommandValues(String(input.command || "")).includes("supervisor-phone.json");
      const writesEnroll = EDIT_TOOLS.includes(tool) && String(input.file_path || "").includes("supervisor-phone.json");
      if ((tool === "Bash" && namesPhoneFile) || writesEnroll) {
        console.error(t("phone_key", lang) + doc("supervisor"));
        process.exit(2);
      }
    }
    // KJC-BUG-0238 (#1886): un agente no descarta cambios que no hizo. Sin
    // escape y antes de KJ_SENTINEL_OFF: es perdida de datos del usuario, y
    // guardarlo (git stash push) nunca pierde nada.
    if (tool === "Bash") {
      const cmdD = String(input.command || "");
      // A git discard nested in $( ), <( ), backticks, eval, xargs or sh -c cannot be read: fail-closed.
      const nested = ["$(", "<(", ">(", String.fromCharCode(96)].some((n) => cmdD.includes(n)) || /(^|[ ;&|])(eval|xargs|bash|sh|zsh|env)( |$)/.test(cmdD);
      if (nested && /(^|[^a-z])git([^a-z]|$)/.test(cmdD) && DISCARD_VERBS.some((v) => cmdD.includes(v))) {
        console.error(t("nested_discard", lang) + doc("discard"));
        process.exit(2);
      }
      const touch = load().sessions?.[sid]?.first_touch || {};
      for (const words of shellSegments(cmdD)) {
        const d = discardOf(words, ROOT);
        const lost = d ? foreignLost(d, touch, ROOT) : [];
        if (lost.length === 0) continue;
        console.error(d.stash
          ? t("stash_drop", lang) + doc("discard")
          : t("foreign_discard", lang, { files: lost.slice(0, 5).join(", ") + (lost.length > 5 ? ", +" + (lost.length - 5) : "") }) + doc("discard"));
        process.exit(2);
      }
    }
    if (process.env.KJ_SENTINEL_OFF === "1") process.exit(0);
    // KJC-TSK-1475: a blocking handoff stops the agent until its user answers.
    const stopped = blockingDeny(pendingHandoffs(laneTop()), tool, input);
    if (stopped) { console.error(stopped + doc("handoff")); process.exit(2); }
    // HU-5943 (ADR 0090): a preload in NODE_OPTIONS and its kin runs before git or kj and can answer for the review: every Bash
    // call is judged here, before the commit, merge and publish gates (a kj review alone too), on what it sets, never on text naming it.
    const injected = tool === "Bash" ? injectedVariables(String(input.command ?? "")) : [];
    if (injected.length > 0) { console.error(t("env_injection", lang, { names: injected.join(", ") }) + doc("escapes")); process.exit(2); }
    // ADR 0015 (KJC-TSK-0927): no gate has an escape any more, so the command
    // text is read only by the identity lock below.
    const CMD_TEXT = tool === "Bash" ? String(input.command || "") : "";
    const ESC_TAB = String.fromCharCode(9);
    const ESC_NL = String.fromCharCode(10);
    // IDN-B (KJC-TSK-0763, ADR 0005): identity lock — gh and mutating git never
    // run under an account other than the one THIS CLONE declared (the incident:
    // a gh comment without switch went out as the client account). Deny BEFORE
    // the damage with the literal remedy; never auto-switch; undeclared = closed.
    if (tool === "Bash" && CMD_TEXT.length > 0) {
      const idFile = join(ROOT, ".karajan", "identity.local.yml");
      const idLine = (key) => {
        if (!existsSync(idFile)) return null;
        const line = readFileSync(idFile, "utf8").split(ESC_NL).find((l) => l.startsWith(key + ":"));
        const v = line ? line.slice(key.length + 1).trim() : "";
        return v.length > 0 ? v : null;
      };
      const declaredGh = idLine("gh_user");
      const ghHostsPath = join(process.env.GH_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "gh"), "hosts.yml");
      const activeGh = (hostsPath = ghHostsPath) => {
        if (!existsSync(hostsPath)) return null;
        const lines = readFileSync(hostsPath, "utf8").split(ESC_NL);
        const start = lines.findIndex((l) => l.startsWith("github.com:"));
        if (start < 0) return null;
        for (let k = start + 1; k < lines.length; k += 1) {
          if (lines[k].length > 0 && lines[k][0] !== " " && lines[k][0] !== ESC_TAB) break;
          const t = lines[k].trim();
          if (t.startsWith("user:")) { const u = t.slice(5).trim(); return u.length > 0 ? u : null; }
        }
        return null;
      };
      const words = (seg) => seg.trim().split(" ").filter((w) => w.length > 0 && w !== ESC_TAB);
      const headOf = (ws) => { let k = 0; while (k < ws.length && ws[k].indexOf("=") > 0 && ws[k].indexOf("=") < ws[k].length) k += 1; return ws.slice(k); };
      // KJC-BUG-0459: `GH_CONFIG_DIR=<dir> gh ...` reads <dir>, not the hook's config.
      const hostsOf = (ws) => {
        const a = ws.slice(0, ws.length - headOf(ws).length).findLast((w) => w.startsWith("GH_CONFIG_DIR="));
        if (!a) return null; // no assignment of its own (not the same as one naming the default dir)
        const d = bare(a.slice("GH_CONFIG_DIR=".length)).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
        return join(d, "hosts.yml");
      };
      // KJC-BUG-0459: a per-account gh (gh-tribbu, gh-ox: ADR 0040). The accounts guide makes
      // gh-<account> run gh with GH_CONFIG_DIR=~/.config/gh-<account>: its config is READ, the
      // wrapper is never executed by the hook.
      const wrapperName = (w) => w.slice(w.lastIndexOf("/") + 1);
      const isGhWrapper = (w) => /^gh-[A-Za-z0-9_.-]+$/.test(wrapperName(w));
      const wrapperHosts = (w) => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), wrapperName(w), "hosts.yml");
      // Wrapper shells hide the payload in a string (review catch): scan inside.
      const WRAPPERS =["sh", "bash", "zsh", "dash", "eval", "env", "xargs", "sudo", "nohup", "time", "exec"];
      let switchedTo = null;
      const problems = [];
      // $( and backticks are separators too (review catch): their payload is its own segment.
      const SEPS = [";", "&&", "||", "|", "$(", String.fromCharCode(96), "(", ")"];
      const bare = (w) => w.replaceAll(String.fromCharCode(39), "").replaceAll(String.fromCharCode(34), "");
      // A rescanned payload inherits the config resolved outside it (`GH_CONFIG_DIR=<dir> env gh ...`).
      const scan = (text, depth, inherited = null) => {
        if (depth > 3) return;
        for (const seg of SEPS.reduce((acc, s) => acc.flatMap((l) => l.split(s)), text.split(ESC_NL))) {
          checkSeg(headOf(words(seg)), depth, hostsOf(words(seg)) ?? inherited);
        }
      };
      // hostsPath: the config an explicit GH_CONFIG_DIR assignment selects, or null without one.
      const checkSeg = (ws, depth, hostsPath = null) => {
        if (ws.length === 0) return;
        if (WRAPPERS.includes(ws[0])) { // wrapper args have arity (sudo -u bob): scan from the first gh/wrapper token (review catch)
          const j = ws.findIndex((w, i) => i > 0 && (["gh", ...WRAPPERS].includes(bare(w)) || isGhWrapper(bare(w))));
          // `env GH_CONFIG_DIR=<dir> gh ...`: the assignments before the command go with it (review catch).
          const assigns = ws.slice(1, Math.max(j, 1)).map(bare).filter((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
          if (j > 0) scan([...assigns, ...ws.slice(j).map(bare)].join(" "), depth + 1, hostsPath);
          return;
        }
        if (ws[0] === "gh") {
          if (ws[1] === "auth") {
            if (ws[2] === "switch") { const u = ws.indexOf("--user"); if (u > 0 && ws[u + 1]) switchedTo = ws[u + 1]; }
            return; // session commands ARE the remedy — never blocked
          }
          if (!declaredGh) { problems.push("gh without a declared identity for this clone — run: kj identity set"); return; }
          const eff = hostsPath ? activeGh(hostsPath) : (switchedTo || activeGh());
          if (eff !== declaredGh) problems.push("gh as '" + (eff || "no session") + "' but this clone is declared as '" + declaredGh + "' — prefix the command: gh auth switch --user " + declaredGh + " && ... (or use the gh of that account, e.g. gh-<account>)");
        }
        if (isGhWrapper(ws[0])) {
          if (ws[1] === "auth") return; // its session commands are the remedy too
          if (!declaredGh) { problems.push(ws[0] + " without a declared identity for this clone — run: kj identity set"); return; }
          // Its own config even with an inline GH_CONFIG_DIR: the wrapper sets that variable itself.
          const eff = activeGh(wrapperHosts(ws[0]));
          if (eff !== declaredGh) problems.push(wrapperName(ws[0]) + " runs as '" + (eff || "no session") + "' (" + wrapperHosts(ws[0]) + ") but this clone is declared as '" + declaredGh + "' — use the gh of that account");
        }
        // KJC-TSK-1085 (ADR 0015): git commit/tag/rebase/push are no longer read here:
        // pre-commit checks the author, pre-push every pushed commit and the gh session.
      };
      scan(CMD_TEXT, 0);
      if (problems.length > 0) {
        console.error(t("identity_lock", lang, { problems: problems.map((p) => ESC_NL + "- " + p).join("") }) + doc("identity"));
        process.exit(2);
      }
    }
    // MONO-0 (ADR 0002) under ADR 0034 (KJC-TSK-1244): a write in another lane of the SAME
    // repo is allowed while no other live session holds that lane; the session then holds it.
    // A held lane is denied BEFORE the damage. Reads are free.
    // Another lane of this repo => its toplevel; the session's own lane or no repo => null.
    const laneOf = (p) => {
      const top = laneFor(p);
      return top === laneTop() ? null : top;
    };
    const laneDeny = (what, lane) => {
      const why = holdLane(lane);
      if (!why) return false;
      console.error(t("cross_lane", lang, { what, lane, why, refusal: laneRefusal() ? " " + laneRefusal() : "" }) + doc("cross-lane"));
      return true;
    };
    // ADR 0071: a command it cannot read might write in any lane: with one held by another live session it is denied.
    const denyUnread = () => {
      const held = lanesHeldByOthers();
      if (held?.length === 0) return;
      const lanes = held?.slice(0, 2).join(", ") + (held?.length > 2 ? " (+" + (held.length - 2) + ")" : "");
      for (const kind of unread) console.error(t(kind, lang) + doc("cross-lane"));
      console.error(held ? t("lanes_held", lang, { lanes }) : t("lanes_unreadable", lang));
      process.exit(2);
    };
    if (EDIT_TOOLS.includes(tool)) {
      const target = input.file_path || input.notebook_path;
      const lane = target ? laneOf(target) : null;
      if (lane && laneDeny(String(target), lane)) process.exit(2);
    }
    if (tool === "Bash") {
      const cmd = String(input.command || "");
      // KJC-BUG-0166/0167: gestionar worktrees crudos (add/remove/prune) es
      // estructura del repo, jamas trabajo de una sesion. 0166: una sesion
      // intento EN BUCLE retirar el ARBOL PRINCIPAL con remove+CROSS_LANE.
      // 0167: un coder descarrilado ANADIO un worktree .verify-main rebelde y
      // de ahi se invento un bootstrap. Deny sin escape en los tres verbos;
      // el cauce sancionado es kj worktree start|done (corre dentro de kj).
      if (/(^|[^a-z])git[^a-z]+worktree[^a-z]+(add|remove|prune)/.test(cmd)) {
        console.error(t("raw_worktree", lang) + doc("cross-lane"));
        process.exit(2);
      }
      // KJC-TSK-1114: where the host sandbox denies writing the lanes, it confines Bash itself.
      if (!sandboxCovers(ROOT, [".kj/worktrees"])) {
      // Deny-unless-known-read-only: un allowlist de verbos mutadores era
      // esquivable (dd, interpretes). Solo un comando SIMPLE de lectura (sin
      // encadenar ni redirigir) puede nombrar otro carril; leer carriles es
      // trabajo de las tools Read/Grep, como con los ficheros del supervisor.
      // Solo LITERALES: expansión/sustitución en un comando "de lectura"
      // puede ejecutar cualquier cosa (reviewer catch: grep foo $(rm ...)).
      // (find fuera: -delete/-exec mutan — reviewer catch; sus tokens de
      // carril los caza el escaner de abajo.)
      // KJC-BUG-0338: kj rag query only reads, and the rag-first gate asks for it
      // with a quoted question that names the file.
      const READONLY = /^[ \t]*(grep|rg|cat|head|tail|less|ls|wc|diff|stat|file|du|tree|git (log|show|diff|status|blame)|kj rag query)\b[^;|&<>$`(){}\n\r]*$/;
      // KJC-BUG-0286 (#1982): a command whose EVERY segment only reads mutates
      // nothing, however it is chained (grep | grep, git show | grep, cd && git
      // status). A cd with a literal target is one such segment: the paths after
      // it need no verifying when nothing after it writes. One mutating segment
      // and the whole command is judged below, as before.
      const CD_LITERAL = /^[ \t]*(cd|pushd)([ \t]+[^ \t;|&<>$`(){}\n\r]*)?[ \t]*$/;
      // KJC-BUG-0365: 2>&1 and 2>/dev/null only fold stderr, they write nothing.
      const QUIET = /[ \t]2>(?:&1|\/dev\/null)(?=[ \t]|$)/g;
      const readsOnly = (s) => s.split(/&&|\|\||[;|]/).every((seg) => READONLY.test(seg.replace(QUIET, "")) || CD_LITERAL.test(seg.replace(QUIET, "")));
      // KJC-BUG-0243: operators inside inert quotes (grep -e "a|b") do not chain anything.
      // HU-5241: or every part is proven to read, loops and substitutions included. Either one is enough.
      if (!readsOnly(stripInertQuotes(cmd)) && !onlyReads(cmd)) {
        // EVERY literal path (a cap would be a bypass), dedup to spare git, from the session's dir; first, its
        // message is the precise one. A false token (s/a/b/) lands in the own tree: only what FALLS in a held lane is denied.
        const seen = new Set();
        for (const { token, path } of pathTokens(cmd, process.env.HOME)) {
          const abs = resolve(shellDir(cwd) ?? process.cwd(), path);
          if (seen.has(abs)) continue;
          seen.add(abs);
          const lane = laneOf(abs);
          if (lane && laneDeny(token, lane)) process.exit(2);
        }
        // ADR 0071: what the text does not show (the paths after a cd, which is not followed, a target behind an expansion
        // or a substitution, a quoted path with spaces) passes with a warning only while no other live session holds
        // another lane. A quote may come before the cd: sh -c 'cd x; rm y'.
        if (/(^|[;&|(\s"'])(cd|pushd)([ \t]|$)/.test(cmd)) unread.push("cd_mutator");
        if (/>{1,2}[ \t]*["']?[$`]/.test(cmd)) unread.push("redirect_variable");
        // KJC-BUG-0140: pares de comillas REALES, no regex sobre el texto —
        // la comilla de CIERRE de un string + un redirect literal + la de
        // apertura del siguiente creaban la ilusion de ruta con espacios y
        // denegaban el flujo estandar commit -m "..." > log && echo "ok".
        // Se recorre alternando estado (doctrina del parseCommand del motor):
        // solo el CONTENIDO realmente entrecomillado con slash y espacio
        // cuenta — incluidas comillas a mitad de token (scp host:"/a b/x")
        // y la comilla sin cerrar (no verificable).
        // ...y por TOKEN completo, no por span: spans adyacentes concatenan
        // ("dir with"" spaces/file" es UNA ruta) — catch de codex.
        const quotedPathWithSpaces = (s) => {
          // Un backslash pegado a comilla o blanco (comilla escapada,
          // espacio escapado) altera donde CIERRA el string o esconde
          // espacios: opaco => no legible (doctrina del motor) — catch de codex.
          // Caracteres construidos con fromCharCode: CERO escaping en este
          // template — fuente y artefacto identicos, nada que malinterpretar
          // (el doble-escaping confundio cuatro reviews; solomon desestimo
          // la primera y las demas se volvieron ilegibles igual).
          // El punto escapado de un sed y similares siguen libres.
          const BS = String.fromCharCode(92);
          const TAB = String.fromCharCode(9);
          const NL = String.fromCharCode(10);
          for (let i = s.indexOf(BS); i !== -1; i = s.indexOf(BS, i + 1)) {
            const n = s[i + 1] || "";
            if (n === '"' || n === "'" || n === " " || n === TAB) return true;
          }
          let q = null;
          let tok = "";
          let hadQuote = false;
          const flush = () => {
            const bad = hadQuote && tok.includes("/") && tok.includes(" ");
            tok = "";
            hadQuote = false;
            return bad;
          };
          for (const ch of s) {
            if (q) {
              if (ch === q) q = null;
              else tok += ch;
              continue;
            }
            if (ch === '"' || ch === "'") {
              q = ch;
              hadQuote = true;
              continue;
            }
            if (ch === " " || ch === TAB || ch === NL || ch === ";" || ch === "|" || ch === "&" || ch === "<" || ch === ">" || ch === "(" || ch === ")") {
              if (flush()) return true;
              continue;
            }
            tok += ch;
          }
          if (q !== null) return true; // comilla sin cerrar: no verificable
          return flush();
        };
        // KJC-BUG-0243: inert quoted text is not a substitution, and the prose value
        // of a text option (--title, -m...) is not a path.
        if (/\$\(|`/.test(stripInertQuotes(cmd)) || quotedPathWithSpaces(stripTextOptionValues(cmd))) unread.push("command_substitution");
        // An expansion counts as read only in pure assignments and the toolchain's own runners: their arguments are data.
        const SAFE_EXP_SEG = /^([A-Za-z_][A-Za-z0-9_]*=[^ \t]*[ \t]*)*((npm|pnpm|yarn|vitest|jest|kj|gh|echo|printf|true|test)\b|git[ \t](?![^\n]*(-C[ \t]|--git-dir|--work-tree)))[^;|&\n]*$|^[A-Za-z_][A-Za-z0-9_]*=[^;|&\n]*$/;
        const segs = cmd.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
        if (!segs.every((s) => !/[$]/.test(s) || SAFE_EXP_SEG.test(s))) unread.push("shell_expansion_tool");
        if (unread.length > 0) denyUnread();
      }
      }
    }
    // KJC-BUG-0237 (#1886): the repo is written through Edit/Write only, the path every gate
    // guards. After the lane guard, whose message is the precise one for another lane.
    // KJC-TSK-1114: gates run at commit now; what only this guard kept, the governance
    // files, the host sandbox denies where it covers them.
    if (tool === "Bash" && !sandboxCovers(ROOT, ["kj.config.yml", ".ragignore", VERDICT_STORE])) {
      let moved = false; // after cd/pushd/popd, a relative target cannot be placed: fail-closed
      // $( ) and backticks run even inside double quotes: their bodies, read from the raw text, are commands too.
      const raw = String(input.command || "");
      const subs = [...[...raw.matchAll(/[$][(]([^()]*)[)]/g)].map((m) => m[1]), ...raw.split(String.fromCharCode(96)).filter((_, k) => k % 2 === 1)];
      const fed = stdinScripts(raw); // HU-5430: an interpreter's stdin script is judged in its own segment, after any cd before it
      for (const words of [...shellSegments(raw), ...subs.flatMap((s) => shellSegments(s))]) {
        if (["cd", "pushd", "popd"].includes(words[0])) moved = true;
        const inRepo = shellWrites(words, fed).filter((t) => writesRepo(t, ROOT, shellDir(cwd) ?? ROOT) || (moved && !t.startsWith("/")));
        if (inRepo.length === 0) continue;
        console.error(t("bash_write_repo", lang, { files: inRepo.slice(0, 3).join(", ") }) + doc("bash-write"));
        process.exit(2);
      }
    }
    // KJC-TSK-0734 (PL-B): con .karajan/policy.yml presente, la evaluacion
    // la hace el MOTOR via kj policy eval --strict (exit 2 = deny, contrato
    // PL-A); los defaults del supervisor viven en el motor y el check
    // PROTECTED inline de arriba queda como red fail-closed si kj falta.
    // Fail CLOSED por defecto (catches de codex; doctrina KJC-BUG-0095: un
    // gate no se cae en silencio): solo exit 0 permite. kj inejecutable =
    // deny duro (el remedio es restaurar kj); cualquier otro fallo de
    // evaluacion = deny sin escape (ADR 0015): un typo de YAML lo corrige el
    // usuario fuera de la sesion.
    if ((EDIT_TOOLS.includes(tool) || tool === "Bash") && existsSync(resolve(ROOT, ".karajan", "policy.yml"))) {
      // PL-C: el rol que ACTÚA (KJ_POLICY_ROLE, sembrado por los runners de
      // kj run en los subprocesos) — el anfitrión-brain evalúa como coder.
      const actorRole = process.env.KJ_POLICY_ROLE || "coder";
      const pres = runKj(["policy", "eval", "--strict", "--role", actorRole, "--tool", tool, "--input", JSON.stringify(input)], { cwd: ROOT, encoding: "utf8" });
      if (pres.error || pres.status === null) {
        console.error(t("policy_no_kj", lang) + doc("policy"));
        process.exit(2);
      }
      if (pres.status === 2) {
        let v = null;
        try { v = JSON.parse(String(pres.stdout || "").trim().split("\n").pop()); } catch { /* mensaje generico */ }
        const secure = !!(v && v.class === "security");
        // ADR 0015 (KJC-TSK-0932): no escape; a rule that misfires is fixed by PR.
        const denied = { rule: (v && v.rule_id) || "policy", reason: (v && v.reason) || t("policy_deny_reason", lang) };
        console.error(t(secure ? "policy_deny_security" : "policy_deny", lang, denied) + doc("policy"));
        process.exit(2);
      } else if (pres.status !== 0) {
        // KJC-BUG-0207: un kj que NO ARRANCA no es una violacion de policy. Con
        // kj linkado al arbol, un error de sintaxis transitorio en src/ dejaba
        // la sesion sin Edit, sin Write y sin Bash, o sea sin las herramientas
        // para arreglar el fichero, y el remedio que sugeria (kj policy check)
        // tampoco arrancaba. Se avisa fuerte y se deja pasar: el resto de este
        // guard sigue vigente, que es lo que protege el metodo.
        // Abrir el gate entero seria un bypass a la carta (romper un modulo y
        // seguir sin policy), catch de la review. Se permite EXACTAMENTE una
        // cosa: editar el fichero que rompe kj. Lo demas sigue denegado.
        const { broken, at, brokenFile } = kjBrokenBy(pres.stderr);
        if (broken) {
          const target = input.file_path || input.notebook_path || "";
          const repairing = EDIT_TOOLS.includes(tool) && brokenFile && target && resolve(String(target)) === resolve(brokenFile);
          const where = at ? t("kj_broken_at", lang, { at }) : "";
          if (repairing) console.error(t("kj_broken_repair", lang, { error: broken[0], where }) + doc("policy"));
          else {
            console.error(t("kj_broken", lang, { error: broken[0], where, file: brokenFile || t("kj_broken_file", lang) }) + doc("policy"));
            process.exit(2);
          }
        } else {
          console.error(t("policy_eval_failed", lang, { status: pres.status }) + doc("policy"));
          process.exit(2);
        }
      }
    }
    if (EDIT_TOOLS.includes(tool)) {
      // STW-C (KJC-TSK-0791): the sweep's verdict has consequence where work
      // STARTS. Inform ALWAYS, once per session and impossible to miss; BLOCK
      // almost never — only security and persistent red main, and only when
      // the project adopted it (method_gates.steward: block). Unknown is never
      // treated as broken: nothing is asserted that is not known. No report =
      // the project does not use the Steward yet — silence, adoption is explicit.
      try {
        const rep = JSON.parse(readFileSync(join(ROOT, ".karajan", "steward", "report.json"), "utf8"));
        const bad = (rep.invariants || []).filter((r) => r.verdict === "broken");
        const stale = (rep.invariants || []).filter((r) => r.verdict === "unknown");
        if (bad.length || stale.length) {
          const hard = bad.filter((r) => r.id === "vulnerable-deps" || r.id === "main-ci");
          let blockOn = false;
          try { blockOn = /steward:\s*["']?block/.test(readFileSync(join(ROOT, ".karajan", "kj.config.yml"), "utf8")); } catch { /* no config — no block */ }
          if (hard.length && blockOn) {
            const items = hard.map((r) => "- " + r.id + ": " + (r.evidence || "") + " -> " + (r.remedy || r.renew || "kj steward sweep")).join(String.fromCharCode(10));
            console.error(t("steward_block", lang, { sweptAt: rep.sweptAt, items }) + doc("steward"));
            process.exit(2);
          }
          const st = load();
          const s = session(st, sid);
          if (!s.steward_informed) {
            s.steward_informed = true;
            save(st);
            const lines = [...bad.map((r) => "ROTO " + r.id + ": " + (r.remedy || r.evidence || "")), ...stale.map((r) => "desconocido " + r.id + " (no se afirma lo que no se sabe) — refresca: " + (r.renew || "kj steward sweep"))];
            out.systemMessage = "kj steward (barrido " + rep.sweptAt + "): " + lines.join(" | ") + " — detalle: .karajan/steward/report.md";
          }
        }
      } catch { /* no report or unreadable — the Steward is not adopted here */ }
      const file = input.file_path || input.notebook_path;
      // ADR 0034: the card, the branch and the RAG of the lane the write lands in.
      const top = file ? laneFor(file) : laneTop();
      const rel = file ? relative(top, String(file)).replaceAll("\\", "/") : "";
      // KJC-BUG-0279 (#1981): outside the repository there is no source to govern.
      if (rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/") && CODE.test(rel) && !TESTS.test(rel)) {
        const branch = branchOf(top);
        const why = !branch ? null : BASE_BRANCHES.has(branch) ? "base" : !CARD.test(branch) ? "nocard" : null;
        // ADR 0015 (KJC-TSK-0925): no escape. Without a card there is no work.
        if (why) {
          console.error(t(why === "base" ? "card_first_base" : "card_first_nocard", lang, { branch }) + doc("card-first"));
          process.exit(2);
        }
        // HU-3533 (KJC-TSK-1445): a card planned with a tier is written by kj code, in a clean
        // context and on the model of its tier, as kj run did. The orchestrating agent is stopped
        // once per card before it writes that code itself; a second try passes and is recorded.
        // kj code's own coder (KJ_POLICY_ROLE) is never stopped; kj not answering stops nothing.
        const card = branch && !process.env.KJ_POLICY_ROLE ? cardOf(branch) : null;
        if (card) {
          const ds = load();
          const dl = (session(ds, sid).delegate ||= {});
          if (!dl[card]) {
            const asked = runKj(["hu", "tier", card, "--json"], { cwd: top, encoding: "utf8" });
            const line = String(asked.stdout || "").trim().split(String.fromCharCode(10)).reverse().find((l) => l.startsWith("{"));
            let tier = null;
            try { tier = asked.status === 0 && line ? JSON.parse(line).tier ?? null : null; } catch { /* no answer: no tier */ }
            dl[card] = { tier, told: Boolean(tier), at: Date.now(), ...(asked.status === 0 ? {} : { unknown: true }) };
            save(ds);
            if (tier) {
              console.error(t("delegate", lang, { card, tier }) + doc("delegate"));
              process.exit(2);
            }
          } else if (dl[card].told && !dl[card].insisted) {
            dl[card].insisted = Date.now();
            save(ds);
          }
        }
        // KJC-TSK-0848 (ADR 0010, RAG-B): the RAG must have answered about this
        // zone before the session touches it. Covered = the session ledger
        // (RAG-A) holds this file or a sibling of its directory; a NEW file only
        // needs the session to have consulted at all. Same file set as card-first.
        const rs = load().sessions?.[sid] || {};
        const hits = rs.rag_hits || [];
        const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
        // KJC-BUG-0210: nuevo no es "no existe en disco". En cuanto la sesion
        // lo crea, la siguiente edicion exigia una respuesta del RAG sobre un
        // fichero que el indice NO puede tener. El hecho comprobable: un
        // fichero que git no conoce no ha podido indexarse.
        // Solo se pregunta a git en el camino lento, cuando el gate iba a
        // denegar: exit 1 = git responde que no lo conoce; cualquier otro
        // resultado se comporta como hasta ahora y bloquea.
        const fresh = () => !existsSync(String(file)) || spawnSync("git", ["-C", top, "ls-files", "--error-unmatch", "--", rel], { encoding: "utf8" }).status === 1;
        // A path outside this tree is another lane's business (the lane guard
        // above rules on it) and the ledger only holds in-repo paths.
        // KJC-BUG-0190: with nothing indexed, no query can cover anything —
        // the gate asks for kj rag index instead of denying the impossible.
        // KJC-BUG-0308: a barrel only re-exports its folder, so the RAG answers with
        // what it re-exports and never with the barrel: a hit in its own subtree covers it.
        const BARRELS = ["index.js", "index.ts", "index.mjs", "index.cjs", "index.jsx", "index.tsx", "__init__.py", "mod.rs"];
        const barrelCovered = dirOf(rel) !== "" && BARRELS.includes(rel.slice(rel.lastIndexOf("/") + 1)) && hits.some((h) => h.startsWith(dirOf(rel) + "/"));
        const covered = rel.startsWith("..") || hits.includes(rel) || hits.some((h) => dirOf(h) === dirOf(rel)) || barrelCovered || ((rs.rag_queries || []).length > 0 && fresh()) || rs.rag_index_empty === true;
        // ADR 0015 (KJC-TSK-0925): no escape. The cases it covered (new file, empty
        // index, not indexable) are decided by the gate itself.
        if (!covered) {
          {
            // KJC-BUG-0216 (issue #1807): un .astro, un .php o cualquier fichero
            // sin adapter NO puede estar en el indice, asi que exigir una
            // respuesta del RAG sobre el es pedir lo imposible, y empujaba a
            // dejar el escape puesto para siempre. La exencion es SOLO
            // esa: un indice vacio o por detras si tiene arreglo (kj rag index)
            // y sigue bloqueando, porque si no el gate desapareceria en
            // cualquier proyecto sin indexar. Nada legible = se bloquea.
            const cov = runKj(["rag", "covers", rel, "--json"], { cwd: top, encoding: "utf8" });
            let blind = null;
            let absent = null;
            try {
              const c = JSON.parse(String(cov.stdout || ""));
              if (c.state === "not-indexable") blind = c.reason;
              // KJC-TSK-0891: si el indice no tiene el fichero, consultar no puede
              // devolverlo; el remedio es indexarlo, y se nombra.
              if (c.state === "stale" || c.state === "index-empty") absent = c.reason;
            } catch { blind = null; }
            if (blind) {
              console.error(t("rag_blind", lang, { why: blind }) + doc("rag-first"));
            } else if (absent) {
              // KJC-BUG-0602: this hook runs outside the host sandbox, where the agent's Bash cannot
              // reach the embedder, so the gate indexes the file itself. The query is still asked for.
              const idx = runKj(["rag", "index", "--file", rel], { cwd: top, encoding: "utf8", timeout: 45000 });
              // An index run can end 0 with every embedding failed: only the index itself says it holds the file.
              const held = idx.status === 0 && runKj(["rag", "covers", rel, "--json"], { cwd: top, encoding: "utf8" }).status === 0;
              if (held) {
                console.error(t("rag_indexed", lang, { file: rel }) + doc("rag-first"));
              } else {
                const why = String(idx.stderr || idx.stdout || idx.error?.message || "").trim().split("\n").findLast(Boolean) || t("rag_kj_silent", lang);
                console.error(t("rag_index_failed", lang, { file: rel, why }) + doc("rag-first"));
              }
              process.exit(2);
            } else {
              // KJC-BUG-0293 (#1996): hits that fell outside the tree are named, so the
              // person learns the index was built from another path instead of querying again.
              const dropped = rs.rag_dropped;
              const outside = dropped?.count
                ? t("rag_outside", lang, { count: dropped.count, root: dropped.root, sample: (dropped.sample || []).join(", ") })
                : "";
              console.error(t("rag_unanswered", lang, { file: rel, outside }) + doc("rag-first"));
              process.exit(2);
            }
          }
        }
        // KJC-TSK-1887 (ADR 0073): the first code edit of a session takes the branch's card
        // (kj hu take), once per card; a card kj cannot take stops the edit, nothing recorded.
        // It runs last: once every other pre-edit gate of this block has passed.
        if (card) {
          const ts = load();
          const taken = (session(ts, sid).taken ||= {});
          if (!taken[card]) {
            const took = runKj(["hu", "take", card, "--json"], { cwd: top, encoding: "utf8" });
            const lines = (s) => String(s || "").trim().split(String.fromCharCode(10));
            // KJC-BUG-0207: a kj broken by the very file being edited lets that repair through,
            // card not recorded: the next edit, with kj repaired, takes it.
            const { broken, at, brokenFile } = took.status === 0 ? {} : kjBrokenBy(took.stderr);
            const target = input.file_path || input.notebook_path || "";
            const repairing = !!(broken && brokenFile && target && resolve(String(target)) === resolve(brokenFile));
            if (repairing) {
              console.error(t("kj_broken_repair", lang, { error: broken[0], where: at ? t("kj_broken_at", lang, { at }) : "" }) + doc("policy"));
            } else if (took.status !== 0) {
              const last = (s) => lines(s).map((l) => l.trim()).findLast(Boolean);
              const reason = last(took.stderr) || last(took.stdout) || "kj did not answer";
              console.error(t("card_take", lang, { card, reason }) + doc("card-first"));
              process.exit(2);
            } else {
              taken[card] = Date.now();
              const line = lines(took.stdout).reverse().find((l) => l.startsWith("{"));
              let out = {};
              try { out = (line ? JSON.parse(line) : null) ?? {}; } catch { /* no JSON: no replica */ }
              const { replica, replicaRef, replicaMcp } = out;
              // KJC-TSK-1888 (ADR 0073): the replica stays pending until its board's MCP moves it.
              if (typeof replicaRef === "string" && replicaRef.trim()) {
                const s = session(ts, sid);
                s.replica_pending ??= {};
                s.replica_pending[replicaRef] = { hu: card, order: replica, mcp: typeof replicaMcp === "string" ? replicaMcp : null };
              }
              save(ts);
              if (typeof replica === "string" && replica.trim()) addContext(replica);
            }
          }
        }
      }
    }
    if (tool === "Bash") {
      const cmd = String(input.command || "");
      // KJC-TSK-0765 board-sync: a merge leaves its card PENDING in the tracker
      // and nothing advances (commit, new PR, another merge; push and the end of
      // the turn go through violations()) until the card is moved. The board is
      // true at all times or the method stops — never a rule in the agent's memory.
      // ENF-B (KJC-TSK-0854): el review es obligatorio, no una sugerencia. Una
      // bandera no puede apagar el gate de commit, y mover core.hooksPath lo
      // apaga entero. El --no-verify que kj harden --commit usa por dentro no
      // pasa por aqui: no es una tool call. Escape humano, sellado como el resto.
      // KJC-BUG-0286 (#1982): judged on the git commit SEGMENT alone, read by the
      // shell reader: a "commit" inside a grep pattern piped after git show, or
      // the -n of a grep in the same pipeline, is not a skipped hook.
      const commitSegments = shellSegments(cmd).map((ws) => ws.map((w) => w.slice(w.lastIndexOf("/") + 1))).filter((ws) => inOrder(["git", "commit"], ws));
      // git acepta abreviaturas no ambiguas de las opciones largas, asi que
      // --no-ver salta el hook igual que --no-verify (catch de la review).
      const shortWithN = (w) => w.length > 1 && w[0] === "-" && w[1] !== "-" && w.includes("n");
      const skipsVerify = (w) => shortWithN(w) || (w.length >= 5 && "--no-verify".startsWith(w));
      // Mover core.hooksPath apaga TODOS los hooks. git tiene varias puertas
      // para lo mismo (config, -c, --config-env, GIT_CONFIG_KEY_n) y no
      // distingue mayusculas en la llave, asi que lo que se vigila es la LLAVE
      // en cualquier posicion (dos catches de la review). Leerla no hace nada.
      // Nombrar la llave basta para denegar: exceptuar las lecturas invitaba a
      // colar una detras del cambio (git config core.hooksPath /x; cat algo),
      // catch de la review. Leerla tiene remedio barato, perderla no.
      // Se busca la llave DENTRO del token y no solo al principio: las formas
      // de inyeccion la empotran (GIT_CONFIG_KEY_0=core.hooksPath,
      // --config-env=core.hooksPath=VAR) y una propiedad de seguridad no puede
      // depender de como parta las palabras el separador (catch de la review).
      const movesHooks = cmd.toLowerCase().includes("core.hookspath");
      if (commitSegments.some((ws) => ws.some(skipsVerify)) || movesHooks) {
        // ADR 0015 (KJC-TSK-0926): no escape. A broken hook is fixed; skipping it,
        // if it ever must happen, is the user's act in their own terminal.
        console.error(t("commit_no_flag", lang) + doc("escapes"));
        process.exit(2);
      }
      // KJC-BUG-0455 (#2933): the verdict of the staged diff, checked HERE as well as in
      // the pre-commit hook: a repo whose hook does not run the gate, or a review piped into
      // tail that hid its failure, let a commit through with no verdict at all.
      const plan = commitStaging(cmd);
      if (plan.commits) {
        const verdict = stagedVerdict(plan.dir ? resolve(cwd || ROOT, plan.dir) : (cwd || ROOT));
        if (verdict.gate && plan.stages) {
          console.error(t("stage_commit_together", lang) + doc("commit-verdict"));
          process.exit(2);
        }
        // Only an approved verdict passes, or nothing staged (a merge: git itself decides).
        if (verdict.gate && verdict.state !== "approved" && verdict.state !== "empty") {
          const why = { rejected: "el review de este diff fue RECHAZADO por " + (verdict.reviewer || "el reviewer") + " — corrige y vuelve a pasar kj review --staged", unknown: "git no pudo leer el diff stageado, asi que el veredicto no se puede comprobar" }[verdict.state] || "no hay veredicto para el diff stageado — pasa kj review --staged (solo, sin tuberias que oculten si falla)";
          console.error(t("commit_no_verdict", lang, { why }) + doc("commit-verdict"));
          process.exit(2);
        }
      }
      // KJC-BUG-0296 (#1989): the staged set is reviewed by name. A blanket
      // git add -A / git add . / git add -u put a Claude scheduler lock into
      // main; and the agent's runtime files (the .claude locks, .kj/, the local
      // identity, the Sentinel state, the harness) are never staged at all.
      // (No backticks in this template: they would end the string.)
      const RUNTIME = /^(\.\/)?(\.claude\/[^/]*\.lock|\.kj\/|\.karajan\/identity\.local\.yml|\.karajan\/harness\/sentinel-state\.json)/;
      for (const ws of shellSegments(cmd)) {
        const gi = ws.findIndex((x) => x.slice(x.lastIndexOf("/") + 1) === "git");
        if (gi < 0) continue;
        // git's own options come before the verb: -C <dir>, -c k=v, --git-dir=…
        let vi = gi + 1;
        while (vi < ws.length && ws[vi].startsWith("-")) vi += ws[vi] === "-C" || ws[vi] === "-c" ? 2 : 1;
        if (ws[vi] !== "add") continue;
        const args = ws.slice(vi + 1);
        // The pathspec: after "--" if present, else every non-option word. "." is
        // the whole tree whichever way it is written; -A/-u with no pathspec too.
        const dash = args.indexOf("--");
        const spec = dash >= 0 ? args.slice(dash + 1) : args.filter((a) => !a.startsWith("-"));
        const whole = spec.some((a) => a === "." || a === "./");
        const blanket = whole || (args.some((a) => a === "-A" || a === "--all" || a === "-u" || a === "--update") && spec.length === 0);
        if (blanket) {
          console.error(t("git_add_all", lang) + doc("commit-gate"));
          process.exit(2);
        }
        // Directories too: .kj is runtime whole; .claude and .karajan hold the
        // contract, so only a forced add (-f, past the ignore) reaches their locks.
        const force = args.some((a) => a === "-f" || a === "--force");
        const runtime = spec.find((a) => RUNTIME.test(a) || /^(\.\/)?\.kj\/?$/.test(a) || (force && /^(\.\/)?(\.claude|\.karajan)\/?$/.test(a)));
        if (runtime) {
          console.error(t("runtime_file", lang, { runtime }) + doc("commit-gate"));
          process.exit(2);
        }
      }
      const MERGE = /\bgh\s+pr\s+merge(\s+(\d+))?/;
      // KJC-TSK-1089: git push is not read any more; pending moves still stop the turn (stop gate).
      const ADVANCE = /\bgit\s+commit\b|\bgh\s+pr\s+create\b/;
      const mergeM = cmd.match(MERGE);
      const pend = pendingMoves(load().sessions?.[sid]);
      if (pend.length > 0 && (mergeM || ADVANCE.test(cmd))) {
        // KJC-BUG-0198: una card partida en varias PRs no puede quedar bloqueada
        // por su primera mitad (boardGate, en la lib).
        const { blocking, carried, reason, notCards = [] } = boardGate(sid, pend);
        for (const n of notCards) console.error("karajan sentinel: board-sync: " + n.card + " " + n.why);
        for (const c of carried) console.error(t("board_sync_carried", lang, { card: c.card, why: c.why }));
        // ADR 0015 (KJC-TSK-0925): no escape; an epic and a card split across PRs
        // are already decided above (KJC-BUG-0230, 0198).
        // KJC-BUG-0363: when kj could not check, its reason travels with the block.
        if (blocking.length > 0) {
          const pending = blocking.map((p) => "- " + pendingText(p)).join("\n") + (reason ? "\n(" + reason + ")" : "");
          console.error(t("board_sync_block", lang, { pending }) + doc("board-sync"));
          process.exit(2);
        }
      }
      // KJC-TSK-1888 (ADR 0073): a taken card's replica is In Progress on its board before commit or PR.
      const replicas = Object.entries(load().sessions?.[sid]?.replica_pending || {});
      const opensPr = () => shellSegments(cmd).some((ws) => inOrder(["gh", "pr", "create"], ws.map((w) => w.slice(w.lastIndexOf("/") + 1))));
      if (replicas.length > 0 && (plan.commits || opensPr())) {
        const seen = (p) => (p?.seen ? t("replica_seen", lang, { status: p.seen }) : "");
        const pending = replicas.map(([ref, p]) => "- " + ref + (p?.order ? ": " + p.order : "") + seen(p)).join("\n");
        console.error(t("replica_pending", lang, { pending }) + doc("board-sync"));
        process.exit(2);
      }
      // KJC-BUG-0494: no merge while the PR's CI runs or is red; kj reads the checks. kj also
      // reads `gh pr \<newline>merge` or `g\h` as the shell runs them, so it decides on any "merge".
      if (/merge/.test(cmd)) {
        // Fails closed: a merge kj could not check is a merge nobody checked.
        const g = runKj(["merge-gate", "--for-command", cmd], { cwd: ROOT, encoding: "utf8" });
        if (g.error || g.status !== 0) {
          const why = g.error ? "kj merge-gate no pudo ejecutarse (" + g.error.message + ")" : (g.stderr || "").trim().replace(/^merge-gate: /, "") || "kj merge-gate salió con " + g.status;
          console.error(t("merge_blocked", lang, { why }) + doc("merge"));
          process.exit(2);
        }
      }
      // (the pending entry itself is recorded by the PostToolUse hook, only once
      // gh confirms "merged pull request #N" — a failed merge never blocks)
      // CLM-C (KJC-TSK-0803): a PR body outlives the turn — an invented figure
      // there misleads every future reader. When the command writes one from a
      // file, kj crosses ITS data against this turn's outputs; the hook carries
      // no policy (kj reads method_gates.claims; off = this check does not exist).
      // KJC-BUG-0245: the path is read by the shell reader, so "pr.md;" is "pr.md".
      const body = /\bgh\s+pr\s+(?:create|edit)\b/.test(cmd) ? optionValues(cmd, ["--body-file"])[0] : undefined;
      if (body && transcript) {
        const g = runKj(["claims", "gate", "--transcript", transcript, "--file", body], { cwd: ROOT, encoding: "utf8" });
        if (!g.error && g.status === 2) {
          console.error(t("claims_refuted", lang, { detail: (g.stderr || "").trim(), transcript, body }) + doc("claims"));
          process.exit(2);
        }
      }
      if (isPublish(cmd)) {
        // ADR 0015 (KJC-TSK-0932): no escape — KJC-BUG-0204 and 0259 keep the
        // check from blocking its own fix.
        // KJC-BUG-0204: el check se evalua PARA este comando. Un item que
        // declara remedied_by no bloquea el comando que lo repara (desplegar
        // la landing era justo lo que el check pedia); publicar no se exime.
        const res = runKj(["release", "check", "--json", "--for-command", cmd], { cwd: ROOT, encoding: "utf8" });
        // KJC-BUG-0501: fails closed like the merge gate; a publish kj could not check is unchecked.
        if (res.error || res.status === null) {
          console.error(t("release_no_answer", lang, { why: res.error?.message || t("release_signal", lang, { signal: res.signal }) }) + doc("release"));
          process.exit(2);
        }
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch { /* raw output */ }
        const lifted = (parsed && parsed.lifted) || [];
        if (res.status === 0 && lifted.length > 0) {
          // En voz alta: una exencion que nadie ve no se distingue de un gate que no mira.
          console.error(t("release_lifted", lang, { lifted: lifted.join(", ") }) + doc("release"));
          process.exit(0);
        }
        if (res.status !== 0) {
          let items = "";
          try { items = (parsed.checks || []).filter((c) => !c.ok && c.lifted !== true).map((c) => "\n- " + c.name + ": " + c.detail).join(""); } catch { /* raw output */ }
          console.error(t("release_red", lang, { items: items || "\n- " + t("release_red_hint", lang) }) + doc("release"));
          process.exit(2);
        }
      }
      // KJC-TSK-1089 (ADR 0015): git push is no longer read here. The base branch is
      // protected (required checks), the card and the tests are judged at commit
      // (kj review), and pending card moves keep the turn from ending (stop gate).
    }
  } catch (err) {
    // KJC-BUG-0501: one gate that throws must not wave the later ones past. A tool that
    // changes something (Bash, an edit) stops; reading tools go on, nothing to protect.
    let tool = null;
    try { tool = JSON.parse(raw).tool_name; } catch { /* the host's payload is unreadable */ }
    if (tool === "Bash" || EDIT_TOOLS.includes(tool)) {
      console.error(t("fail_closed", lang, { error: err?.message || err }) + doc("fail-closed"));
      process.exit(2);
    }
  }
  process.exit(0);
});
