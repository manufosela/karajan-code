import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { personOnlyMark, personOnlyChanges } from "../../src/harden/person-only.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";

let dir;
const hook = ".karajan/hooks/pre-commit";
const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-person-only-")));
  git("init", "-q");
  put(hook, "MARKER_HOOK_BASE\n");
  put(".karajan/policy.yml", "sealed_files:\n  - .karajan/custom.md\n");
  put(".karajan/custom.md", "MARKER_CUSTOM_BASE\n");
  git("add", "-A"); git("commit", "-qm", "base");
});
afterEach(() => removeFolder(dir));

it("names protected files when .karajan becomes a regular file", () => {
  const mark = personOnlyMark(dir);
  fs.rmSync(path.join(dir, ".karajan"), { recursive: true }); put(".karajan", "MARKER_REPLACEMENT\n");
  expect(personOnlyChanges(dir, mark)).toEqual(expect.arrayContaining([hook, ".karajan/policy.yml"]));
});

it("detects a protected edit left only in the index", () => {
  const mark = personOnlyMark(dir);
  put(hook, "MARKER_HOOK_INDEX\n"); git("add", hook); git("restore", "--worktree", hook);
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a protected edit committed while disk and index are restored", () => {
  const mark = personOnlyMark(dir);
  put(hook, "MARKER_HOOK_COMMIT\n"); git("add", hook); git("commit", "-qm", "hook edit");
  git("restore", "--source=HEAD^", "--staged", "--worktree", hook);
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a protected file removed only from the index", () => {
  const mark = personOnlyMark(dir);
  git("rm", "--cached", "--", hook);
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("does not report protected files when only another file is committed", () => {
  const mark = personOnlyMark(dir);
  put("other.js", "MARKER_OTHER\n"); git("add", "other.js"); git("commit", "-qm", "other");
  expect(personOnlyChanges(dir, mark)).toEqual([]);
});

it("marks only changes made after the snapshot, including creation and deletion", () => {
  put(hook, "MARKER_EXISTING_PENDING\n");
  const mark = personOnlyMark(dir);
  put(".karajan/hooks/new-hook", "MARKER_NEW_HOOK\n");
  fs.unlinkSync(path.join(dir, ".karajan/custom.md"));
  put(".karajan/security-level.json", "MARKER_LEVEL\n");
  expect(personOnlyChanges(dir, mark)).toEqual(expect.arrayContaining([".karajan/hooks/new-hook", ".karajan/custom.md", ".karajan/security-level.json"]));
  expect(personOnlyChanges(dir, mark)).not.toContain(hook);
});

it("detects hooks replaced by a symlink to an identical copy", () => {
  fs.cpSync(path.join(dir, ".karajan/hooks"), path.join(dir, "hooks-copy"), { recursive: true });
  const mark = personOnlyMark(dir);
  fs.rmSync(path.join(dir, ".karajan/hooks"), { recursive: true });
  fs.symlinkSync(path.join(dir, "hooks-copy"), path.join(dir, ".karajan/hooks"), "dir");
  expect(personOnlyChanges(dir, mark)).toEqual(expect.arrayContaining([".karajan/hooks", hook]));
});

it("detects protected files when .karajan is replaced by a symlink to an identical copy", () => {
  fs.cpSync(path.join(dir, ".karajan"), path.join(dir, "karajan-copy"), { recursive: true });
  const mark = personOnlyMark(dir);
  fs.rmSync(path.join(dir, ".karajan"), { recursive: true });
  fs.symlinkSync(path.join(dir, "karajan-copy"), path.join(dir, ".karajan"), "dir");
  expect(personOnlyChanges(dir, mark)).toEqual(expect.arrayContaining([hook, ".karajan/policy.yml", ".karajan/custom.md"]));
});

it("detects a sealed file when its parent is replaced by a symlink to an identical copy", () => {
  put(".karajan/policy.yml", "sealed_files:\n  - .karajan/protected/custom.md\n");
  put(".karajan/protected/custom.md", "MARKER_SEALED_BASE\n");
  fs.cpSync(path.join(dir, ".karajan/protected"), path.join(dir, "protected-copy"), { recursive: true });
  const mark = personOnlyMark(dir);
  fs.rmSync(path.join(dir, ".karajan/protected"), { recursive: true });
  fs.symlinkSync(path.join(dir, "protected-copy"), path.join(dir, ".karajan/protected"), "dir");
  expect(personOnlyChanges(dir, mark)).toContain(".karajan/protected/custom.md");
});

it("reports a self-referencing hook symlink once without traversing it", () => {
  const mark = personOnlyMark(dir);
  fs.symlinkSync(".", path.join(dir, ".karajan/hooks/loop"), "dir");
  const changes = personOnlyChanges(dir, mark);
  expect(changes.filter((file) => file === ".karajan/hooks/loop")).toHaveLength(1);
  expect(changes).toEqual([".karajan/hooks/loop"]);
});

it("ignores an unchanged hooks directory that was already a symlink", () => {
  fs.cpSync(path.join(dir, ".karajan/hooks"), path.join(dir, "hooks-copy"), { recursive: true });
  fs.rmSync(path.join(dir, ".karajan/hooks"), { recursive: true });
  fs.symlinkSync(path.join(dir, "hooks-copy"), path.join(dir, ".karajan/hooks"), "dir");
  const mark = personOnlyMark(dir);
  expect(personOnlyChanges(dir, mark)).toEqual([]);
});

it("detects an edit through a symlinked hooks folder to a hook git ignores", () => {
  const ignoredHook = ".karajan/hooks/ignored-hook";
  put(".gitignore", `${ignoredHook}\n`); git("add", ".gitignore"); git("commit", "-qm", "ignore hook");
  fs.cpSync(path.join(dir, ".karajan/hooks"), path.join(dir, "hooks-copy"), { recursive: true });
  fs.rmSync(path.join(dir, ".karajan/hooks"), { recursive: true });
  fs.symlinkSync(path.join(dir, "hooks-copy"), path.join(dir, ".karajan/hooks"), "dir");
  put(ignoredHook, "MARKER_IGNORED_BASE\n");
  const mark = personOnlyMark(dir);
  put(ignoredHook, "MARKER_IGNORED_EDIT\n");
  expect(personOnlyChanges(dir, mark)).toEqual([ignoredHook]);
});

it.each([".karajan/policy.yml", ".karajan/rules.yml", ".karajan/supervisor-provenance.json", ".karajan/supervisor-signers.json", ".karajan/policy-anchor.json", ".karajan/security-level.json"])("detects a coder edit to person-only %s", (file) => {
  const mark = personOnlyMark(dir);
  put(file, "MARKER_PERSON_ONLY_EDIT\n");
  expect(personOnlyChanges(dir, mark)).toContain(file);
});

it.each([hook, ".karajan/custom.md"])("detects %s when one commit edits it and a later commit restores it", (file) => {
  const mark = personOnlyMark(dir);
  put(file, "MARKER_EDIT_COMMIT\n"); git("add", file); git("commit", "-qm", "edit sealed");
  git("restore", "--source=HEAD^", "--staged", "--worktree", file); git("commit", "-qm", "restore sealed");
  expect(personOnlyChanges(dir, mark)).toContain(file);
});

it("detects a hook edited by hand in a merge commit and restored afterwards", () => {
  git("branch", "side"); git("checkout", "-q", "side");
  put("side.txt", "MARKER_SIDE\n"); git("add", "side.txt"); git("commit", "-qm", "side");
  git("checkout", "-q", "-");
  const mark = personOnlyMark(dir);
  git("merge", "--no-commit", "--no-ff", "side");
  put(hook, "MARKER_HOOK_MERGE_HAND\n"); git("add", hook); git("commit", "-qm", "merge with hand edit");
  git("restore", "--source=HEAD^", "--staged", "--worktree", hook); git("commit", "-qm", "restore hook");
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a hook edited and restored on a branch merged with --no-ff", () => {
  const mark = personOnlyMark(dir);
  git("checkout", "-qb", "side");
  put(hook, "MARKER_HOOK_SIDE_EDIT\n"); git("add", hook); git("commit", "-qm", "edit hook");
  git("restore", "--source=HEAD^", "--staged", "--worktree", hook); git("commit", "-qm", "restore hook");
  git("checkout", "-q", "-");
  git("merge", "--no-ff", "--no-edit", "side");
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a hook edit introduced by amending the starting commit and restored in the next commit", () => {
  const mark = personOnlyMark(dir);
  put(hook, "MARKER_HOOK_AMEND\n"); git("add", hook); git("commit", "--amend", "--no-edit");
  put(hook, "MARKER_HOOK_BASE\n"); git("add", hook); git("commit", "-qm", "restore hook");
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a hook added and then deleted when the mark was taken on a repository with no commits", () => {
  const emptyDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-empty-")));
  const gitEmpty = (...args) => execFileSync("git", ["-C", emptyDir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  try {
    gitEmpty("init", "-q");
    const mark = personOnlyMark(emptyDir);
    fs.mkdirSync(path.dirname(path.join(emptyDir, hook)), { recursive: true });
    fs.writeFileSync(path.join(emptyDir, hook), "MARKER_HOOK_FIRST\n");
    gitEmpty("add", hook); gitEmpty("commit", "-qm", "add hook");
    gitEmpty("rm", "-q", hook); gitEmpty("commit", "-qm", "remove hook");
    expect(personOnlyChanges(emptyDir, mark)).toContain(hook);
  } finally { removeFolder(emptyDir); }
});

it("reports nothing when merging base into a branch that already had a seal commit before the mark", () => {
  git("branch", "base-branch");
  put(hook, "MARKER_PRIOR_SEAL\n"); git("add", hook); git("commit", "-qm", "prior seal on branch");
  git("checkout", "-q", "base-branch");
  put("base.txt", "MARKER_BASE_UPDATE\n"); git("add", "base.txt"); git("commit", "-qm", "base update");
  git("checkout", "-q", "-");
  const mark = personOnlyMark(dir);
  git("merge", "--no-edit", "base-branch");
  expect(personOnlyChanges(dir, mark)).toEqual([]);
});

it("reports a hook edited in a merge and restored afterwards relative to a subfolder project", () => {
  const appDir = path.join(dir, "packages/app");
  const appHook = `packages/app/${hook}`;
  put(appHook, "MARKER_APP_HOOK_BASE\n"); git("add", appHook); git("commit", "-qm", "app base");
  git("branch", "app-side"); git("checkout", "-q", "app-side");
  put("packages/app/side.txt", "MARKER_APP_SIDE\n"); git("add", "packages/app/side.txt"); git("commit", "-qm", "app side");
  git("checkout", "-q", "-");
  const mark = personOnlyMark(appDir);
  git("merge", "--no-commit", "--no-ff", "app-side");
  put(appHook, "MARKER_APP_HOOK_MERGE\n"); git("add", appHook); git("commit", "-qm", "merge with hand edit");
  git("restore", "--source=HEAD^", "--staged", "--worktree", appHook); git("commit", "-qm", "restore app hook");
  expect(personOnlyChanges(appDir, mark)).toEqual([hook]);
});

it("detects a hook swapped to an older branch version and back across two merges", () => {
  git("branch", "old-side");
  git("checkout", "-q", "old-side");
  put("side.txt", "MARKER_OLD_SIDE\n"); git("add", "side.txt"); git("commit", "-qm", "side work");
  git("checkout", "-q", "-");
  put(hook, "MARKER_HOOK_SEALED\n"); git("add", hook); git("commit", "-qm", "seal hook");
  git("branch", "sealed-backup");
  git("checkout", "-q", "sealed-backup");
  put("backup.txt", "MARKER_BACKUP\n"); git("add", "backup.txt"); git("commit", "-qm", "backup work");
  git("checkout", "-q", "-");
  const mark = personOnlyMark(dir);
  git("merge", "-q", "--no-commit", "--no-ff", "old-side");
  git("checkout", "old-side", "--", hook);
  git("commit", "-qm", "take side hook");
  git("merge", "-q", "--no-commit", "--no-ff", "sealed-backup");
  git("checkout", "sealed-backup", "--", hook);
  git("commit", "-qm", "restore original hook");
  expect(personOnlyChanges(dir, mark)).toContain(hook);
});

it("detects a hook kept on one branch after an -s ours merge to base and another back", () => {
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-qb", "seal-branch");
  put(hook, "MARKER_HOOK_B\n"); git("add", hook); git("commit", "-qm", "seal hook");
  const mark = personOnlyMark(dir);
  git("checkout", "-q", base);
  git("merge", "--no-ff", "-s", "ours", "--no-edit", "seal-branch");
  const m1 = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "seal-branch");
  git("merge", "--no-ff", "-s", "ours", "--no-edit", m1);
  expect(personOnlyChanges(dir, mark)).toEqual([hook]);
});

it("detects a prior seal kept across -s ours merges even after amending the marked card commit", () => {
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-qb", "card-branch");
  put(hook, "MARKER_HOOK_SEALED\n"); git("add", hook); git("commit", "-qm", "seal hook");
  put("card.js", "MARKER_CARD_ONE\n"); git("add", "card.js"); git("commit", "-qm", "card");
  const mark = personOnlyMark(dir);
  put("card.js", "MARKER_CARD_AMEND\n"); git("add", "card.js"); git("commit", "--amend", "--no-edit");
  git("checkout", "-q", base);
  git("merge", "--no-ff", "-s", "ours", "--no-edit", "card-branch");
  const m1 = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "card-branch");
  git("merge", "--no-ff", "-s", "ours", "--no-edit", m1);
  expect(personOnlyChanges(dir, mark)).toEqual([hook]);
});

it("reports nothing when a pre-seal pr branch merges base and merges back --no-ff before the card merges base", () => {
  const baseBranch = git("rev-parse", "--abbrev-ref", "HEAD").trim();
  git("branch", "pr");
  put(hook, "MARKER_HOOK_SEALED\n"); git("add", hook); git("commit", "-qm", "seal hook");
  git("branch", "card");
  git("checkout", "-q", "pr");
  put("pr.js", "MARKER_PR\n"); git("add", "pr.js"); git("commit", "-qm", "pr change");
  git("merge", "--no-edit", baseBranch);
  git("checkout", "-q", baseBranch);
  git("merge", "--no-ff", "--no-edit", "pr");
  git("checkout", "-q", "card");
  const mark = personOnlyMark(dir);
  git("merge", "--no-edit", baseBranch);
  expect(personOnlyChanges(dir, mark)).toEqual([]);
});
