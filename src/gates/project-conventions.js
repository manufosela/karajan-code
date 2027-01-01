/**
 * KJC-TSK-1386 (ADR 0045): what the project itself says about an adjustable rule, found
 * without a model and with its evidence. Today: the commit convention, from the project's
 * own commitlint config, else from its git history.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import yaml from "js-yaml";
import { CONVENTIONAL_TYPES } from "../harden/hook-templates.js";

// Where commitlint searches its config, in its own order (load-config.js of @commitlint/load): the first that holds one is the config.
const COMMITLINT_FILES = [
  "package.json", "package.yaml",
  ".commitlintrc", ".commitlintrc.json", ".commitlintrc.yaml", ".commitlintrc.yml", ".commitlintrc.js", ".commitlintrc.cjs", ".commitlintrc.mjs",
  "commitlint.config.js", "commitlint.config.cjs", "commitlint.config.mjs",
  ".commitlintrc.ts", ".commitlintrc.cts", ".commitlintrc.mts",
  "commitlint.config.ts", "commitlint.config.cts", "commitlint.config.mts",
];
const KJ_MANAGED = "kj:managed:commitlint"; // the config kj harden writes is not the project's word
const TYPES = new Set(CONVENTIONAL_TYPES.split("|"));
const HEADER = /^([a-z]+)(\([^)]+\))?!?: ./;
const isConventional = (subject) => TYPES.has(HEADER.exec(subject)?.[1]);
const HISTORY = 50;
const MIN_TO_JUDGE = 10;

const defaultDeps = (projectDir) => ({
  readFile: (rel) => readFileSync(join(projectDir, rel), "utf8"),
  // HU-4533: a merge commit's subject is git's, not the project's convention.
  gitSubjects: () => execFileSync("git", ["-C", projectDir, "log", "--no-merges", `-n${HISTORY}`, "--format=%s"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n").filter(Boolean),
});

const tryRead = (readFile, rel) => { try { return readFile(rel); } catch { return null; } };

const isPackage = (rel) => rel.startsWith("package.");

/** What a file says to commitlint: all of it, or the commitlint key of a package file. Throws when kj cannot read it: it does not parse, or it is code, which kj never executes. */
export function commitlintIn(rel, text) {
  if (/\.[cm]?[jt]s$/.test(rel)) throw new Error("kj does not execute a JavaScript or TypeScript config");
  const parsed = rel.endsWith(".json") ? JSON.parse(text) : yaml.load(text);
  return isPackage(rel) ? parsed?.commitlint : parsed;
}

/** commitlint passes over a file that says nothing to it: an empty one, only comments, null, or a package file without its key. Any other is the config, even one kj cannot read. */
function holdsConfig(rel, text) {
  if (text.trim() === "") return false;
  try { return (commitlintIn(rel, text) ?? null) !== null; } catch { return !isPackage(rel); } // an unreadable package file says nothing about commits
}

/** The project's commitlint config file, or null; `skip(text)` passes over a file by its content. */
export function findCommitlintConfig(readFile, skip = () => false) {
  for (const rel of COMMITLINT_FILES) {
    const text = tryRead(readFile, rel);
    if (text !== null && holdsConfig(rel, text) && !skip(text)) return isPackage(rel) ? `${rel} (commitlint)` : rel;
  }
  return null;
}

/** @returns {Record<string, {value: string, evidence: string}>} by rule id; empty when the project says nothing */
export function detectProjectConventions(projectDir, deps = defaultDeps(projectDir)) {
  const own = findCommitlintConfig(deps.readFile, (text) => text.includes(KJ_MANAGED));
  if (own) return { "commit-convention": { value: "project", evidence: own } };
  let subjects = [];
  try { subjects = deps.gitSubjects(); } catch { /* no history yet: nothing to judge */ }
  if (subjects.length < MIN_TO_JUDGE) return {};
  const conventional = subjects.filter(isConventional).length;
  if (conventional * 2 >= subjects.length) return {};
  return { "commit-convention": { value: "free", evidence: `git history: ${conventional} of the last ${subjects.length} commits follow Conventional Commits` } };
}
