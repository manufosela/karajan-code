/**
 * advisory — per-artifact comparison engine for `kj harden` advisory mode
 * (KJC-TSK-0565, épica KJC-PCS-0060). For each artifact harden manages it
 * classifies the repo state: MISSING (no file nor equivalent), KJ_MANAGED (a
 * kj:managed block, up to date or outdated vN), USER_OWNED (the user's own,
 * possibly in another format) or UNREADABLE (a file that may hold it, which kj
 * cannot parse: HU-4823). Read-only; never writes or prints. The result
 * feeds `--report` (Advisory B) / `--interactive` (Advisory C). Per-type
 * improvement heuristics for USER_OWNED land in the follow-up slice (PR2).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse as parseToml, TomlError } from "smol-toml";

import { findManagedBlock } from "../utils/managed-markers.js";
import { findAlternative } from "./alternatives.js";
import { wiringState } from "./harness-hooks.js";
import { GOVERNING_WIRING } from "./sentinel-hooks.js";
import { CONFIGS_BY_LANGUAGE, UNIVERSAL_CONFIGS } from "./config-templates.js";
import { detectStackRoots } from "./stack-roots.js";
import { PERSONAL_UNCHECKED } from "./personal-mode.js";

const BLOCK_VERSION = 1; // current version every markered config ships at

// Other filenames/formats for the same artifact, so kj never reports a false
// "missing". `pkgKey` is a package.json field that can hold inline config.
const EQUIVALENTS = {
  commitlint: { files: [".commitlintrc", ".commitlintrc.js", ".commitlintrc.cjs", ".commitlintrc.mjs", ".commitlintrc.json", ".commitlintrc.yaml", ".commitlintrc.yml", "commitlint.config.mjs", "commitlint.config.cjs", "commitlint.config.ts"], pkgKey: "commitlint" },
  eslint: { files: ["eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yaml", ".eslintrc.yml"], pkgKey: "eslintConfig" },
  prettier: { files: [".prettierrc", ".prettierrc.js", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.json5", ".prettierrc.toml", "prettier.config.js", "prettier.config.mjs", "prettier.config.cjs", "prettier.config.ts"], pkgKey: "prettier" },
  // ruff also reads pyproject.toml's tool.ruff table (HU-4823): a ruff.toml would shadow it.
  ruff: { files: [".ruff.toml"], pyprojectTool: "ruff" },
};

/** HU-4823: a config file kj cannot parse, so it cannot tell what that file configures. */
export class UnreadableConfigError extends Error {}

/** HU-4823: a TOML table, as smol-toml parses one: an object that is neither an array nor a date. */
function isTomlTable(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * HU-4823: does `dir`'s pyproject.toml hold a `tool.<name>` table? Parsed, never
 * pattern-matched: TOML spells one in many ways ([ tool . "ruff" ], dotted keys,
 * inline tables) and a header inside a string is no table at all.
 */
function pyprojectDeclares(dir, name) {
  const path = join(dir, "pyproject.toml");
  if (!existsSync(path)) return false;
  try {
    return isTomlTable(parseToml(readFileSync(path, "utf8")).tool?.[name]);
  } catch (error) {
    const where = error instanceof TomlError ? ` at line ${error.line}, column ${error.column}` : ` (${error.message})`;
    const why = `kj cannot tell whether it configures ${name}: fix it, then re-run kj harden`;
    throw new UnreadableConfigError(`${path} is not readable TOML${where}, so ${why}`, { cause: error });
  }
}

/**
 * KJC-BUG-0119 — same-tool filename variant for `artifactId` in any of
 * `searchDirs` (file or inline package.json config); null when none exists.
 * Seeding kj's default filename NEXT TO a variant eclipses the user's real
 * config (eslint resolves eslint.config.js before .mjs), so config-engine
 * must consult this before treating an artifact as absent. Throws
 * UnreadableConfigError when a file that may hold the config cannot be parsed.
 */
export function findEquivalentIn(searchDirs, artifactId) {
  const spec = EQUIVALENTS[artifactId];
  if (!spec) return null;
  for (const dir of searchDirs) {
    for (const rel of spec.files) {
      if (existsSync(join(dir, rel))) return rel;
    }
    if (spec.pyprojectTool && pyprojectDeclares(dir, spec.pyprojectTool)) return `pyproject.toml#tool.${spec.pyprojectTool}`;
    if (spec.pkgKey && existsSync(join(dir, "package.json"))) {
      try {
        if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))[spec.pkgKey] != null) {
          return `package.json#${spec.pkgKey}`;
        }
      } catch {
        /* unreadable package.json → not a match */
      }
    }
  }
  return null;
}

// Concrete gains kj's standard would add to a USER_OWNED config, detected by
// substring probes (no AST parse): each probe absent from the user's content
// becomes one improvement. Heuristic by design — conservative, never a false
// "you're missing this" when the signal is clearly present.
const IMPROVEMENTS = {
  eslint: [
    { needle: "no-var", id: "no-var", detail: "bans var (ES2025: const/let)" },
    { needle: "no-restricted-globals", id: "no-legacy-globals", detail: "bans alert/confirm/prompt, escape/unescape" },
    { needle: "no-restricted-properties", id: "no-legacy-apis", detail: "bans document.write, substr" },
    { needle: "no-console", id: "no-console", detail: "warns on console.log (use a logger)" },
  ],
  commitlint: [
    { needle: "header-max-length", id: "header-max-length", detail: "caps the commit header at 100 chars" },
    { needle: "subject-case", id: "subject-case", detail: "enforces a lowercase subject" },
  ],
  prettier: [{ needle: "printWidth", id: "print-width", detail: "pins printWidth (consistent wrapping)" }],
  editorconfig: [
    { needle: "insert_final_newline", id: "final-newline", detail: "enforces a final newline" },
    { needle: "charset", id: "charset", detail: "pins charset = utf-8" },
    { needle: "trim_trailing_whitespace", id: "trim-trailing", detail: "trims trailing whitespace" },
  ],
};

/** Improvements kj would add to the user's own config for `artifactId`. */
function improvementsFor(artifactId, content) {
  return (IMPROVEMENTS[artifactId] ?? [])
    .filter((probe) => !content.includes(probe.needle))
    .map(({ id, detail }) => ({ id, detail }));
}

/** Build an artifact descriptor from a config-template entry. */
function toArtifact(cfg) {
  const id = cfg.blockId ?? "prettier"; // the only marker-less JSON config is prettier
  return {
    id,
    file: cfg.file,
    blockId: cfg.blockId ?? null,
    currentVersion: cfg.blockId ? BLOCK_VERSION : null,
    equivalents: EQUIVALENTS[id]?.files ?? [],
    pkgKey: EQUIVALENTS[id]?.pkgKey ?? null,
  };
}

/** Locate the user's file for an artifact under `searchDir`; null if absent. */
function findArtifactFile(searchDir, artifact) {
  if (existsSync(join(searchDir, artifact.file))) return artifact.file;
  return findEquivalentIn([searchDir], artifact.id);
}

/** HU-4823: the user's file for an artifact, or why kj cannot tell; any other error still throws. */
function locateArtifact(searchDir, artifact) {
  try {
    return { foundAt: findArtifactFile(searchDir, artifact) };
  } catch (error) {
    if (!(error instanceof UnreadableConfigError)) throw error;
    return { foundAt: null, unreadable: error.message };
  }
}

/** Read the artifact body, or the JSON of an inline package.json key. */
function readArtifactContent(searchDir, foundAt) {
  const [file, key] = foundAt.split("#");
  const raw = readFileSync(join(searchDir, file), "utf8");
  if (!key) return raw;
  try {
    return JSON.stringify(JSON.parse(raw)[key] ?? null);
  } catch {
    return raw;
  }
}

/** Map a classified state to a recommendation + human rationale. */
function recommend(state) {
  if (state.status === "SATISFIED_BY_ALTERNATIVE") {
    return {
      recommendation: "keep",
      rationale: `covered by ${state.foundAt} (${state.alternativeTool}) — kj won't add a second linter/formatter`,
      mergeable: false,
    };
  }
  // HU-4823: kj keeps its hands off a config it cannot read, and says why.
  if (state.status === "UNREADABLE") return { recommendation: "keep", rationale: state.note, mergeable: false };
  if (state.status === "MISSING") return { recommendation: "install", rationale: `kj would add ${state.file}`, mergeable: true };
  if (state.status === "USER_OWNED") {
    const n = state.improvements?.length ?? 0;
    return n === 0
      ? { recommendation: "keep", rationale: "your own config — already covers the kj standard", mergeable: false }
      : { recommendation: "review", rationale: `your own config — kj could add ${n} improvement(s)`, mergeable: true };
  }
  if (state.upToDate) return { recommendation: "keep", rationale: `managed by kj (v${state.managedVersion}), up to date`, mergeable: false };
  return { recommendation: "update", rationale: `kj v${state.currentVersion} available (you have v${state.managedVersion})`, mergeable: true };
}

/**
 * Classify a single artifact found (or not) under `searchDir`. `altDirs`
 * widens the cross-tool alternative lookup (a root-level biome.json covers a
 * monorepo's language roots); the user's OWN config of the same tool, even one
 * kj cannot read (HU-4823), still wins over an alternative.
 */
export function classifyArtifact(searchDir, artifact, altDirs = [searchDir]) {
  const { foundAt, unreadable } = locateArtifact(searchDir, artifact);
  const base = { foundAt, managedVersion: null, upToDate: null, improvements: [] };
  let state = unreadable ? { ...base, status: "UNREADABLE", note: unreadable } : { ...base, status: "MISSING" };
  if (!foundAt && !unreadable) {
    const alt = findAlternative(altDirs, artifact.id);
    if (alt) state = { ...base, status: "SATISFIED_BY_ALTERNATIVE", foundAt: alt.foundAt, alternativeTool: alt.tool };
  }
  if (foundAt) {
    const content = readArtifactContent(searchDir, foundAt);
    if (artifact.blockId && content.includes(`kj:managed:${artifact.blockId}`)) {
      const { version } = findManagedBlock(content, artifact.blockId);
      state = { ...base, status: "KJ_MANAGED", managedVersion: version, upToDate: version != null && version >= artifact.currentVersion };
    } else {
      state = { ...base, status: "USER_OWNED", improvements: improvementsFor(artifact.id, content) };
    }
  }
  const head = { id: artifact.id, file: artifact.file, currentVersion: artifact.currentVersion };
  return { ...head, ...state, ...recommend({ ...state, ...head }) };
}

/**
 * Compare the whole repo against the kj standard, artifact by artifact:
 * universal configs at the root, then each language's lint config inside its
 * own root (monorepo-aware, mirroring installConfigsForRoots). `minimal`
 * profile ships no config, so there is nothing to compare.
 */
// KJC-BUG-0335 (#2094): the method's own pieces, not only the configs. Without
// them the report said "0 missing" while the review gate demanded the Sentinel.
const METHOD_PIECES = [
  // KJC-TSK-1208 (ADR 0030): the Sentinel is its wiring to the installed kj, not files.
  { id: "sentinel", what: "the Sentinel (it records the session, the RAG queries the review gate needs among them)",
    files: [".claude/settings.json"], missingOf: (projectDir) => wiringState({ projectDir, entries: GOVERNING_WIRING }).missing },
  { id: "git-hooks", what: "the git hooks", files: [".karajan/hooks/pre-commit", ".karajan/hooks/commit-msg", ".karajan/hooks/pre-push"] },
];

function methodPiece(projectDir, { id, what, files, missingOf }) {
  const head = { dir: ".", id, file: files[0], currentVersion: null, managedVersion: null, upToDate: null, improvements: [], mergeable: false };
  const missing = missingOf ? missingOf(projectDir) : files.filter((f) => !existsSync(join(projectDir, f)));
  return missing.length === 0
    ? { ...head, status: "KJ_MANAGED", foundAt: files[0], recommendation: "keep", rationale: `${what}: installed` }
    : { ...head, status: "MISSING", foundAt: null, missing, recommendation: "install", rationale: `kj harden (without --report) installs ${what}; missing: ${missing.join(", ")}` };
}

export function compareHarden({ projectDir = process.cwd(), profile = "standard", only = [], exclude = [], personal = false } = {}) {
  if (profile === "minimal") return { artifacts: [] };
  const pieces = METHOD_PIECES.map((piece) => methodPiece(projectDir, piece));
  // HU-5124: personal mode writes no config, so none is reported missing; only the method's own pieces.
  if (personal) return { artifacts: pieces, personal: true };
  const artifacts = [...pieces, ...UNIVERSAL_CONFIGS.map((cfg) => ({ dir: ".", ...classifyArtifact(projectDir, toArtifact(cfg)) }))];
  for (const { dir, language } of detectStackRoots(projectDir, { only, exclude })) {
    const searchDir = dir === "." ? projectDir : join(projectDir, dir);
    for (const cfg of CONFIGS_BY_LANGUAGE[language] ?? []) {
      const res = classifyArtifact(searchDir, toArtifact(cfg), [searchDir, projectDir]);
      // Alternative matches may live at the repo root — keep their path unprefixed.
      const prefix = res.foundAt && dir !== "." && res.status !== "SATISFIED_BY_ALTERNATIVE";
      artifacts.push({ dir, ...res, foundAt: prefix ? join(dir, res.foundAt) : res.foundAt });
    }
  }
  return { artifacts };
}

const MARK = { install: "+", update: "↑", review: "~", keep: "✓" };

/**
 * Render a compareHarden() result as human-readable lines (Advisory B). Pure:
 * returns an array of strings, prints nothing. One line per artifact, indented
 * bullets for each improvement, then a one-line tally.
 */
export function formatAdvisoryReport({ artifacts = [], personal = false } = {}) {
  if (artifacts.length === 0) return ["kj harden — nothing to compare (minimal profile or empty repo)."];
  const lines = ["kj harden — advisory report (read-only)", ...(personal ? [PERSONAL_UNCHECKED] : []), ""];
  const tally = { install: 0, update: 0, review: 0, keep: 0 };
  for (const a of artifacts) {
    tally[a.recommendation] = (tally[a.recommendation] ?? 0) + 1;
    const path = a.foundAt ?? (a.dir === "." ? a.file : join(a.dir, a.file));
    lines.push(`  ${MARK[a.recommendation] ?? "·"} ${a.recommendation.padEnd(7)} ${path} — ${a.rationale}`);
    for (const imp of a.improvements ?? []) lines.push(`      • ${imp.detail}`);
  }
  lines.push("", `${artifacts.length} artifact(s) · ${tally.install} missing · ${tally.review} to review · ${tally.update} outdated · ${tally.keep} ok`);
  return lines;
}
