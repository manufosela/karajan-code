/**
 * Gate trackability (KJC-TSK-0646) — a `.karajan/` dir-exclude in
 * .gitignore silently keeps the v4 contract (review-gate marker, hooks)
 * out of git: git cannot re-include children of an excluded DIRECTORY.
 * Reproduced three times in the field before this existed.
 *
 * `kj review --install-gate` calls this: when the exact `.karajan/`
 * (or `.karajan/*`) exclude is present, it is rewritten to the
 * star-pattern with re-includes for the contract, keeping everything
 * else in the file byte-identical. No mention of .karajan → no-op.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { runCommand } from "../utils/process.js";

// KJC-BUG-0525 (#3622): a repo may re-include the harness dir to version its guards,
// which overrides the info/exclude entry. The state kj writes there per session (Sentinel
// state, beats, activity, traces, denials) is all .json/.jsonl, while the sealed guards
// are .mjs: ignored by extension, a new state file needs no new line.
const HARNESS_STATE = [".karajan/harness/*.json", ".karajan/harness/*.jsonl"];

// KJC-BUG-0123 (issue #1268): exported as the SINGLE source of truth — kj
// init and the orchestrator's autoInit write this same block instead of a
// bare `.karajan/` exclude (which git cannot re-include children of).
export const CONTRACT_BLOCK = [
  // KJC-BUG-0296 (#1989): the host agent's runtime locks never travel.
  ".claude/*.lock",
  ".karajan/*",
  "# …except the v4 environment contract, which the whole team inherits:",
  "!.karajan/review-gate",
  "!.karajan/hooks/",
  ".karajan/hooks/*",
  "!.karajan/hooks/pre-commit",
  "!.karajan/hooks/commit-msg",
  "!.karajan/hooks/pre-push",
  "!.karajan/hooks/post-merge",
  "!.karajan/hooks/prepare-commit-msg",
  "!.karajan/adrs/",
  // ADR 0009 (KJC-BUG-0161): la procedencia del supervisor VIAJA con el
  // repo — es lo que CI verifica. Cazado en el primer harden --commit real.
  "!.karajan/supervisor-provenance.json",
  // KJC-BUG-0269: the policy is what CI evaluates; its anchor and the signers
  // roll are what CI verifies. Ignored, a new project ran every clone with none.
  "!.karajan/policy.yml",
  "!.karajan/policy-anchor.json",
  "!.karajan/supervisor-signers.json",
  // ADR 0016 (KJC-TSK-0947): the rules of the MD files compiled into gates are
  // governance the whole team inherits, like the hooks.
  "!.karajan/rules.yml",
  // KJC-TSK-0995 (HUM-D, ADR 0018): the security level, signed when lowered, is the team's.
  "!.karajan/security-level.json",
  // KJC-TSK-1163 (ADR 0025): which HU Board the repo uses; the team shares it.
  "!.karajan/board.yml",
  // ADR 0032 (KJC-TSK-1231): the team's own state, as the board: the rules the roles
  // apply and atril's config with its lockfile. Shared plans travel in .karajan-shared/.
  "!.karajan/coder-rules.md",
  "!.karajan/review-rules.md",
  "!.karajan/atril.json",
  "!.karajan/atril.lock.json",
  // KJC-BUG-0525: after the re-includes, so the harness state stays out of git.
  ...HARNESS_STATE,
];

/** HU-6430: whether the contract shares a .karajan path with the team: its lines read as git does, the last match wins. */
export function sharedByContract(file) {
  const matches = (pattern) => (/\/\*?$/.test(pattern) ? file.startsWith(pattern.replace(/\*$/, "")) : file === pattern);
  return CONTRACT_BLOCK.findLast((line) => matches(line.replace(/^!/, "")))?.startsWith("!") ?? false;
}

// The parts of an ignore pattern as git splits it: a slash separates them, an escaped one too.
const PATTERN_PARTS = /(?:[^\\/]|\\[^/])+/g;

/** The whole name a part of an ignore pattern gives, its escaped characters read as git does (`\.` is a dot, `\*` an asterisk), or null when it has a wildcard, which names no file. */
function wholeName(part) {
  const wildcard = /[*?[]/.test(part.replaceAll(/\\./g, ""));
  return wildcard ? null : part.replaceAll(/\\(.)/g, "$1");
}

/**
 * HU-6430: whether an ignore rule, as `git check-ignore -v` names it (its file and its pattern), is one the repository's own .gitignore has to
 * share a file or a folder of .karajan by its whole name, escaped or not. One for all of it (`!.karajan/*`), for a kind of file (`!*.md`, in .karajan/.gitignore too)
 * or for any folder says nothing of a piece of kj's state it does not know, and a RETIRED one is an earlier kj's, not the repository's.
 */
export function sharedByRule(source, pattern) {
  const own = path.basename(source) === ".gitignore" && !path.isAbsolute(source); // never the clone's info/exclude nor the person's global file
  if (!own || !pattern.startsWith("!") || RETIRED.has(pattern)) return false;
  const named = pattern.slice(1).match(PATTERN_PARTS) ?? [];
  const names = [...path.posix.dirname(source).split("/"), ...named.map((part) => wholeName(part))]; // the folder of the rule's file is a path, never a pattern
  const root = names.indexOf(".karajan");
  return root >= 0 && names.slice(root + 1).some(Boolean);
}

/**
 * KJC-BUG-0123: append the canonical contract block to .gitignore when the
 * file has no `.karajan` mention at all (fresh projects — `kj init` path).
 * Files that already mention .karajan are left to ensureGateTrackable,
 * which rewrites legacy root excludes without touching anything else.
 */
export async function ensureContractBlockPresent(projectDir) {
  const file = path.join(projectDir, ".gitignore");
  let text = "";
  try { text = (await fs.readFile(file, "utf8")) || ""; } catch { /* no .gitignore yet */ }
  if (text.includes(".karajan")) return { changed: false };
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  await fs.writeFile(file, `${text}${sep}# Karajan environment (verdicts stay local; the contract is tracked)\n${CONTRACT_BLOCK.join("\n")}\n`);
  return { changed: true };
}

/**
 * KJC-BUG-0213 (issue #1734): lo que kj deja en el repo durante una ejecucion
 * es suyo y es local, asi que se excluye donde no molesta a nadie:
 * `.git/info/exclude` no viaja con el repo ni aparece en el diff de otro.
 * La ruta se pregunta a git para que funcione tambien en un worktree, donde
 * `.git` es un fichero y no un directorio.
 */
export const LOCAL_ARTIFACTS = [
  ".reviews/", ".kj/", ".kj-ready.json",
  // KJC-BUG-0220: lo que kj escribe DENTRO de .karajan/ y NO viaja. Sin esto
  // se quedaba en tierra de nadie (ni versionado ni ignorado) y salia como `??`
  // en cada git status del equipo. Se enumera en vez de ignorar .karajan/
  // entero a proposito: las reglas del agente son del equipo, y esconderselas
  // seria decidir por ellos (kj.config.yml ya lo ignora .karajan/*, ADR 0077).
  // Los ficheros del supervisor viajan por su cauce sellado (ADR 0009).
  ".karajan/harness/",            // el arnes del anfitrion: cada maquina lo regenera
  ".karajan/policy-decisions.jsonl",
  ".karajan/policy-exceptions.jsonl",
  ".karajan/identity.local.yml",  // identidad por clon (ADR 0005)
  ".karajan/sentinel-state.json",
  ".karajan/rag.db",
  ".karajan/audit-history.db",
  ".karajan/update-check.json",
  ".karajan/karajan.env",
  ".karajan/agent-skills/",
  ".karajan/audits/",
  ".karajan/reviews/",
  ".karajan/steward/",
  ".karajan/plans/",
  ".karajan/notebooks/",          // HU-5699: the pair notebook is the lane's, never a commit's
];

// HU-5001: in personal mode the whole of .karajan/ is the clone's; nothing of it travels.
export const PERSONAL_EXCLUDES = [".karajan/", ...LOCAL_ARTIFACTS.filter((a) => !a.startsWith(".karajan/"))];

/**
 * The entries `text` lacks. HU-6392: and the re-includes it holds before an exclude that goes
 * earlier in the list: the last match wins, so that exclude would hide what they bring back.
 */
function pendingEntries(entries, text) {
  const lines = text.split("\n").map((l) => l.trim());
  let lastExclude = -1;
  return entries.filter((entry) => {
    const at = lines.lastIndexOf(entry);
    const reInclude = entry.startsWith("!");
    const pending = at === -1 || (reInclude && at < lastExclude);
    if (!reInclude) lastExclude = Math.max(lastExclude, pending ? lines.length : at);
    return pending;
  });
}

export async function excludeLocalArtifacts(projectDir, run = runCommand, entries = LOCAL_ARTIFACTS) {
  let file = path.join(projectDir, ".git", "info", "exclude");
  try {
    const res = await run("git", ["-C", projectDir, "rev-parse", "--git-path", "info/exclude"]);
    const out = res?.stdout?.trim();
    if (res?.exitCode === 0 && out) file = path.isAbsolute(out) ? out : path.join(projectDir, out);
  } catch { /* sin git utilizable: se intenta la ruta por defecto */ }
  let text = "";
  try { text = (await fs.readFile(file, "utf8")) || ""; } catch { /* aun no existe */ }
  const missing = pendingEntries(entries, text);
  if (missing.length === 0) return { changed: false, added: [] };
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const sep = text && !text.endsWith("\n") ? "\n" : "";
    await fs.appendFile(file, `${sep}# Karajan run artifacts (local only, never shared)\n${missing.join("\n")}\n`, "utf8");
    return { changed: true, added: missing };
  } catch {
    return { changed: false, added: [] };
  }
}

/**
 * HU-6392: a lane is cut from HEAD, so while HEAD's .gitignore does not hold what the kj block ignores
 * (the file is the person's and waits uncommitted), the block also goes to the exclude every lane shares.
 */
export async function excludeUncommittedBlock(projectDir, run = runCommand) {
  const unchanged = { changed: false, added: [] };
  try {
    // Without a repository git answers for, excludeLocalArtifacts would create half a .git.
    if ((await run("git", ["-C", projectDir, "rev-parse", "--git-dir"]))?.exitCode !== 0) return unchanged;
    const head = await run("git", ["-C", projectDir, "show", "HEAD:./.gitignore"]);
    const committed = new Set((head?.exitCode === 0 ? head.stdout : "").split("\n").map((l) => l.trim()));
    const block = CONTRACT_BLOCK.filter((l) => !l.startsWith("#"));
    if (block.every((l) => l.startsWith("!") || committed.has(l))) return unchanged;
    return await excludeLocalArtifacts(projectDir, run, block);
  } catch { return unchanged; /* git cannot run here */ }
}

const SHADOWING =new Set(["review-rules.md", "coder-rules.md"]);

const isRootExclude = (l) => {
  const t = l.trim();
  return t === ".karajan/" || t === ".karajan" || t === ".karajan/*";
};

// HU-5556 (ADR 0077): re-includes an earlier kj wrote and the contract no longer holds. Each
// goes; where no .karajan root exclude ignores its file, its own exclude takes its place.
const RETIRED = new Map([["!.karajan/kj.config.yml", ".karajan/kj.config.yml"]]);

export async function retireLines(file, text) {
  const lines = text.split("\n");
  const rooted = lines.some(isRootExclude);
  const retire = (l) => {
    const exclude = RETIRED.get(l.trim());
    if (exclude === undefined) return [l];
    if (rooted) return [];
    // Only a CRLF ending stays: a leading blank would make the exclude a literal pattern.
    return [l.endsWith("\r") ? `${exclude}\r` : exclude];
  };
  const next = lines.flatMap(retire).join("\n");
  if (next !== text) await fs.writeFile(file, next);
  return next;
}

export async function ensureGateTrackable(projectDir) {
  const file = path.join(projectDir, ".gitignore");
  let original;
  try { original = await fs.readFile(file, "utf8"); } catch { return { changed: false }; }
  const text = await retireLines(file, original);
  const retired = text !== original;

  // Already migrated only when EVERY re-include of the contract is present —
  // a partial state (e.g. a hand-written marker re-include without the hook
  // ones) must still be completed, not silently accepted.
  const reIncludes = CONTRACT_BLOCK.filter((l) => l.startsWith("!"));
  const lines = text.split("\n");
  const idx = lines.findIndex(isRootExclude);
  // ADR 0032: a bare rules line an older kj wrote after its re-include (or with none) undoes
  // it, since the last match wins: it goes. One after the root exclude but before its own
  // re-include was already overridden, so it is kept and moved ahead of the block, where it
  // stays overridden. Lines before the root exclude are never touched.
  const placed = (l, i) => {
    if (idx === -1 || i <= idx || !SHADOWING.has(l.trim())) return "keep";
    const reInclude = lines.findLastIndex((x) => x.trim() === `!.karajan/${l.trim()}`);
    return reInclude === -1 || i > reInclude ? "drop" : "move";
  };
  // KJC-BUG-0525: an older block without the harness state ignores is completed too.
  const hasState = HARNESS_STATE.every((s) => lines.some((l) => l.trim() === s));
  if (hasState && reIncludes.every((l) => text.includes(l)) && lines.every((l, i) => placed(l, i) === "keep")) return { changed: retired };
  if (idx === -1) return { changed: retired };

  // Drop EVERY .karajan root exclude (a later duplicate would override the
  // re-includes — last match wins in gitignore) and every pre-existing
  // partial contract line, then insert the canonical block once at the
  // position of the first exclude. Exactly one coherent block, idempotent.
  const partials = new Set(CONTRACT_BLOCK);
  const marker = "@@kj-contract-block@@";
  const moved = lines.filter((l, i) => placed(l, i) === "move");
  const cleaned = lines.map((l, i) => (i === idx ? marker : l))
    .filter((l, i) => l === marker || (!isRootExclude(l) && !partials.has(l.trim()) && placed(l, i) === "keep"));
  const result = cleaned.flatMap((l) => (l === marker ? [...moved, ...CONTRACT_BLOCK] : [l]));
  await fs.writeFile(file, result.join("\n"));
  return { changed: true };
}
