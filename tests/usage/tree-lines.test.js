// HU-4619: the lines kj code's coder adds and removes, for the usage record.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { headCommit, linesSince, stagedDiffWith, treeChanges, treeDiff, treeIsClean, treeLines, treeStamp } from "../../src/usage/tree-lines.js";
import { diffFacts } from "../../src/review/diff-facts.js";

let repo;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-lines-"));
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "a.js"), "one\ntwo\nthree\n");
  git("add", "a.js");
  git("commit", "-qm", "init");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("treeLines (HU-4619)", () => {
  it("counts edits against HEAD and the lines of new untracked text files, not binaries", () => {
    fs.writeFileSync(path.join(repo, "a.js"), "one\nTWO\n");
    fs.writeFileSync(path.join(repo, "b.js"), "x\ny\n");
    fs.writeFileSync(path.join(repo, "c.bin"), Buffer.from([0, 1, 2]));
    expect(treeLines(repo)).toEqual({ added: 3, removed: 2 });
  });

  it("leaves out kj's own state (.kj and .karajan) even where the repo does not ignore it", () => {
    fs.mkdirSync(path.join(repo, ".kj"));
    fs.mkdirSync(path.join(repo, ".karajan"));
    fs.writeFileSync(path.join(repo, ".kj", "run.log"), "a\nb\n");
    fs.writeFileSync(path.join(repo, ".karajan", "trace.jsonl"), "{}\n");
    expect(treeLines(repo)).toEqual({ added: 0, removed: 0 });
  });

  it("fails loudly outside a git repo", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-lines-none-"));
    try {
      expect(() => treeLines(bare)).toThrow();
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("linesSince (HU-4619)", () => {
  it("measures only what changed after the baseline, never below zero", () => {
    fs.writeFileSync(path.join(repo, "a.js"), "one\ntwo\nthree\nfour\n");
    const measure = linesSince(repo, treeLines(repo));
    fs.writeFileSync(path.join(repo, "b.js"), "x\ny\n");
    expect(measure()).toEqual({ linesAdded: 2, linesRemoved: 0 });
    fs.writeFileSync(path.join(repo, "a.js"), "one\ntwo\nthree\n");
    fs.rmSync(path.join(repo, "b.js"));
    expect(measure()).toEqual({ linesAdded: 0, linesRemoved: 0 });
  });
});
it("treeChanges lists what changed against a commit, a rename as delete plus add, untracked as added, never kj's own state (HU-5329)", () => {
  fs.mkdirSync(path.join(repo, ".kj")); fs.writeFileSync(path.join(repo, ".kj", "run.log"), "a\n");
  const [clean, base] = [treeIsClean(repo), headCommit(repo)];
  git("mv", "a.js", "renamed.js"); fs.writeFileSync(path.join(repo, "new.js"), "x\n"); expect([clean, treeIsClean(repo)]).toEqual([true, false]);
  git("commit", "-qm", "moved"); expect(treeChanges(repo, base).map((c) => `${c.status} ${c.path}`).toSorted()).toEqual(["A new.js", "A renamed.js", "D a.js"]);
});
it("treeChanges counts a change staged then restored in the tree once, and a file staged as new then deleted (AD) as a deletion (HU-5329)", () => {
  fs.writeFileSync(path.join(repo, "a.js"), "staged\n"); git("add", "a.js"); git("restore", "--source=HEAD", "a.js");
  expect([treeIsClean(repo), treeChanges(repo, headCommit(repo))]).toEqual([false, [{ status: "M", path: "a.js" }]]);
  fs.writeFileSync(path.join(repo, "t.test.js"), "x\n"); git("add", "t.test.js"); fs.rmSync(path.join(repo, "t.test.js"));
  expect(treeChanges(repo, headCommit(repo))).toEqual([{ status: "M", path: "a.js" }, { status: "D", path: "t.test.js" }]);
});
it("treeChanges gives project-relative paths when the project is a subdirectory of its repository (HU-5329)", () => {
  const app = path.join(repo, "app"); fs.mkdirSync(path.join(app, "tests"), { recursive: true }); fs.writeFileSync(path.join(app, "tests", "a.test.js"), "x\n");
  git("add", "app"); git("commit", "-qm", "app"); fs.writeFileSync(path.join(app, "tests", "a.test.js"), "y\n"); fs.writeFileSync(path.join(repo, "a.js"), "outside\n");
  expect(treeChanges(app, headCommit(app))).toEqual([{ status: "M", path: "tests/a.test.js" }]);
});

describe("treeDiff (HU-5926)", () => {
  it("includes new untracked text files as added lines of the diff, including in new subdirectories", () => {
    fs.writeFileSync(path.join(repo, "a.js"), "one\nTWO\nthree\n");
    fs.mkdirSync(path.join(repo, "tests", "sub"), { recursive: true });
    fs.writeFileSync(path.join(repo, "tests", "extra.test.js"), "it(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n});\n");
    fs.writeFileSync(path.join(repo, "tests", "sub", "nested.test.js"), "expect(1).toBe(1);\n");
    const diff = treeDiff(repo);
    const facts = diffFacts(diff, { list: { personal: [], allow: [] } });
    expect(diff).toContain("+  expect(sum(1, 2)).toBe(3);");
    expect(diff).toContain("+expect(1).toBe(1);");
    expect(facts).toContainEqual({ kind: "size", file: "tests/extra.test.js", text: "+3 / -0" });
    expect(facts).toContainEqual({ kind: "size", file: "tests/sub/nested.test.js", text: "+1 / -0" });
  });

  it("leaves out untracked git-ignored files, binaries and kj's own state (.kj and .karajan)", () => {
    fs.writeFileSync(path.join(repo, ".gitignore"), "ignored.txt\n");
    git("add", ".gitignore");
    git("commit", "-qm", "ignore");
    fs.writeFileSync(path.join(repo, "kept.txt"), "MARKER_KEPT_HU5926\n");
    fs.writeFileSync(path.join(repo, "ignored.txt"), "MARKER_IGNORED_HU5926\n");
    fs.writeFileSync(path.join(repo, "c.bin"), Buffer.from("\0MARKER_BINARY_HU5926\n"));
    fs.mkdirSync(path.join(repo, ".kj"));
    fs.mkdirSync(path.join(repo, ".karajan"));
    fs.writeFileSync(path.join(repo, ".kj", "run.log"), "MARKER_KJ_STATE_HU5926\n");
    fs.writeFileSync(path.join(repo, ".karajan", "trace.jsonl"), "MARKER_KARAJAN_STATE_HU5926\n");
    const diff = treeDiff(repo);
    expect(diff).toContain("MARKER_KEPT_HU5926");
    expect(diff).not.toContain("ignored.txt");
    expect(diff).not.toContain("MARKER_IGNORED_HU5926");
    expect(diff).not.toContain("c.bin");
    expect(diff).not.toContain("MARKER_BINARY_HU5926");
    expect(diff).not.toContain(".kj/run.log");
    expect(diff).not.toContain("MARKER_KJ_STATE_HU5926");
    expect(diff).not.toContain(".karajan/trace.jsonl");
    expect(diff).not.toContain("MARKER_KARAJAN_STATE_HU5926");
  });
});

describe("treeStamp (HU-6104)", () => {
  it("stays stable across reads and ignores .kj, .karajan, and gitignored files", () => {
    fs.writeFileSync(path.join(repo, ".gitignore"), "ignored.txt\n");
    git("add", ".gitignore");
    git("commit", "-qm", "ignore");
    const baseline = treeStamp(repo);
    fs.mkdirSync(path.join(repo, ".kj"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".kj", "run.log"), "MARKER_KJ_HU6104\n");
    fs.writeFileSync(path.join(repo, ".karajan", "trace.jsonl"), "{}\n");
    fs.writeFileSync(path.join(repo, "ignored.txt"), "MARKER_IGNORED_HU6104\n");

    expect(baseline.split("\n")[0]).toBe(headCommit(repo));
    expect(treeStamp(repo)).toBe(baseline);
  });

  it("changes on untracked writes, tracked edits, staged deletions, and new commits", () => {
    const clean = treeStamp(repo);
    fs.writeFileSync(path.join(repo, "new.js"), "MARKER_NEW_HU6104\n");
    const withNew = treeStamp(repo);
    fs.writeFileSync(path.join(repo, "a.js"), "MARKER_EDIT_HU6104\n");
    const withEdit = treeStamp(repo);
    git("rm", "-fq", "a.js");
    const withDelete = treeStamp(repo);
    git("commit", "-qm", "delete a");
    const afterCommit = treeStamp(repo);

    expect(withNew).not.toBe(clean);
    expect(withEdit).not.toBe(withNew);
    expect(withDelete).toContain("a.js\tgone");
    expect(withDelete).not.toBe(withEdit);
    expect(afterCommit).not.toBe(withDelete);
    expect(afterCommit.split("\n")[0]).toBe(headCommit(repo));
  });

  it("throws outside a git repository", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-stamp-none-"));
    try {
      expect(() => treeStamp(bare)).toThrow();
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("stagedDiffWith (HU-6364)", () => {
  it.each([false, true])("returns the staged diff with named paths, including ignored files, without writing the index (linked=%s)", (linked) => {
    let dir = repo;
    if (linked) {
      dir = `${repo}-lane`;
      git("worktree", "add", "-qb", "marker-lane", dir);
    }
    try {
      const run = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
      fs.writeFileSync(path.join(dir, ".gitignore"), "ignored.txt\n");
      fs.writeFileSync(path.join(dir, "ignored.txt"), "MARKER_IGNORED\n");
      fs.writeFileSync(path.join(dir, "a.js"), "MARKER_STAGED\n");
      run("add", "a.js", ".gitignore");
      const index = path.resolve(dir, run("rev-parse", "--git-path", "index").trim());
      const before = fs.readFileSync(index);
      const stat = fs.statSync(index, { bigint: true });
      const actual = stagedDiffWith(dir, ["ignored.txt"]);
      const after = fs.statSync(index, { bigint: true });
      expect(fs.readFileSync(index)).toEqual(before);
      expect([after.ino, after.mtimeNs]).toEqual([stat.ino, stat.mtimeNs]);
      run("add", "-f", "--", "ignored.txt");
      expect(actual.trimEnd()).toBe(run("diff", "--cached").trimEnd());
    } finally {
      if (linked) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sees same-size edits with the same mtime as the index when trustctime is disabled", () => {
    git("config", "core.trustctime", "false");
    fs.writeFileSync(path.join(repo, "a.js"), "MARKER_OLD\n");
    git("add", "a.js");
    const index = path.join(repo, ".git", "index");
    const time = fs.statSync(index).mtime;
    fs.utimesSync(index, time, time);
    fs.writeFileSync(path.join(repo, "a.js"), "MARKER_NEW\n");
    fs.utimesSync(path.join(repo, "a.js"), time, time);
    const before = fs.readFileSync(index);
    const stat = fs.statSync(index, { bigint: true });
    const actual = stagedDiffWith(repo, ["a.js"]);
    expect(fs.statSync(path.join(repo, "a.js"), { bigint: true }).mtimeNs).toBe(stat.mtimeNs);
    expect(actual).toContain("+MARKER_NEW");
    expect(fs.readFileSync(index)).toEqual(before);
    expect(fs.statSync(index, { bigint: true }).ino).toBe(stat.ino);
    expect(fs.statSync(index, { bigint: true }).mtimeNs).toBe(stat.mtimeNs);
  });
});
