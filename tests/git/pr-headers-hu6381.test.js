import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pushReviewedBranch } from "../../src/git/pr-branch.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let root, repo, origin, output, sequence;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe", env: { ...isolatedGitEnv(), GIT_AUTHOR_NAME: "MARKER_AUTHOR", GIT_AUTHOR_EMAIL: "marker@example.test", GIT_COMMITTER_NAME: "MARKER_AUTHOR", GIT_COMMITTER_EMAIL: "marker@example.test" } });
const put = (path, data) => { const p = join(repo, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); };
const config = () => put(".commitlintrc.json", JSON.stringify({ extends: ["@commitlint/config-conventional"] }));
const commit = async (header, ...options) => {
  const file = `change-${sequence++}.txt`; put(file, "MARKER_CHANGE\n"); git("add", file); git("commit", "-qm", header, ...options);
  const sha = git("rev-parse", "HEAD").trim(); await saveVerdict(repo, git("diff", `${sha}^`, sha), { verdict: "approved", reviewer: "codex" }); return sha;
};
const push = (convention) => pushReviewedBranch({ projectDir: repo, branch: "feat/demo", base: "main", convention });
const remote = () => git("ls-remote", "origin");
const lint = (script) => { put("node_modules/.bin/commitlint", `#!/bin/sh\n${script}\n`); chmodSync(join(repo, "node_modules/.bin/commitlint"), 0o755); };
const advanceRemote = () => {
  const clone = join(root, "other");
  execFileSync("git", ["clone", "-q", "-b", "feat/demo", origin, clone], { env: isolatedGitEnv() });
  writeFileSync(join(clone, "remote.txt"), "MARKER_REMOTE\n");
  const env = { ...isolatedGitEnv(), GIT_AUTHOR_NAME: "MARKER_AUTHOR", GIT_AUTHOR_EMAIL: "marker@example.test", GIT_COMMITTER_NAME: "MARKER_AUTHOR", GIT_COMMITTER_EMAIL: "marker@example.test" };
  execFileSync("git", ["-C", clone, "add", "remote.txt"], { env });
  execFileSync("git", ["-C", clone, "commit", "-qm", "feat: remote change"], { env });
  execFileSync("git", ["-C", clone, "push", "-q", "origin", "HEAD:refs/heads/other"], { env });
  return execFileSync("git", ["-C", clone, "rev-parse", "HEAD"], { encoding: "utf8", env }).trim();
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-hu6381-pr-")); repo = join(root, "repo"); origin = join(root, "origin.git"); sequence = 0;
  mkdirSync(repo); execFileSync("git", ["init", "--bare", "-q", "-b", "main", origin]);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null"); vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null"); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1"); vi.stubEnv("KJ_PRIVACY_CONFIG", join(root, "none.yml"));
  git("init", "-q", "-b", "main"); git("remote", "add", "origin", origin); put(".gitignore", ".karajan/\nnode_modules/\n"); git("add", ".gitignore"); git("commit", "-qm", "chore: base"); git("push", "-q", "origin", "main"); git("checkout", "-qb", "feat/demo");
  config(); output = []; for (const method of ["log", "warn", "error"]) vi.spyOn(console, method).mockImplementation((...args) => output.push(args.join(" ")));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe("HU-6381 PR headers", () => {
  it("refuses an unpublished verbatim header with a trailing space", async () => {
    const sha = await commit("feat: valid ", "--cleanup=verbatim"); const before = remote();
    const error = await push().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(error.message).toContain(sha.slice(0, 7));
    expect(error.message).toContain("header-trim"); expect(remote()).toBe(before);
  });
  it("passes a verbatim trailing space to installed commitlint", async () => {
    lint('while [ "$#" -gt 0 ]; do if [ "$1" = "--edit" ]; then shift; if grep -q " $" "$1"; then echo MARKER_TRAILING_SPACE >&2; exit 1; fi; exit 0; fi; shift; done; exit 0');
    await commit("feat: valid ", "--cleanup=verbatim"); const before = remote();
    await expect(push()).rejects.toThrow(/MARKER_TRAILING_SPACE/); expect(remote()).toBe(before);
  });
  it("refuses an unpublished invalid header before push and explains rewording", async () => {
    const header = "feat: Uppercase subject"; const sha = await commit(header); const before = remote();
    const error = await push().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(error.message).toContain(sha.slice(0, 7)); expect(error.message).toContain(header);
    expect(error.message).toMatch(/subject-case/); expect(error.message).toMatch(/reword/i); expect(error.message).toMatch(/force/i); expect(remote()).toBe(before);
  });
  it("uses installed commitlint and stops before push with its reason", async () => {
    lint("echo MARKER_LINT_REASON >&2; exit 1"); await commit("feat: valid"); const before = remote();
    await expect(push()).rejects.toThrow(/MARKER_LINT_REASON/); expect(remote()).toBe(before);
  });
  it("skips merge headers", async () => {
    await commit("feat: valid"); git("checkout", "-q", "main"); put("base.txt", "MARKER_BASE\n"); git("add", "base.txt"); git("commit", "-qm", "chore: base update"); git("push", "-q", "origin", "main"); git("checkout", "-q", "feat/demo"); git("merge", "--no-ff", "-qm", "MARKER_BAD_MERGE", "main");
    expect((await push()).pushed).toBe(true);
  });
  it("skips published invalid commits but refuses new invalid commits", async () => {
    await commit("feat: Published uppercase"); git("push", "-q", "origin", "HEAD:refs/heads/feat/demo"); await commit("feat: valid");
    expect((await push()).pushed).toBe(true);
    const before = remote(); const sha = await commit("feat: New uppercase"); const error = await push().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(error.message).toContain(sha.slice(0, 7)); expect(error.message).toMatch(/subject-case/); expect(remote()).toBe(before);
  });
  it("warns and pushes when a JavaScript config cannot be checked", async () => {
    rmSync(join(repo, ".commitlintrc.json")); put("commitlint.config.js", "module.exports = {};\n"); await commit("feat: Uppercase");
    const sha = git("rev-parse", "HEAD").trim(); const result = await push();
    expect(result.pushed).toBe(true);
    const details = output.join("\n");
    expect(details).toContain("commitlint.config.js");
    expect(details).toMatch(/not check|cannot|unable|unread/i);
    expect(details).toMatch(/not installed/i);
    expect(details).toMatch(/cannot be read/i);
    expect(remote()).toContain(`${sha}\trefs/heads/feat/demo`);
  });
  it("pushes any header when no config exists", async () => {
    rmSync(join(repo, ".commitlintrc.json")); await commit("MARKER arbitrary header"); expect((await push()).pushed).toBe(true);
  });
  it.each([["project", false, true], ["project", true, true], ["conventional", false, false], ["free", false, false]])("handles missing config for %s with installed=%s", async (convention, installed, warns) => {
    rmSync(join(repo, ".commitlintrc.json")); if (installed) lint("exit 0");
    await commit("feat: valid");
    expect((await push(convention)).pushed).toBe(true);
    if (warns) expect(output.join("\n")).toMatch(/config.*(none|no |not found)|finds none/i);
    else expect(output.join("\n")).not.toMatch(/config.*(none|no |not found)|finds none/i);
  });
  it("does not refuse a published header behind an unfetched remote tip", async () => {
    await commit("feat: Published uppercase"); git("push", "-q", "origin", "HEAD:refs/heads/feat/demo");
    advanceRemote(); const before = remote();
    expect((await push()).pushed).toBe(true);
    expect(remote()).toBe(before);
  });
  it("names only the unpublished refusal when a remote tip is unfetched", async () => {
    const published = await commit("feat: Published uppercase"); git("push", "-q", "origin", "HEAD:refs/heads/feat/demo");
    advanceRemote(); const own = await commit("feat: New uppercase"); const before = remote();
    const error = await push().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(error.message).toContain(own.slice(0, 7));
    expect(error.message).not.toContain(published.slice(0, 7)); expect(error.message).toMatch(/subject-case/); expect(remote()).toBe(before);
  });
  it("does not fetch an unknown remote tip when no header is refused", async () => {
    await commit("feat: valid"); git("push", "-q", "origin", "HEAD:refs/heads/feat/demo");
    const tip = advanceRemote(); const before = remote();
    expect(() => git("cat-file", "-e", `${tip}^{commit}`)).toThrow();
    expect((await push()).pushed).toBe(true);
    expect(() => git("cat-file", "-e", `${tip}^{commit}`)).toThrow(); expect(remote()).toBe(before);
  });
  it.each(["fixup! x", 'Revert "x"'])("ignores %s", async (header) => {
    await commit(header); expect((await push()).pushed).toBe(true);
  });
});
