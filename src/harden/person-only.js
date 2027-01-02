// HU-6430: the files only a person may seal or approve, whoever wrote them, as the disk, the index and HEAD hold them: git may
// ignore one the coder creates, a deleted one is a change too, and one put back on disk can stay staged or committed. So is one
// that a commit changes and a later commit puts back: the branch delivers both commits.
// The CI workflows and the host settings count only when sealed_files declares them.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { repoPrefix } from "../git/index-state.js";
import { entryOf, headOf } from "../hu/card-cycle.js";
import { sealedFilesOf } from "../policy/engine.js";
import { lstatOf } from "../utils/plain-dir.js";
import { SIGNERS_FILE } from "./roster.js";
import { SECURITY_LEVEL_FILE } from "./security-level.js";
import { GOVERNANCE_FILES, PROVENANCE_FILE } from "./supervisor-commit.js";

const HOOKS = ".karajan/hooks";
/** The person-only files by name: kj's and the ones the policy's sealed_files declare. */
const namedFiles = (declared) => [...GOVERNANCE_FILES, PROVENANCE_FILE, SIGNERS_FILE, SECURITY_LEVEL_FILE, ".karajan/policy-anchor.json", ...declared];
// The paths each commit on stdin holds unlike all its parents, or unlike the other commit its line names.
// All from the repository's root: git names a merge's from there with --relative too.
const COMMIT_PATHS = ["diff-tree", "--stdin", "--root", "-r", "--name-only", "--no-renames", "--diff-merges=combined"];

/**
 * The files in the hooks folder; where that path is no real folder, the path itself, also under a .karajan that is now a file. When it is a link to a folder, that
 * folder's files come too: an edit through it changes no link. Any other link is an entry of its own, never followed.
 */
function hookPaths(projectDir, path = HOOKS) {
  const full = join(projectDir, path);
  const isFolder = lstatOf(full)?.isDirectory();
  const isLinked = !isFolder && path === HOOKS && fs.existsSync(full) && fs.statSync(full).isDirectory(); // existsSync is false for a link that leads nowhere or to itself
  const inside = isFolder || isLinked ? fs.readdirSync(full).flatMap((name) => hookPaths(projectDir, `${path}/${name}`)) : [];
  return isFolder ? inside : [path, ...inside];
}

/** A path's entry and the real folder that holds it, or null when absent: a folder above it swapped for a link to the same files is a change too. */
function placedEntry(projectDir, file) {
  const full = join(projectDir, file);
  const entry = entryOf(full);
  return entry && `${entry} in ${fs.realpathSync(dirname(full))}`;
}

const git = (projectDir, args, input) => execFileSync("git", ["--literal-pathspecs", ...args], { cwd: projectDir, encoding: "utf8", input, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
/** The rows a git listing gives for those paths or under them. */
const listedAt = (projectDir, listing, paths, input) => git(projectDir, [...listing, "-z", "--", ...paths], input).split("\0").filter(Boolean);
/** What a git listing, the index's or HEAD's, holds at those paths or under them: {path: its rows, each with a mode and a blob}. */
const gitRows = (projectDir, listing, paths) => Map.groupBy(listedAt(projectDir, listing, paths), (row) => row.slice(row.indexOf("\t") + 1));

/** Those paths that each commit holds unlike all its parents, or unlike `other` when given, by commit: git prints a commit's id before its paths, and nothing when it has none. */
function pathsByCommit(projectDir, commits, paths, ...other) {
  const byCommit = new Map(commits.map((commit) => [commit, []]));
  let listed;
  for (const row of listedAt(projectDir, COMMIT_PATHS, paths, commits.map((commit) => `${[commit, ...other].join(" ")}\n`).join(""))) {
    if (byCommit.has(row)) listed = byCommit.get(row);
    else listed.push(row);
  }
  return byCommit;
}

/** Those paths that a commit holds unlike `from` though one of its parents holds them as `from` does: a merge that takes another parent's, which git lists as no change. */
function droppedBy(projectDir, commits, from, paths) {
  const unlike = pathsByCommit(projectDir, [...new Set(commits.flat())], paths, from);
  return commits.flatMap(([commit, ...parents]) => unlike.get(commit).filter((path) => parents.some((parent) => !unlike.get(parent).includes(path))));
}

/** Those paths, or ones under them, that any commit `to` has and `from` has not changes, whatever a later one puts back; with no `from` (the repository had no commit) every commit counts. */
function committedBetween(projectDir, from, to, paths) {
  if (!to || to === from) return [];
  const commits = git(projectDir, ["rev-list", "--parents", to, ...(from ? [`^${from}`] : [])]).split("\n").filter(Boolean).map((row) => row.split(" "));
  const own = pathsByCommit(projectDir, commits.map(([commit]) => commit), paths);
  const dropped = from ? droppedBy(projectDir, commits, from, paths) : [];
  const prefix = repoPrefix(projectDir); // every path is under projectDir
  return [...own.values(), dropped].flat().map((path) => path.slice(prefix.length));
}

/** Each person-only file the disk, the index or HEAD hold, with what each has there, and HEAD's commit; `declared` are the policy's sealed_files before the coder could edit it. */
export function personOnlyMark(projectDir, declared = sealedFilesOf(projectDir)) {
  const named = namedFiles(declared);
  const commit = headOf(projectDir);
  const index = gitRows(projectDir, ["ls-files", "--stage"], [...named, HOOKS]);
  const head = commit ? gitRows(projectDir, ["ls-tree", "-r", commit], [...named, HOOKS]) : new Map();
  const files = new Set([...named, ...hookPaths(projectDir), ...index.keys(), ...head.keys()]);
  const held = [...files].map((file) => [file, [placedEntry(projectDir, file), index.get(file), head.get(file)]]).filter(([, places]) => places.some(Boolean));
  return { declared, commit, entries: new Map(held.map(([file, places]) => [file, JSON.stringify(places)])) };
}

/** The person-only files changed, created or deleted since the mark, on disk, in the index or in any commit made since. */
export function personOnlyChanges(projectDir, { declared, commit, entries }) {
  const now = personOnlyMark(projectDir, declared);
  const differ = [...entries.keys(), ...now.entries.keys()].filter((file) => entries.get(file) !== now.entries.get(file));
  const committed = committedBetween(projectDir, commit, now.commit, [...namedFiles(declared), HOOKS]);
  return [...new Set([...differ, ...committed])].toSorted();
}
