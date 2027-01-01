import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { worktreeCommand } from "../../src/commands/worktree.js";

let root, clone, peer, remote;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const identity = (dir) => { git(dir, "config", "user.name", "Tester"); git(dir, "config", "user.email", "tester@example.test"); };
const commit = (dir, file) => {
  fs.writeFileSync(path.join(dir, file), `${file}\n`);
  git(dir, "add", file); git(dir, "commit", "-qm", file);
  return git(dir, "rev-parse", "HEAD");
};
const run = (action, slug = "lane", flags = {}) => worktreeCommand({
  config: { projectDir: clone }, action, args: [slug], flags, cardChecked: true,
  deps: { setupLane: async () => ({}), stopBootstrap: async () => ({}) },
});
const output = (spy) => spy.mock.calls.map((args) => args.join(" ")).join("\n");
const namedHash = (text, hash) => (text.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((part) => hash.startsWith(part));
const offline = () => git(clone, "remote", "set-url", "origin", path.join(root, "missing-remote"));
const pushMain = () => { const head = commit(peer, "remote.txt"); git(peer, "push", "-q", "origin", "main"); return head; };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-fetch-base-")));
  remote = path.join(root, "remote.git"); clone = path.join(root, "clone"); peer = path.join(root, "peer");
  git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
  git(root, "clone", "-q", remote, clone); identity(clone);
  commit(clone, "initial.txt"); git(clone, "push", "-q", "-u", "origin", "main");
  git(root, "clone", "-q", remote, peer); identity(peer);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

const allOutput = () => [console.log, console.info, console.warn, console.error].map(output).join("\n");

describe("HU-6384: worktree fetches its base", () => {
  it("starts at the latest remote main and refreshes the tracking ref", async () => {
    const latest = pushMain();
    const lane = await run("start");
    expect(git(lane.path, "rev-parse", "HEAD")).toBe(latest);
    expect(git(clone, "rev-parse", "refs/remotes/origin/main")).toBe(latest);
  });

  it("names the base and the commit actually used", async () => {
    const lane = await run("start");
    const head = git(lane.path, "rev-parse", "HEAD");
    expect(allOutput()).toContain("origin/main");
    expect(namedHash(allOutput(), head)).toBe(true);
  });

  it("fetches the explicitly selected base branch", async () => {
    git(peer, "checkout", "-qb", "epic/x");
    commit(peer, "epic.txt"); git(peer, "push", "-q", "origin", "epic/x");
    git(clone, "fetch", "-q", "origin", "epic/x:refs/remotes/origin/epic/x");
    const latest = commit(peer, "epic-next.txt"); git(peer, "push", "-q", "origin", "epic/x");
    const lane = await run("start", "lane", { base: "epic/x" });
    expect(git(lane.path, "rev-parse", "HEAD")).toBe(latest);
  });

  it("starts from the cached ref and explains an unreachable remote", async () => {
    const cached = git(clone, "rev-parse", "origin/main"); offline();
    const lane = await run("start");
    expect(git(lane.path, "rev-parse", "HEAD")).toBe(cached);
    expect(namedHash(allOutput(), cached)).toBe(true);
    expect(allOutput()).toMatch(/(?:old|stale|lag|outdated)/i);
    expect(allOutput()).toMatch(/(?:does not exist|not a git repository|could not read)/i);
  });

  it("fetches a remote merge before deleting the merged lane branch", async () => {
    const lane = await run("start");
    commit(lane.path, "lane.txt");
    git(lane.path, "push", "-q", "origin", "HEAD:refs/heads/feat/lane");
    git(peer, "fetch", "-q", "origin", "feat/lane:refs/remotes/origin/feat/lane");
    git(peer, "merge", "-q", "--no-ff", "-m", "merge lane", "origin/feat/lane");
    git(peer, "push", "-q", "origin", "main");
    const result = await run("done");
    expect(result.merged).toBe(true);
    expect(result.branchDeleted).toBe(true);
    expect(fs.existsSync(lane.path)).toBe(false);
    expect(git(clone, "branch", "--list", "feat/lane")).toBe("");
    expect(allOutput()).toMatch(/merged/i);
  });

  it("keeps unmerged work and explains an unreachable remote on done", async () => {
    const lane = await run("start"); commit(lane.path, "lane.txt"); offline();
    const result = await run("done");
    expect(fs.existsSync(lane.path)).toBe(false);
    expect(result.branchDeleted).toBe(false);
    expect(git(clone, "branch", "--list", "feat/lane")).toContain("feat/lane");
    expect(allOutput()).toMatch(/(?:old|stale|lag|outdated)/i);
    expect(allOutput()).toMatch(/(?:does not exist|not a git repository|could not read)/i);
  });

  it("uses local main without a fetch failure when there is no remote", async () => {
    git(clone, "remote", "remove", "origin");
    const head = git(clone, "rev-parse", "main");
    const lane = await run("start");
    expect(git(lane.path, "rev-parse", "HEAD")).toBe(head);
    expect(allOutput()).toMatch(/local main.*may lag/i);
    const result = await run("done");
    expect(result.branchDeleted).toBe(true);
    expect(allOutput()).not.toMatch(/fetch (?:failed|failure)/i);
  });

  it.each([false, true])("keeps progress on stderr with offline=%s", async (unreachable) => {
    if (unreachable) offline();
    const lane = await run("start", "lane", { progressOnStderr: true });
    const head = git(lane.path, "rev-parse", "HEAD");
    const stderr = [console.error, console.warn].map(output).join("\n");
    expect(console.log).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
    expect(namedHash(stderr, head)).toBe(true);
    if (unreachable) {
      expect(stderr).toMatch(/(?:old|stale|lag|outdated)/i);
      expect(stderr).toMatch(/(?:does not exist|not a git repository|could not read)/i);
    }
  });

  it("refreshes main even when the configured fetch refspec excludes it", async () => {
    git(peer, "checkout", "-qb", "other"); git(peer, "push", "-q", "origin", "other");
    git(clone, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
    git(peer, "checkout", "-q", "main");
    const latest = pushMain();
    const lane = await run("start");
    expect(git(lane.path, "rev-parse", "HEAD")).toBe(latest);
    expect(git(clone, "rev-parse", "refs/remotes/origin/main")).toBe(latest);
  });
});
