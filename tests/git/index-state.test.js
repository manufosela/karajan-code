// HU-6213, HU-6277: tests for src/git/index-state.js (sha256Of, tracksMode, repoPrefix, uncommitted, hasIndexEntry, stagesModeChange, indexState).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasIndexEntry, indexState, repoPrefix, sha256Of, stagesModeChange, tracksMode, uncommitted } from "../../src/git/index-state.js";

let root;
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (cwd, rel, content) => {
  const full = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-index-state-")));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "tester@example.test");
  write(root, "base.txt", "MARKER_BASE_HU6277\n");
  git(root, "add", "base.txt");
  git(root, "commit", "-qm", "chore: seed");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("sha256Of", () => {
  it("computes the lowercase hex sha256 digest for Buffers and strings", () => {
    const raw = Buffer.from([0x00, 0x4d, 0x41, 0x52, 0x4b, 0x0d, 0x0a, 0xff]);
    expect(sha256Of(raw)).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(sha256Of("MARKER_DIGEST_HU6277\n")).toBe(createHash("sha256").update("MARKER_DIGEST_HU6277\n").digest("hex"));
    expect(sha256Of(Buffer.alloc(0))).toBe(createHash("sha256").update(Buffer.alloc(0)).digest("hex"));
  });
});

describe("tracksMode", () => {
  it("defaults to true when unset or true, and returns false when core.fileMode is false", () => {
    git(root, "config", "--unset-all", "core.fileMode");
    expect(tracksMode(root)).toBe(true);
    git(root, "config", "core.fileMode", "true");
    expect(tracksMode(root)).toBe(true);
    git(root, "config", "core.fileMode", "false");
    expect(tracksMode(root)).toBe(false);
  });
});

describe("repoPrefix", () => {
  it("returns empty string at repo root and relative subpath with trailing slash inside a subfolder", () => {
    const app = path.join(root, "packages", "app");
    fs.mkdirSync(app, { recursive: true });
    expect(repoPrefix(root)).toBe("");
    expect(repoPrefix(app)).toBe("packages/app/");
  });
});

describe("uncommitted", () => {
  it("distinguishes clean, unstaged, staged, deleted-and-recreated, subfolder, and literal pathspecs", () => {
    write(root, "staged.txt", "MARKER_STAGED_HU6277\n");
    write(root, "unstaged.txt", "MARKER_UNSTAGED_HU6277\n");
    write(root, "recreated.txt", "MARKER_HEAD_RECREATED_HU6277\n");
    write(root, "client[1].txt", "MARKER_LITERAL_HU6277\n");
    write(root, "client1.txt", "MARKER_GLOB_DECISION_HU6277\n");
    git(root, "add", "recreated.txt", "staged.txt");
    git(root, "commit", "-qm", "chore: add fixtures");

    write(root, "staged.txt", "MARKER_STAGED_EDIT_HU6277\n");
    git(root, "add", "staged.txt");
    write(root, "recreated.txt", "MARKER_NEW_DISK_HU6277\n");
    git(root, "rm", "--cached", "-q", "recreated.txt");
    write(root, "recreated.txt", "MARKER_NEW_DISK_HU6277\n");
    write(root, ".gitignore", "ignored.txt\n");
    write(root, "ignored.txt", "MARKER_IGNORED_HU6277\n");
    write(root, "untracked.txt", "MARKER_UNTRACKED_HU6277\n");

    const map = uncommitted(root, ["base.txt", "staged.txt", "unstaged.txt", "recreated.txt", "untracked.txt", "ignored.txt", "client[1].txt"]);
    expect(map.has("base.txt")).toBe(false);
    expect(map.has("ignored.txt")).toBe(false);
    expect(map.get("staged.txt")).toBe(true);
    expect(map.get("unstaged.txt")).toBe(false);
    expect(map.get("recreated.txt")).toBe(true);
    expect(map.get("untracked.txt")).toBe(false);
    expect(map.get("client[1].txt")).toBe(false);
    expect(map.has("client1.txt")).toBe(false);

    const sub = path.join(root, "sub");
    write(root, "sub/local.txt", "MARKER_SUB_HU6277\n");
    git(root, "add", "sub/local.txt");
    expect(uncommitted(sub, ["local.txt"])).toEqual(new Map([["local.txt", true]]));
  });
});

describe("indexState", () => {
  it("returns raw sha256 and executable bit for stage-0 regular blobs, and ignores glob metacharacters", () => {
    const crlfBytes = Buffer.from("MARKER_CRLF_HU6277\r\n\x00\xff");
    write(root, "bin.dat", crlfBytes);
    write(root, "run.sh", "#!/bin/sh\necho MARKER_EXEC_HU6277\n");
    write(root, "client1.txt", "MARKER_PLAIN_HU6277\n");
    write(root, "client[1].txt", "MARKER_BRACKET_HU6277\n");
    git(root, "add", "bin.dat", "run.sh", "client1.txt", "client[1].txt");
    git(root, "update-index", "--chmod=+x", "run.sh");

    expect(indexState(root, "absent.txt")).toBeNull();
    expect(indexState(root, "bin.dat")).toEqual({ sha256: sha256Of(crlfBytes), executable: false });
    expect(indexState(root, "run.sh")).toEqual({ sha256: sha256Of("#!/bin/sh\necho MARKER_EXEC_HU6277\n"), executable: true });
    expect(indexState(root, "client[1].txt")).toEqual({ sha256: sha256Of("MARKER_BRACKET_HU6277\n"), executable: false });
  });

  it("returns null for symlinks, submodules, and merge conflicts", () => {
    const linkOid = git(root, "rev-parse", "HEAD:base.txt").trim();
    git(root, "update-index", "--add", "--cacheinfo", `120000,${linkOid},sym.lnk`);
    expect(indexState(root, "sym.lnk")).toBeNull();

    const headOid = git(root, "rev-parse", "HEAD").trim();
    git(root, "update-index", "--add", "--cacheinfo", `160000,${headOid},submod`);
    expect(indexState(root, "submod")).toBeNull();

    write(root, "conflict.txt", "MARKER_BASE_HU6277\n");
    git(root, "add", "conflict.txt");
    git(root, "commit", "-qm", "chore: conflict base");
    git(root, "checkout", "-qb", "side");
    write(root, "conflict.txt", "MARKER_SIDE_HU6277\n");
    git(root, "commit", "-am", "chore: side");
    git(root, "checkout", "-q", "main");
    write(root, "conflict.txt", "MARKER_MAIN_HU6277\n");
    git(root, "commit", "-am", "chore: main");
    expect(() => git(root, "merge", "side")).toThrow();
    expect(indexState(root, "conflict.txt")).toBeNull();
  });
});

describe("hasIndexEntry", () => {
  it("detects staged files, links, submodules, and literal paths, and returns false when absent", () => {
    write(root, "client1.txt", "MARKER_PLAIN_HU6277\n");
    write(root, "client[1].txt", "MARKER_BRACKET_HU6277\n");
    git(root, "add", "client1.txt");
    expect(hasIndexEntry(root, "absent.txt")).toBe(false);
    expect(hasIndexEntry(root, "client1.txt")).toBe(true);
    expect(hasIndexEntry(root, "client[1].txt")).toBe(false);
    expect(hasIndexEntry(root, "base.txt")).toBe(true);

    const oid = git(root, "rev-parse", "HEAD:base.txt").trim();
    git(root, "update-index", "--add", "--cacheinfo", `120000,${oid},sym.lnk`);
    git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},submod`);
    expect(hasIndexEntry(root, "sym.lnk")).toBe(true);
    expect(hasIndexEntry(root, "submod")).toBe(true);

    git(root, "rm", "--cached", "-q", "base.txt");
    expect(hasIndexEntry(root, "base.txt")).toBe(false);
  });
});

describe("stagesModeChange", () => {
  it("detects staged executable-bit changes against HEAD and in an unborn repo", () => {
    const stage = (dir, f) => { write(dir, f, "MARKER_MODE_HU6277\n"); git(dir, "add", f); };
    expect(stagesModeChange(root, "base.txt")).toBe(false);
    stage(root, "base.txt");
    expect(stagesModeChange(root, "base.txt")).toBe(false);
    git(root, "update-index", "--chmod=+x", "base.txt");
    expect(stagesModeChange(root, "base.txt")).toBe(true);
    git(root, "config", "core.fileMode", "false");
    expect(stagesModeChange(root, "base.txt")).toBe(true);
    stage(root, "new.txt");
    expect(stagesModeChange(root, "new.txt")).toBe(false);
    git(root, "update-index", "--chmod=+x", "new.txt");
    expect(stagesModeChange(root, "new.txt")).toBe(true);
    const empty = path.join(root, "unborn");
    git(root, "init", "-q", "-b", "main", "unborn");
    stage(empty, "a.txt");
    expect(stagesModeChange(empty, "a.txt")).toBe(false);
    git(empty, "update-index", "--chmod=+x", "a.txt");
    expect(stagesModeChange(empty, "a.txt")).toBe(true);
  });
});
