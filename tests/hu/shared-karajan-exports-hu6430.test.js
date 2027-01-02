import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { unstagedTracked, unstagedTrackedNote } from "../../src/git/pr-branch.js";
import { recordPendingSeal, withoutKjWrites } from "../../src/harden/pending-seal.js";
import { recordOwned } from "../../src/environment/contract-ownership.js";
import { bitsChangedSince, changedSince, leftUnchanged, stageWithWaiting, treeMark, treeSnapshot, unstageByName } from "../../src/hu/card-cycle.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { lstatOf } from "../../src/utils/plain-dir.js";
import { KJ_STATE_PATHS } from "../../src/hu/lane-kj-state.js";
import { LOCAL_ARTIFACTS, sharedByContract, sharedByRule } from "../../src/review/gate-gitignore.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";

let dir;
const adr = ".karajan/adrs/0001-example.md";
const hook = ".karajan/hooks/pre-commit";
const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-exports-")));
  git("init", "-q");
  put(adr, "MARKER_ADR_BASE\n"); put(hook, "MARKER_HOOK_BASE\n");
  put(".karajan/policy.yml", "sealed_files:\n  - .karajan/custom.md\n");
  put(".karajan/custom.md", "MARKER_CUSTOM_BASE\n");
  git("add", "-A"); git("commit", "-qm", "base");
});
afterEach(() => removeFolder(dir));

it.each([hook, ".github/workflows/kj-quality.yml"])("counts a changed executable bit on pending %s with core.fileMode disabled", (file) => {
  git("config", "core.fileMode", "false");
  put(file, "MARKER_PENDING_MODE\n"); fs.chmodSync(path.join(dir, file), 0o644); recordPendingSeal(dir, [file]);
  const before = treeSnapshot(dir), mark = treeMark(dir);
  fs.chmodSync(path.join(dir, file), 0o755);
  expect(changedSince(dir, before)).toContain(file);
  expect(leftUnchanged(dir, mark)).toBe(false);
  recordPendingSeal(dir, [file]);
  expect(changedSince(dir, before)).not.toContain(file);
});

it("counts a changed executable bit on an owned contract with core.fileMode disabled", async () => {
  const file = "AGENTS.md"; git("config", "core.fileMode", "false");
  put(file, "MARKER_OWNED_MODE\n"); fs.chmodSync(path.join(dir, file), 0o644); await recordOwned(dir, [file]);
  const before = treeSnapshot(dir), mark = treeMark(dir);
  fs.chmodSync(path.join(dir, file), 0o755);
  expect(changedSince(dir, before)).toContain(file);
  expect(leftUnchanged(dir, mark)).toBe(false);
});

it("counts a changed executable bit on a committed pending workflow with core.fileMode disabled", () => {
  const file = ".github/workflows/kj-quality.yml", normal = "src/normal.js";
  put(file, "MARKER_WORKFLOW_COMMITTED\n"); fs.chmodSync(path.join(dir, file), 0o644);
  put(normal, "export const MARKER_NORMAL = 1;\n"); fs.chmodSync(path.join(dir, normal), 0o644);
  git("add", file, normal); git("commit", "-qm", "committed workflow and src");
  git("config", "core.fileMode", "false");
  recordPendingSeal(dir, [file]);
  const before = treeSnapshot(dir), mark = treeMark(dir);
  fs.chmodSync(path.join(dir, file), 0o755); fs.chmodSync(path.join(dir, normal), 0o755);
  expect(changedSince(dir, before)).toContain(file);
  expect(changedSince(dir, before)).not.toContain(normal);
  expect(leftUnchanged(dir, mark)).toBe(false);
  recordPendingSeal(dir, [file]);
  expect(changedSince(dir, before)).not.toContain(file);
});

it("counts a changed executable bit on a committed owned contract with core.fileMode disabled", async () => {
  const file = "AGENTS.md", normal = "src/normal.js";
  put(file, "MARKER_AGENTS_COMMITTED\n"); fs.chmodSync(path.join(dir, file), 0o644);
  put(normal, "export const MARKER_NORMAL = 1;\n"); fs.chmodSync(path.join(dir, normal), 0o644);
  git("add", file, normal); git("commit", "-qm", "committed contract and src");
  git("config", "core.fileMode", "false");
  await recordOwned(dir, [file]);
  const before = treeSnapshot(dir), mark = treeMark(dir);
  fs.chmodSync(path.join(dir, file), 0o755); fs.chmodSync(path.join(dir, normal), 0o755);
  expect(changedSince(dir, before)).toContain(file);
  expect(changedSince(dir, before)).not.toContain(normal);
  expect(leftUnchanged(dir, mark)).toBe(false);
});

it("ignores a changed executable bit on a committed normal src file with core.fileMode disabled", () => {
  const normal = "src/normal.js";
  put(normal, "export const MARKER_NORMAL = 1;\n"); fs.chmodSync(path.join(dir, normal), 0o644);
  git("add", normal); git("commit", "-qm", "committed src");
  git("config", "core.fileMode", "false");
  const before = treeSnapshot(dir), mark = treeMark(dir);
  fs.chmodSync(path.join(dir, normal), 0o755);
  expect(changedSince(dir, before)).not.toContain(normal);
  expect(leftUnchanged(dir, mark)).toBe(true);
});

it("bitsChangedSince reports +x and -x for committed contract files under core.fileMode false, and ignores src and new executable contract files", () => {
  const contract = "AGENTS.md", normal = "src/normal.js", fresh = "CLAUDE.md";
  put(contract, "MARKER_AGENTS_BASE\n"); fs.chmodSync(path.join(dir, contract), 0o644);
  put(normal, "export const MARKER_NORMAL = 1;\n"); fs.chmodSync(path.join(dir, normal), 0o644);
  git("add", contract, normal); git("commit", "-qm", "committed 0644");
  git("config", "core.fileMode", "false");
  const beforePlus = treeSnapshot(dir);
  fs.chmodSync(path.join(dir, contract), 0o755);
  fs.chmodSync(path.join(dir, normal), 0o755);
  put(fresh, "MARKER_NEW_CONTRACT\n"); fs.chmodSync(path.join(dir, fresh), 0o755);
  expect(bitsChangedSince(dir, beforePlus, [contract, normal, fresh])).toEqual([[contract, "+x"]]);

  git("add", "--chmod=+x", contract); git("commit", "-qm", "committed 0755");
  const beforeMinus = treeSnapshot(dir);
  fs.chmodSync(path.join(dir, contract), 0o644);
  expect(bitsChangedSince(dir, beforeMinus, [contract])).toEqual([[contract, "-x"]]);
});

it("unstageByName returns [[path, '+x']] when core.fileMode is false and [] when true", () => {
  const script = "src/script.js";
  put(script, "export const MARKER_SCRIPT = 1;\n"); fs.chmodSync(path.join(dir, script), 0o644);
  git("add", script); git("commit", "-qm", "committed script");

  git("config", "core.fileMode", "false");
  git("update-index", "--chmod=+x", script);
  expect(unstageByName(dir, [script])).toEqual([[script, "+x"]]);
  expect(git("diff", "--cached", "--name-only").trim()).toBe("");

  git("config", "core.fileMode", "true");
  git("update-index", "--chmod=+x", script);
  expect(unstageByName(dir, [script])).toEqual([]);
  expect(git("diff", "--cached", "--name-only").trim()).toBe("");
});

it("stageWithWaiting restores waitingBits +x on unstaged 0644 file and preserves a later update-index --chmod=-x", () => {
  const contract = "AGENTS.md", card = "HU-6430";
  put(contract, "MARKER_AGENTS_BASE\n"); fs.chmodSync(path.join(dir, contract), 0o644);
  git("add", contract); git("commit", "-qm", "committed agents");
  git("config", "core.fileMode", "false");
  put(contract, "MARKER_AGENTS_EDITED\n"); fs.chmodSync(path.join(dir, contract), 0o644);
  appendCardEvent(dir, card, { waiting: [contract], waitingBits: [[contract, "+x"]] });

  stageWithWaiting(dir, card, []);
  expect(git("ls-files", "--stage", "--", contract).trim()).toMatch(/^100755 /);

  git("update-index", "--chmod=-x", contract);
  stageWithWaiting(dir, card, []);
  expect(git("ls-files", "--stage", "--", contract).trim()).toMatch(/^100644 /);
});

it("handles a pending workflow whose parent becomes a regular file", () => {
  const file = ".github/workflows/kj-quality.yml";
  put(file, "MARKER_WORKFLOW\n"); recordPendingSeal(dir, [file]);
  const before = treeSnapshot(dir);
  fs.rmSync(path.join(dir, ".github"), { recursive: true }); put(".github", "MARKER_REPLACEMENT\n");
  expect(() => changedSince(dir, before)).not.toThrow();
  expect(changedSince(dir, before)).toContain(file);
});

it("lstats missing paths and paths below a regular file as absent, and propagates other errors", () => {
  const file = path.join(dir, "regular"); fs.writeFileSync(file, "MARKER_FILE\n");
  expect(lstatOf(path.join(dir, "missing"))).toBeUndefined();
  expect(lstatOf(path.join(file, "child"))).toBeUndefined();
  expect(lstatOf(file).isFile()).toBe(true);
  const error = Object.assign(new Error("MARKER_IO_ERROR"), { code: "EIO" });
  const spy = vi.spyOn(fs, "lstatSync").mockImplementation(() => { throw error; });
  try { expect(() => lstatOf(file)).toThrow(error); } finally { spy.mockRestore(); }
});

it("detects a coder edit to an owned uncommitted ADR but not an unchanged one", async () => {
  put(adr, "MARKER_ADR_OWNED\n"); await recordOwned(dir, [adr]);
  const before = treeSnapshot(dir);
  expect(changedSince(dir, before)).not.toContain(adr);
  put(adr, "MARKER_ADR_CODER\n");
  expect(changedSince(dir, before)).toContain(adr);
});

it("detects an edited tracked atril lock but excludes one still owned by kj", async () => {
  const lock = ".karajan/atril.lock.json";
  put(lock, "MARKER_LOCK_BASE\n"); git("add", lock); git("commit", "-qm", "lock");
  const before = treeSnapshot(dir);
  put(lock, "MARKER_LOCK_CODER\n");
  expect(changedSince(dir, before)).toContain(lock);
});

it("does not count a tracked atril lock written and recorded by kj", async () => {
  const lock = ".karajan/atril.lock.json";
  put(lock, "MARKER_LOCK_BASE\n"); git("add", lock); git("commit", "-qm", "lock");
  const before = treeSnapshot(dir);
  put(lock, "MARKER_LOCK_OWNED\n");
  await recordOwned(dir, [lock]);
  expect(changedSince(dir, before)).not.toContain(lock);
});

it("names tracked shared and pending seal changes left outside the index", async () => {
  put(adr, "MARKER_ADR_EDIT\n"); put(hook, "MARKER_HOOK_PENDING\n");
  recordPendingSeal(dir, [hook]);
  const files = await unstagedTracked(dir);
  expect(files).toEqual(expect.arrayContaining([adr, hook]));
  expect(unstagedTrackedNote(files)).toContain(adr);
  expect(unstagedTrackedNote(files)).toContain(hook);
  expect(unstagedTrackedNote(files)).toMatch(/not staged/i);
});

it("excludes kj-owned pending seal and lock files but keeps shared work", () => {
  put(hook, "MARKER_HOOK_PENDING\n"); recordPendingSeal(dir, [hook]);
  expect(withoutKjWrites(dir, [hook, ".karajan/atril.lock.json", adr])).toEqual([adr]);
});

it("keeps a pending workflow when git update-index --chmod=+x changes its staged mode with core.fileMode false", () => {
  const file = ".github/workflows/kj-quality.yml";
  git("config", "core.fileMode", "false");
  put(file, "MARKER_WORKFLOW_CHMOD\n"); fs.chmodSync(path.join(dir, file), 0o644);
  git("add", file);
  recordPendingSeal(dir, [file]);
  expect(withoutKjWrites(dir, [file])).toEqual([]);
  git("update-index", "--chmod=+x", file);
  expect(withoutKjWrites(dir, [file])).toEqual([file]);
});

it("classifies shared ADRs and runtime paths according to the contract", () => {
  expect(sharedByContract(adr)).toBe(true);
  expect(sharedByContract(".karajan/adrs/0002-new.md")).toBe(true);
  expect(sharedByContract(".karajan/reviews/review.json")).toBe(false);
  expect(LOCAL_ARTIFACTS).toEqual(expect.arrayContaining([".karajan/harness/", ".karajan/reviews/", ".karajan/rag.db"]));
  expect(KJ_STATE_PATHS).toEqual(expect.arrayContaining([".karajan/traces/", ".karajan/handoffs/", ".karajan/rag.db"]));
  expect(KJ_STATE_PATHS).toContain(".karajan/traces/");
});

it("classifies repository ignore rules with sharedByRule", () => {
  expect(sharedByRule(".gitignore", "!.karajan/team-docs/")).toBe(true);
  expect(sharedByRule(".gitignore", "!\\.karajan/team-docs/")).toBe(true);
  expect(sharedByRule(".gitignore", "!.karajan\\/team-docs/")).toBe(true);
  expect(sharedByRule(".gitignore", "!\\.karajan\\/team-docs/")).toBe(true);
  expect(sharedByRule(".gitignore", "!\\.karajan/\\*.md")).toBe(true);
  expect(sharedByRule(".karajan/.gitignore", "!team-docs/")).toBe(true);
  expect(sharedByRule(".karajan/.gitignore", "!team-docs/*.md")).toBe(true);
  expect(sharedByRule(".gitignore", "!.karajan/**/guide.md")).toBe(true);
  expect(sharedByRule(".gitignore", "!.karajan/\\[draft\\].md")).toBe(true);
  expect(sharedByRule(".gitignore", "!.karajan/")).toBe(false);
  expect(sharedByRule(".gitignore", "!\\.karajan/")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/*")).toBe(false);
  expect(sharedByRule(".gitignore", "!\\.karajan/*")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/**")).toBe(false);
  expect(sharedByRule(".gitignore", "!*.md")).toBe(false);
  expect(sharedByRule(".karajan/.gitignore", "!*.md")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/*.md")).toBe(false);
  expect(sharedByRule(".gitignore", "!\\.karajan/*.md")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/**/*.md")).toBe(false);
  expect(sharedByRule(".karajan/.gitignore", "![a-z]*")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/team-*")).toBe(false);
  expect(sharedByRule(".gitignore", "!.karajan/kj.config.yml")).toBe(false);
  expect(sharedByRule(".gitignore", ".karajan/team-docs/")).toBe(false);
  expect(sharedByRule(".git/info/exclude", "!.karajan/team-docs/")).toBe(false);
  expect(sharedByRule(path.join(dir, ".gitignore"), "!.karajan/team-docs/")).toBe(false);
});
