import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONTRACT_BLOCK, ensureContractBlockPresent, excludeUncommittedBlock } from "../../src/review/gate-gitignore.js";

let root;
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const put = (dir, file, content = "MARKER_CONTENT_HU6392\n") => {
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
};
const repo = () => {
  root = mkdtempSync(path.join(tmpdir(), "kj-exclude-hu6392-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "MARKER_USER_HU6392");
  git(root, "config", "user.email", "marker@example.invalid");
  put(root, "package.json", "{}\n");
  return root;
};
const commit = (dir, ...files) => {
  git(dir, "add", ...files);
  git(dir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "initial");
};
const exclude = (dir) => path.resolve(dir, git(dir, "rev-parse", "--git-path", "info/exclude"));
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = undefined; });

describe("excludeUncommittedBlock (HU-6392)", () => {
  it("shares the uncommitted block with a lane without changing or staging the person's file", async () => {
    const main = repo();
    put(main, ".gitignore", "MARKER_PERSON_HU6392\r\n");
    await ensureContractBlockPresent(main);
    const before = readFileSync(path.join(main, ".gitignore"));
    commit(main, "package.json");
    const result = await excludeUncommittedBlock(main);
    const lane = `${main}-lane`;
    git(main, "worktree", "add", "-qb", "lane", lane);
    try {
      for (const file of [".karajan/identity.local.yml", ".karajan/rag.db", ".karajan/rag.db-wal", ".karajan/rag.db-shm", ".karajan/traces/x", ".karajan/harness/state.json", "src/work.js", ".karajan/policy.yml", ".karajan/review-gate", ".karajan/hooks/pre-commit"]) put(lane, file);
      const status = git(lane, "status", "--porcelain", "--untracked-files=all");
      expect(result.changed).toBe(true);
      expect(status).toContain("src/work.js");
      for (const file of ["identity.local.yml", "rag.db", "traces/x", "harness/state.json"]) expect(status).not.toContain(file);
      for (const file of [".karajan/policy.yml", ".karajan/review-gate", ".karajan/hooks/pre-commit"]) expect(status).toContain(file);
      git(lane, "add", ".karajan/policy.yml", ".karajan/review-gate", ".karajan/hooks/pre-commit");
      expect(git(lane, "diff", "--cached", "--name-only")).toContain(".karajan/hooks/pre-commit");
      expect(readFileSync(path.join(main, ".gitignore"))).toEqual(before);
      expect(git(main, "status", "--porcelain", "--", ".gitignore")).toContain("?? .gitignore");
      expect(spawnSync("git", ["-C", main, "cat-file", "-e", "HEAD:.gitignore"]).status).not.toBe(0);
    } finally { rmSync(lane, { recursive: true, force: true }); }
  });

  it("writes to Git's shared exclude from a lane once and preserves existing lines", async () => {
    const main = repo();
    put(main, ".gitignore", "MARKER_PERSON_HU6392\n");
    await ensureContractBlockPresent(main);
    commit(main, "package.json");
    const lane = `${main}-lane`;
    git(main, "worktree", "add", "-qb", "lane", lane);
    try {
      const file = exclude(main);
      const original = "MARKER_FIRST_HU6392\nMARKER_SECOND_HU6392\n";
      writeFileSync(file, original);
      const first = await excludeUncommittedBlock(lane);
      const after = readFileSync(file, "utf8");
      const second = await excludeUncommittedBlock(main);
      expect(exclude(lane)).toBe(file);
      expect(first.changed).toBe(true);
      expect(second.changed).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(after);
      expect(after.startsWith(original)).toBe(true);
      for (const line of CONTRACT_BLOCK.filter((entry) => !entry.startsWith("#"))) expect(after.split("\n").filter((entry) => entry === line)).toHaveLength(1);
    } finally { rmSync(lane, { recursive: true, force: true }); }
  });

  it("leaves the exclude untouched when the block is committed in HEAD", async () => {
    const main = repo();
    put(main, ".gitignore", "MARKER_PERSON_HU6392\n");
    await ensureContractBlockPresent(main);
    commit(main, "package.json", ".gitignore");
    const file = exclude(main);
    const before = readFileSync(file, "utf8");
    const result = await excludeUncommittedBlock(main);
    expect(result).toEqual({ changed: false, added: [] });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
