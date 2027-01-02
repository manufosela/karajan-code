import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { headCommit, stagedPaths, treeChanges, treeDiff, treeIsClean, treeLines, treeStamp, unstagedPaths } from "../../src/usage/tree-lines.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";

let dir;
const adr = ".karajan/adrs/0001-example.md";
const put = (file, text) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-tree-")));
  git("init", "-q"); put(adr, "MARKER_ADR_OLD\n"); git("add", adr); git("commit", "-qm", "base");
});
afterEach(() => removeFolder(dir));

it("marks tracked files as gone when their directory is replaced by a file", () => {
  fs.rmSync(path.join(dir, ".karajan"), { recursive: true }); put(".karajan", "MARKER_REPLACEMENT\n");
  expect(treeStamp(dir)).toContain(`${adr}\tgone`);
});

it("treats an untracked file inside a tracked submodule as a dirty tree", () => {
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-submodule-"));
  try {
    execFileSync("git", ["-C", origin, "init", "-q"], { env: isolatedGitEnv() });
    fs.writeFileSync(path.join(origin, "base.txt"), "MARKER_SUBMODULE_BASE\n");
    execFileSync("git", ["-C", origin, "-c", "user.name=tester", "-c", "user.email=tester@example.com", "add", "base.txt"], { env: isolatedGitEnv() });
    execFileSync("git", ["-C", origin, "-c", "user.name=tester", "-c", "user.email=tester@example.com", "commit", "-qm", "base"], { env: isolatedGitEnv() });
    git("-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "submodule"); git("commit", "-qm", "submodule");
    expect(treeIsClean(dir)).toBe(true);
    put("submodule/untracked.txt", "MARKER_SUBMODULE_UNTRACKED\n");
    expect(treeIsClean(dir)).toBe(false);
  } finally { removeFolder(origin); }
});

it("treats untracked kj runtime state alone as a clean tree", () => {
  put(".karajan/trace.jsonl", "MARKER_TRACE\n");
  expect(treeIsClean(dir)).toBe(true);
});

it("includes a tracked ADR edit in tree measurements and the staged paths", () => {
  put(adr, "MARKER_ADR_NEW\n");
  expect(treeChanges(dir, headCommit(dir))).toContainEqual({ status: "M", path: adr });
  expect(unstagedPaths(dir)).toContain(adr);
  expect(treeDiff(dir)).toContain("+MARKER_ADR_NEW");
  expect(treeLines(dir)).toEqual({ added: 1, removed: 1 });
  git("add", "--", adr);
  expect(stagedPaths(dir)).toContain(adr);
});

it("includes a new ADR shared by the repository ignore contract", () => {
  put(".gitignore", ".karajan/*\n!.karajan/adrs/\n"); git("add", ".gitignore"); git("commit", "-qm", "contract");
  const added = ".karajan/adrs/0002-new.md"; put(added, "MARKER_NEW_ADR\n");
  expect(treeChanges(dir, headCommit(dir))).toContainEqual({ status: "A", path: added });
});

it("excludes runtime state even without an ignore file while including the edited ADR", () => {
  put(adr, "MARKER_ADR_EDIT\n");
  const state = ["reviews/review.json", "traces/run.jsonl", "rag.db", "harness/result.json", "handoffs/item.json", "policy-decisions.jsonl"];
  for (const file of state) put(`.karajan/${file}`, "MARKER_RUNTIME_STATE\n");
  expect(treeChanges(dir, headCommit(dir))).toEqual([{ status: "M", path: adr }]);
  expect(unstagedPaths(dir)).toEqual([adr]);
  expect(treeDiff(dir)).toContain("MARKER_ADR_EDIT");
  expect(treeDiff(dir)).not.toContain("MARKER_RUNTIME_STATE");
  expect(treeLines(dir)).toEqual({ added: 1, removed: 1 });
  git("add", "--", adr, ...state.map((file) => `.karajan/${file}`));
  expect(stagedPaths(dir)).toEqual([adr]);
});

it.each(["!.karajan/team-docs/", "!\\.karajan/team-docs/", "!.karajan\\/team-docs/"])("counts a new file in .karajan/team-docs when .gitignore ignores .karajan/* and re-includes %s", (rule) => {
  put(".gitignore", `.karajan/*\n${rule}\n`); git("add", ".gitignore"); git("commit", "-qm", "share team-docs");
  const doc = ".karajan/team-docs/guide.md"; put(doc, "MARKER_TEAM_DOC\n");
  expect(treeChanges(dir, headCommit(dir))).toContainEqual({ status: "A", path: doc });
  expect(unstagedPaths(dir)).toContain(doc);
  expect(treeDiff(dir)).toContain("+MARKER_TEAM_DOC");
  expect(treeLines(dir)).toEqual({ added: 1, removed: 0 });
  expect(treeIsClean(dir)).toBe(false);
});

it("ignores a new file under .karajan when no rule ignores or re-includes it", () => {
  put(".karajan/unruled/note.md", "MARKER_UNRULED\n");
  expect(treeChanges(dir, headCommit(dir))).toEqual([]);
  expect(unstagedPaths(dir)).toEqual([]);
  expect(treeDiff(dir)).toBe("");
  expect(treeLines(dir)).toEqual({ added: 0, removed: 0 });
  expect(treeIsClean(dir)).toBe(true);
});

it.each(["!.karajan/\n", "!.karajan/*\n"])("ignores known and unknown kj state when .gitignore has %s", (rule) => {
  put(".gitignore", rule); git("add", ".gitignore"); git("commit", "-qm", "broad re-include");
  put(".karajan/reviews/review.json", "MARKER_KNOWN_STATE\n");
  put(".karajan/unknown-state/cache.json", "MARKER_UNKNOWN_STATE\n");
  expect(treeChanges(dir, headCommit(dir))).toEqual([]);
  expect(unstagedPaths(dir)).toEqual([]);
  expect(treeDiff(dir)).toBe("");
  expect(treeLines(dir)).toEqual({ added: 0, removed: 0 });
  expect(treeIsClean(dir)).toBe(true);
});

it("ignores untracked markdown under .karajan for generic !*.md in .karajan/.gitignore while counting !team-docs/", () => {
  put(".karajan/.gitignore", "!*.md\n"); git("add", ".karajan/.gitignore"); git("commit", "-qm", "generic markdown negation");
  put(".karajan/run-notes.md", "MARKER_RUN_NOTES\n");
  put(".karajan/unknown-state/notes.md", "MARKER_UNKNOWN_NOTES\n");
  expect(treeChanges(dir, headCommit(dir))).toEqual([]);
  expect(unstagedPaths(dir)).toEqual([]);
  expect(treeDiff(dir)).toBe("");
  expect(treeLines(dir)).toEqual({ added: 0, removed: 0 });
  expect(treeIsClean(dir)).toBe(true);

  put(".karajan/.gitignore", "!*.md\n!team-docs/\n"); git("add", ".karajan/.gitignore"); git("commit", "-qm", "share team-docs");
  const doc = ".karajan/team-docs/guide.md"; put(doc, "MARKER_TEAM_DOC\n");
  expect(treeChanges(dir, headCommit(dir))).toEqual([{ status: "A", path: doc }]);
  expect(unstagedPaths(dir)).toEqual([doc]);
  expect(treeDiff(dir)).toContain("+MARKER_TEAM_DOC");
  expect(treeDiff(dir)).not.toContain("MARKER_RUN_NOTES");
  expect(treeDiff(dir)).not.toContain("MARKER_UNKNOWN_NOTES");
  expect(treeLines(dir)).toEqual({ added: 1, removed: 0 });
  expect(treeIsClean(dir)).toBe(false);
});
