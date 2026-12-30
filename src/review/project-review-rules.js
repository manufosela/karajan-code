/**
 * HU-6296: the project's own review rules (review_rules, .karajan/review-rules.md by default) reach the
 * reviewer of every kj review. They are read at the BASE branch, so a change cannot loosen the rules it is
 * reviewed against (an edit to them is part of the diff). Exit codes of git, never its messages (KJC-BUG-0387).
 */
import fs from "node:fs";
import path from "node:path";
import { runCommand } from "../utils/process.js";
import { REVIEW_RULES_TEXT } from "../commands/init-review-rules.js";
import { loadProjectConfig, parseYamlOrThrow } from "../config/loader.js";

const DEFAULT_PATH = ".karajan/review-rules.md";
const PROJECT_CONFIG = ".karajan/kj.config.yml";
const outside = (rel) => rel === ".." || rel.startsWith("../") || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
// posix: on Windows path.normalize turns "/" into "\" and the default would pass for a person's choice.
const samePath = (a, b) => path.posix.normalize(a) === path.posix.normalize(b);

// The file is compared byte for byte with kj init's text, so its final newline is kept.
const gitIn = (dir, options = {}) => (...args) => runCommand("git", ["-C", dir, ...args], { stripFinalNewline: false, ...options });

const gitOut = async (git, ...args) => {
  const res = await git(...args);
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || "").trim()}`);
  return res.stdout;
};

const isCommit = async (git, ref) => (await git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`)).exitCode === 0;
const isTracked = async (git, ...files) => (await gitOut(git, "--literal-pathspecs", "ls-files", "--", ...files)) !== "";

// Where the config kj reads really is, from the real top: a link of the change can lead it there. None out of the repo.
function realConfig(top, onDisk) {
  if (!fs.existsSync(onDisk)) return [];
  const rel = path.relative(fs.realpathSync.native(top), fs.realpathSync.native(onDisk));
  return outside(rel) ? [] : [rel.split(path.sep).join("/")];
}

/** The base as a commit here: "origin/x", or the local "x" when the remote one does not exist; null for neither. */
async function baseCommit(git, base) {
  if (await isCommit(git, base)) return base;
  const local = base.startsWith("origin/") ? base.slice("origin/".length) : null;
  return local && await isCommit(git, local) ? local : null;
}

// The file from projectDir and, through git's prefix, from the top; null outside the repo. An absolute path is compared
// as written, only projectDir is resolved: a link staged over the rules has no say in where they are read. No final "/":
// with it, git ls-tree lists the files of a folder in place of its own entry.
function repoPaths(prefix, projectDir, name) {
  const dir = outside(path.relative(projectDir, name)) ? fs.realpathSync.native(projectDir) : projectDir;
  const own = path.isAbsolute(name) ? path.relative(dir, name) : name;
  const local = path.posix.normalize(own.split(path.sep).join("/")).replace(/\/$/, "");
  const rel = path.posix.normalize(`${prefix}${local}`);
  return rel === "." || outside(rel) || path.isAbsolute(own) ? null : { local, rel };
}

// The value the project's config gives is the base's, so a change cannot choose its rules; a person's stays. The base's
// config is the one a checkout of it reads, through the links of its tree: a folder or a link out of it holds none. With
// none there, a config git tracks came with the change: the base's value is the default. An untracked one is a person's.
async function rulesName(top, ref, prefix, projectDir, name) {
  const file = `${prefix}${PROJECT_CONFIG}`;
  const batch = gitIn(top, { input: `${ref}:${file}\n` });
  const found = ref && /^([0-9a-f]+) blob \d+\s*$/.exec(await gitOut(batch, "cat-file", "--batch-check", "--follow-symlinks"));
  if (!found && !(await isTracked(gitIn(top), file, ...realConfig(top, path.join(projectDir, PROJECT_CONFIG))))) return name;
  const where = `${file} at the base branch ${ref}`;
  const baseConfig = found ? parseYamlOrThrow(await gitOut(gitIn(top), "cat-file", "blob", found[1]), where) : {};
  const atBase = baseConfig?.review_rules ?? DEFAULT_PATH;
  if (typeof atBase !== "string") throw new Error(`${where}: review_rules must be a path`);
  return samePath(name, (await loadProjectConfig(projectDir))?.review_rules ?? DEFAULT_PATH) ? atBase : name;
}

async function editedIn(git, rel, range) {
  const scope = range ? [range] : ["--cached"];
  const out = await gitOut(git, "--literal-pathspecs", "diff", "--name-only", "--no-renames", ...scope, "--", rel);
  return out.trim().length > 0;
}

/**
 * @returns {Promise<{path: string, text: string, edited: boolean}|null>} null when the base has no rules of the
 *   project, or only the text kj init writes. Said in one line through `say`: a custom path the base lacks, and any path
 *   where it holds a folder, a link or a submodule (somebody put it there), the default one too.
 */
export async function projectReviewRules({ projectDir, config, base, range = null, say }) {
  const [top, prefix] = (await gitOut(gitIn(projectDir), "rev-parse", "--show-toplevel", "--show-prefix")).split(/\r?\n/);
  const git = gitIn(top);
  const ref = await baseCommit(git, base);
  const name = await rulesName(top, ref, prefix, projectDir, config?.review_rules ?? DEFAULT_PATH);
  const { local, rel } = repoPaths(prefix, projectDir, name) ?? {};
  // No base branch here has no file either: as for the Sonar layout of the base (HU-4746).
  const entry = ref && rel ? await gitOut(git, "--literal-pathspecs", "ls-tree", ref, "--", rel) : "";
  if (!/^100(?:644|755) /.test(entry)) {
    if (entry || !samePath(name, DEFAULT_PATH)) say?.(`kj review: review_rules ${name} is not ${entry ? "a regular file " : ""}in the base branch ${ref ?? base}; the reviewer got no project review rules`);
    return null;
  }
  const text = await gitOut(git, "show", `${ref}:${rel}`);
  if (text === REVIEW_RULES_TEXT) return null;
  return { path: local, text, edited: await editedIn(git, rel, range) };
}
