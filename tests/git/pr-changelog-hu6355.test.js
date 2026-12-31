import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bringBase, pushReviewedBranch, uncoveredCommits } from "../../src/git/pr-branch.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const identity = { name: "MARKER_AUTHOR", email: "marker@example.invalid" };
const env = { ...isolatedGitEnv(), GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email };
const initial = "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- MARKER_EXISTING_FIXED\n\n### Added\n\n- MARKER_EXISTING_ADDED\n\n## [5.62.1] - 2026-12-29\n\n### Fixed\n\n- MARKER_OLD_RELEASE\n";
let root, repo, other, origin;
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, stdio: "pipe" }).trim();
const commit = (dir, files) => {
  for (const [file, contents] of Object.entries(files)) writeFileSync(join(dir, file), contents);
  git(dir, "add", ...Object.keys(files));
  git(dir, "commit", "-qm", "test: change");
};
const addFixed = (text, entry) => text.replace("### Fixed\n\n", `### Fixed\n\n- ${entry}\n`);
const content = () => readFileSync(join(repo, "CHANGELOG.md"), "utf8");
const bring = () => bringBase({ projectDir: repo, base: "main", identity });
const publishBranch = (mode) => { if (mode === "merge") git(repo, "push", "-q", "origin", "feature"); };
const advanceBase = (files) => { commit(other, files); git(other, "push", "-q", "origin", "main"); };
const head = () => git(repo, "rev-parse", "HEAD");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-changelog-"));
  origin = join(root, "origin.git"); repo = join(root, "repo"); other = join(root, "other");
  git(root, "init", "--bare", "-q", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  commit(repo, { "CHANGELOG.md": initial, "other.txt": "MARKER_ORIGINAL\n" });
  git(repo, "push", "-q", "origin", "main");
  git(root, "clone", "-q", origin, other);
  git(repo, "checkout", "-qb", "feature");
  for (const [name, value] of Object.entries(env)) if (name.startsWith("GIT_CONFIG_")) vi.stubEnv(name, value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe.each(["rebase", "merge"])("HU-6355 bringing base by %s", (mode) => {
  it("refuses to silently discard a newly added empty section", async () => {
    const branch = addFixed(initial, "MARKER_BRANCH_FIXED").replace("## [5.62.1]", "### Security\n\n## [5.62.1]");
    commit(repo, { "CHANGELOG.md": branch }); publishBranch(mode);
    advanceBase({ "CHANGELOG.md": addFixed(initial, "MARKER_BASE_FIXED") });
    const before = head();
    const error = await bring().catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("CHANGELOG.md");
    expect(head()).toBe(before);
    expect(content()).toBe(branch);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it.each(["union", "projectdriver"])("overrides the project's %s driver only for CHANGELOG.md", async (driver) => {
    const attributes = driver === "union" ? "*.md merge=union\nCHANGELOG.md merge=union\n" : "*.md merge=projectdriver\n";
    const notes = "# Notes\n\nMARKER_NOTES_EXISTING\n";
    git(repo, "checkout", "-q", "main");
    commit(repo, { ".gitattributes": attributes, "NOTES.md": notes });
    git(repo, "push", "-q", "origin", "main");
    git(other, "pull", "-q", "--ff-only");
    git(repo, "checkout", "-q", "feature");
    git(repo, "merge", "-q", "--ff-only", "main");
    git(repo, "config", "merge.projectdriver.driver", "printf 'MARKER_PROJECT_DRIVER\\n' > %A");
    const branch = addFixed(initial, "MARKER_BRANCH_FIXED");
    commit(repo, { "CHANGELOG.md": branch, "NOTES.md": notes.replace("MARKER_NOTES_EXISTING", "MARKER_BRANCH_NOTE\nMARKER_NOTES_EXISTING") });
    publishBranch(mode);
    const released = addFixed(initial, "MARKER_BASE_FIXED").replace("## [Unreleased]\n\n", "## [Unreleased]\n\n## [5.62.2] - 2026-12-30\n\n");
    advanceBase({ "CHANGELOG.md": released, "NOTES.md": notes.replace("MARKER_NOTES_EXISTING", "MARKER_BASE_NOTE\nMARKER_NOTES_EXISTING") });
    expect(await bring()).toEqual({ moved: mode });
    const result = content();
    const [unreleased, published] = result.split("## [5.62.2] - 2026-12-30");
    expect(unreleased).toMatch(/### Fixed\n(?:\n)?- MARKER_BRANCH_FIXED/);
    expect(result.match(/MARKER_BRANCH_FIXED/g)).toHaveLength(1);
    expect(published).toBe(released.split("## [5.62.2] - 2026-12-30")[1]);
    expect(result).not.toContain("MARKER_PROJECT_DRIVER");
    const mergedNotes = readFileSync(join(repo, "NOTES.md"), "utf8");
    if (driver === "union") {
      expect(mergedNotes).toContain("MARKER_BRANCH_NOTE");
      expect(mergedNotes).toContain("MARKER_BASE_NOTE");
    } else expect(mergedNotes).toContain("MARKER_PROJECT_DRIVER");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("keeps independent entries exactly once in their sections and leaves a reviewable result", async () => {
    const branch = addFixed(initial, "MARKER_BRANCH_FIXED").replace("### Added\n\n", "### Added\n\n- MARKER_BRANCH_ADDED\n");
    const base = addFixed(initial, "MARKER_BASE_FIXED").replace("### Added\n\n", "### Added\n\n- MARKER_BASE_ADDED\n");
    commit(repo, { "CHANGELOG.md": branch }); publishBranch(mode);
    advanceBase({ "CHANGELOG.md": base });
    expect(await bring()).toEqual({ moved: mode });
    const result = content();
    const fixed = result.split("### Fixed\n")[1].split("### Added")[0];
    const added = result.split("### Added\n")[1].split("## [5.62.1]")[0];
    for (const entry of ["MARKER_BRANCH_FIXED", "MARKER_BASE_FIXED", "MARKER_EXISTING_FIXED"]) expect(fixed.match(new RegExp(entry, "g"))).toHaveLength(1);
    for (const entry of ["MARKER_BRANCH_ADDED", "MARKER_BASE_ADDED", "MARKER_EXISTING_ADDED"]) expect(added.match(new RegExp(entry, "g"))).toHaveLength(1);
    expect(result).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect((await uncoveredCommits({ projectDir: repo, base: "main" })).length).toBeGreaterThan(0);
    expect((await pushReviewedBranch({ projectDir: repo, branch: "feature", base: "main" })).pushed).toBe(false);
  });

  it.each([false, true])("keeps branch entries unreleased after publication (base adds entry: %s)", async (baseAdds) => {
    commit(repo, { "CHANGELOG.md": addFixed(initial, "MARKER_BRANCH_FIXED") }); publishBranch(mode);
    const released = (baseAdds ? addFixed(initial, "MARKER_BASE_FIXED") : initial).replace("## [Unreleased]\n\n", "## [Unreleased]\n\n## [5.62.2] - 2026-12-30\n\n");
    advanceBase({ "CHANGELOG.md": released });
    expect(await bring()).toEqual({ moved: mode });
    const result = content();
    const [unreleased, published] = result.split("## [5.62.2] - 2026-12-30");
    expect(unreleased).toMatch(/### Fixed\n(?:\n)?- MARKER_BRANCH_FIXED/);
    expect(result.match(/MARKER_BRANCH_FIXED/g)).toHaveLength(1);
    expect(published).toBe(released.split("## [5.62.2] - 2026-12-30")[1]);
    expect(result).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it.each(["edit", "delete"])("refuses a conflicting %s of an existing line and names the conflicting lines", async (change) => {
    const replacement = change === "edit" ? "- MARKER_BRANCH_EDIT" : "";
    commit(repo, { "CHANGELOG.md": initial.replace("- MARKER_EXISTING_FIXED", replacement) }); publishBranch(mode);
    advanceBase({ "CHANGELOG.md": initial.replace("- MARKER_EXISTING_FIXED", "- MARKER_BASE_EDIT") });
    const before = head();
    const error = await bring().catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("CHANGELOG.md");
    expect(error.message).toMatch(/MARKER_EXISTING_FIXED|MARKER_BASE_EDIT|MARKER_BRANCH_EDIT|line\s*\d/i);
    expect(head()).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it.each([false, true])("aborts all conflicts when another file conflicts (changelog also conflicts: %s)", async (changelogConflict) => {
    const branch = { "other.txt": "MARKER_BRANCH_OTHER\n" };
    const base = { "other.txt": "MARKER_BASE_OTHER\n" };
    if (changelogConflict) {
      branch["CHANGELOG.md"] = addFixed(initial, "MARKER_BRANCH_FIXED");
      base["CHANGELOG.md"] = addFixed(initial, "MARKER_BASE_FIXED");
    }
    commit(repo, branch); publishBranch(mode); advanceBase(base);
    const before = head();
    const error = await bring().catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("other.txt");
    if (changelogConflict) expect(error.message).toContain("CHANGELOG.md");
    expect(head()).toBe(before);
    expect(content()).toBe(branch["CHANGELOG.md"] ?? initial);
    expect(readFileSync(join(repo, "other.txt"), "utf8")).toBe(branch["other.txt"]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});
