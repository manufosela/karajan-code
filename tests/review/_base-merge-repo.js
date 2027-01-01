// HU-6379: the repository the committed-base-merge suites share, with a remote base and a branch that merges it.
// The mocks are registered here, so a suite imports this file before anything of src/.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

export const reviewer = vi.fn();
export const sonar = vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] }));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...args) => reviewer(...args) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: (...args) => sonar(...args) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

/** The repository of the running test: a live binding, set anew before each one. */
export let dir;
export const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
export const write = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
export const commit = (files, message) => {
  for (const [file, content] of Object.entries(files)) write(file, content);
  git("add", "--", ...Object.keys(files));
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD").trim();
};
export const merge = ({ conflict = true, remote = true, extra = false } = {}) => {
  git("checkout", "-qb", "feature");
  commit({ [conflict ? "CHANGELOG.md" : "branch.md"]: "MARKER_BRANCH\n" }, "feature");
  git("checkout", "-q", "main");
  const base = commit({ ...(conflict ? { "CHANGELOG.md": "MARKER_BASE_CHANGE\n" } : {}), "src/upstream.js": "const MARKER_UPSTREAM = 1;\n" }, "base");
  if (remote) git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-q", "feature");
  try { git("merge", "--no-commit", "--no-ff", "main"); } catch (error) { if (!conflict) throw error; }
  if (conflict) { write("CHANGELOG.md", "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\n"); git("add", "CHANGELOG.md"); }
  if (extra) { write("src/manual.js", "const MARKER_MANUAL_OTHER = 1;\n"); git("add", "src/manual.js"); }
  git("commit", "-qm", "merge base");
  return git("rev-parse", "HEAD").trim();
};
export const binaryMerge = (position = "alone", takeBase = false, codeConflict = false) => {
  commit({ "image.bin": "MARKER_INITIAL\0", ...(codeConflict ? { "src/a.js": "MARKER_INITIAL\n" } : {}) }, "prepare");
  git("checkout", "-qb", "feature");
  commit({ "image.bin": "MARKER_BRANCH\0", ...(codeConflict ? { "src/a.js": "MARKER_BRANCH\n" } : {}) }, "feature");
  const from = git("rev-parse", "HEAD").trim(); if (position === "below") commit({ "work.md": "MARKER_WORK\n" }, "below");
  git("checkout", "-q", "main");
  const base = commit({ "image.bin": "MARKER_BASE\0", "src/upstream.js": "MARKER_UPSTREAM\n", ...(codeConflict ? { "src/a.js": "MARKER_BASE\n" } : {}) }, "base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-q", "feature");
  try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
  git("checkout", takeBase ? "--theirs" : "--ours", "--", "image.bin");
  if (codeConflict) git("checkout", "--ours", "--", "src/a.js");
  git("add", "image.bin", ...(codeConflict ? ["src/a.js"] : []));
  git("commit", "-qm", "merge");
  const oid = git("rev-parse", "HEAD").trim();
  if (position === "above") commit({ "work.md": "MARKER_WORK\n" }, "above");
  return { from, oid, tip: git("rev-parse", "HEAD").trim() };
};
export const run = async (range) => reviewGateCommand({ config: { projectDir: dir }, flags: { range }, logger: { info() {}, warn() {}, error() {} } });

/** Registers the setup and cleanup of each test of the suite that calls it. */
export function useBaseMergeRepo() {
  const cwd = process.cwd();
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6379-")));
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    commit({ "CHANGELOG.md": "MARKER_INITIAL\n" }, "initial");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    process.chdir(dir);
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    reviewer.mockImplementation(async ({ projectDir, diff, sonar: evidence, rag, ui, merge: binding, range }) => saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "codex", issues: [], sonar: evidence, rag, ui, ...(binding ? { merge: binding } : {}), ...(range ? { range } : {}) }));
  });
  afterEach(() => {
    process.chdir(cwd);
    process.exitCode = 0;
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
