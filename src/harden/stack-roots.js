/**
 * detectStackRoots — find every language root in a (possibly monorepo) tree
 * for `kj harden` (KJC-TSK-0561).
 *
 * Walks the project up to a shallow depth and returns the shallowest
 * directory where each language appears, e.g. a fullstack repo yields
 * `[{dir:"frontend",language:"javascript"},{dir:"backend",language:"python"}]`
 * so lint/format config is seeded on each side. Universal config (handled by
 * the caller) stays at the project root. Noise dirs are never descended.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path, { join, relative } from "node:path";

import yaml from "js-yaml";

const IGNORE_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  "target",
  "__pycache__",
  "venv",
  // Auxiliary code that isn't the app to harden (KJC-TSK-0564): demo/fixture
  // dirs ship their own throwaway manifests and must not seed lint/CI config.
  "examples",
  "example",
  "fixtures",
  "samples",
  "third_party",
  "testdata",
  "__fixtures__",
]);
// HU-4067: depth 3 reaches an iOS app beside its Android one (apps/mobile/iosApp).
const DEFAULT_MAX_DEPTH = 3;
// HU-3520: a Gradle build (Kotlin/Android/Java) is its own stack, whatever helper scripts sit beside it.
const GRADLE_MARKERS = ["settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts", "gradlew"];

/** HU-4067: a SwiftPM package, an XcodeGen spec that declares targets, or an Xcode project. */
function isSwiftRoot(dir) {
  if (existsSync(join(dir, "Package.swift"))) return true;
  try {
    const spec = join(dir, "project.yml");
    if (existsSync(spec) && /^targets:/m.test(readFileSync(spec, "utf8"))) return true;
    return readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && e.name.endsWith(".xcodeproj"));
  } catch {
    return false; // an unreadable spec or dir is no evidence of Swift
  }
}

/**
 * Minimal glob for harden scope flags — no dynamic RegExp (eslint security).
 * Matches on exact equality, directory prefix (`wrappers` ⊇ `wrappers/python`)
 * and `*` wildcards anchored at both ends unless the `*` is leading/trailing.
 */
export function matchesGlob(value, pattern) {
  if (value === pattern || value.startsWith(`${pattern}/`)) return true;
  if (!pattern.includes("*")) return false;
  const pieces = pattern.split("*");
  let idx = 0;
  for (let i = 0; i < pieces.length; i += 1) {
    const piece = pieces[i];
    if (!piece) continue;
    const at = value.indexOf(piece, idx);
    if (at === -1 || (i === 0 && at !== 0)) return false;
    idx = at + piece.length;
  }
  return pattern.endsWith("*") || value.length === idx;
}

/** Identify the language of a single directory by its manifest files. */
export function languageAt(dir) {
  if (existsSync(join(dir, "package.json"))) {
    if (existsSync(join(dir, "tsconfig.json"))) return "typescript";
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.typescript || deps["ts-node"]) return "typescript";
    } catch {
      /* unreadable package.json → treat as plain JS */
    }
    return "javascript";
  }
  if (["pyproject.toml", "requirements.txt", "setup.py"].some((f) => existsSync(join(dir, f)))) return "python";
  if (existsSync(join(dir, "go.mod"))) return "go";
  if (existsSync(join(dir, "composer.json"))) return "php";
  if (GRADLE_MARKERS.some((f) => existsSync(join(dir, f)))) return "gradle";
  if (isSwiftRoot(dir)) return "swift";
  return null;
}

/** Read a manifest and pull its glob list; unreadable or malformed yields no globs. */
function readGlobs(file, extract) {
  try {
    const globs = extract(readFileSync(file, "utf8"));
    return Array.isArray(globs) ? globs.filter((g) => typeof g === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The globs a dir declares: package.json `workspaces` (array or `{ packages }`) plus pnpm-workspace.yaml `packages` (HU-4035).
 * Given a package manager, only those it reads: pnpm the second file, any other the first (HU-5983).
 */
function workspaceGlobs(dir, pm) {
  const fromPackageJson = readGlobs(join(dir, "package.json"), (text) => {
    const { workspaces } = JSON.parse(text);
    return Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  });
  const fromPnpm = readGlobs(join(dir, "pnpm-workspace.yaml"), (text) => yaml.load(text)?.packages);
  if (pm) return pm === "pnpm" ? fromPnpm : fromPackageJson;
  return [...fromPackageJson, ...fromPnpm];
}

/** A glob list admits `rel` when some include matches and no `!negated` entry does. */
function globsAdmit(globs, rel, matches) {
  const clean = (g) => g.replace(/^\.\//, "");
  const negated = globs.filter((g) => g.startsWith("!")).map((g) => clean(g.slice(1)));
  if (negated.some((g) => matches(rel, g))) return false;
  return globs.some((g) => !g.startsWith("!") && matches(rel, clean(g)));
}

/** A workspace glob as the package managers read it: `*` stops at a slash, so `apps/*` is apps/web and not apps/web/e2e. */
const matchesPackageGlob = (rel, glob) => path.matchesGlob(`${rel}/package.json`, `${glob}/package.json`);

/**
 * HU-5983: whether a package is a workspace of the one in `rootDir`, which lists it where the package manager `pm` reads it or,
 * without `pm`, in its package.json or its pnpm-workspace.yaml.
 */
export function isWorkspaceMember(packageDir, rootDir, { pm, matches = matchesPackageGlob } = {}) {
  const rel = relative(rootDir, packageDir);
  return !rel.startsWith("..") && globsAdmit(workspaceGlobs(rootDir, pm), rel, matches);
}

/** HU-4018: a plain-JS package that a TypeScript root lists in its workspaces, or that is inside one of them, belongs to that root. */
function isWorkspaceMemberOfTsRoot(candidate, found, projectDir) {
  if (candidate.language !== "javascript") return false;
  return found.some((root) => {
    if (root.language !== "typescript" || root.dir === candidate.dir) return false;
    return isWorkspaceMember(join(projectDir, candidate.dir), join(projectDir, root.dir), { matches: matchesGlob });
  });
}

export function detectStackRoots(projectDir, { maxDepth = DEFAULT_MAX_DEPTH, only = [], exclude = [] } = {}) {
  const found = [];
  function walk(dir, depth) {
    const language = languageAt(dir);
    if (language) found.push({ dir: relative(projectDir, dir) || ".", language, depth });
    if (depth >= maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !IGNORE_DIRS.has(e.name)) {
        walk(join(dir, e.name), depth + 1);
      }
    }
  }
  walk(projectDir, 0);

  // Keep only the shallowest directory per language.
  const byLanguage = new Map();
  for (const f of found) {
    if (isWorkspaceMemberOfTsRoot(f, found, projectDir)) continue;
    const cur = byLanguage.get(f.language);
    if (!cur || f.depth < cur.depth) byLanguage.set(f.language, f);
  }
  let roots = [...byLanguage.values()].map(({ dir, language }) => ({ dir, language }));
  if (only.length) roots = roots.filter((r) => only.some((o) => matchesGlob(r.dir, o)));
  if (exclude.length) roots = roots.filter((r) => !exclude.some((g) => matchesGlob(r.dir, g)));
  return roots.sort((a, b) => a.dir.localeCompare(b.dir));
}
