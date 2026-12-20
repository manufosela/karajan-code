// HU-5926: how treeDiff renders the edge cases of an untracked file (no final newline, empty, symlinks, names git
// quotes, nested repositories), and that it never writes the person's index or objects.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffFacts } from "../../src/review/diff-facts.js";
import { treeDiff } from "../../src/usage/tree-lines.js";

let repo;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const write = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};
const ignore = (pattern) => {
  write(".gitignore", `${pattern}\n`);
  git("add", ".gitignore");
  git("commit", "-qm", "ignore");
};
beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-diff-"));
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "a.js"), "one\n");
  git("add", "a.js");
  git("commit", "-qm", "init");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("treeDiff new untracked files (HU-5926)", () => {
  it("renders a file without a final newline with the right hunk size", () => {
    fs.writeFileSync(path.join(repo, "n.test.js"), "a\nb");
    const diff = treeDiff(repo);
    expect(diff).toContain("diff --git a/n.test.js b/n.test.js\nnew file mode 100644\n");
    expect(diff).toContain("--- /dev/null\n+++ b/n.test.js\n@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n");
  });

  it("leaves an empty untracked file out and keeps the tracked diff first", () => {
    fs.writeFileSync(path.join(repo, "empty.txt"), "");
    fs.writeFileSync(path.join(repo, "a.js"), "two\n");
    fs.writeFileSync(path.join(repo, "z.txt"), "z\n");
    const diff = treeDiff(repo);
    expect(diff).not.toContain("empty.txt");
    expect(diff.indexOf("diff --git a/a.js")).toBeLessThan(diff.indexOf("diff --git a/z.txt"));
  });

  it("shows a dangling symlink and one to a directory as links, without throwing or reading the directory", () => {
    ignore("private/");
    write("private/null", "MARKER_INSIDE_TARGET\n");
    fs.symlinkSync("nowhere", path.join(repo, "dangling"));
    fs.symlinkSync("private", path.join(repo, "linkdir"));
    const diff = treeDiff(repo);
    expect(diff).toContain("diff --git a/dangling b/dangling\nnew file mode 120000\n");
    expect(diff).toContain("+++ b/dangling\n@@ -0,0 +1 @@\n+nowhere\n");
    expect(diff).toContain("diff --git a/linkdir b/linkdir\nnew file mode 120000\n");
    expect(diff).toContain("+++ b/linkdir\n@@ -0,0 +1 @@\n+private\n");
    expect(diff).not.toContain("MARKER_INSIDE_TARGET");
  });

  it("shows a symlink to a file as its target, never the target's contents", () => {
    ignore("secret.txt");
    write("secret.txt", "MARKER_SECRET_TARGET\n");
    fs.symlinkSync("secret.txt", path.join(repo, "linkfile"));
    const diff = treeDiff(repo);
    expect(diff).toContain("diff --git a/linkfile b/linkfile\nnew file mode 120000\n");
    expect(diff).toContain("+++ b/linkfile\n@@ -0,0 +1 @@\n+secret.txt\n");
    expect(diff).not.toContain("MARKER_SECRET_TARGET");
  });

  it("quotes a name with a newline, so it cannot forge the header of another file", () => {
    write("x\ndiff --git a/a.js b/a.js", "FORGED\n");
    const diff = treeDiff(repo);
    expect(diff.split("\n").filter((line) => line.startsWith("diff --git "))).toEqual([String.raw`diff --git "a/x\ndiff --git a/a.js b/a.js" "b/x\ndiff --git a/a.js b/a.js"`]);
    expect(diffFacts(diff, { list: { personal: [], allow: [] } })).not.toContainEqual(expect.objectContaining({ file: "a.js" }));
  });

  it("keeps an assertion moved into an untracked test file whose non-ASCII name git quotes", () => {
    git("config", "core.quotePath", "true");
    write("tests/sum.test.js", "expect(sum(1, 2)).toBe(3);\n");
    git("add", "tests/sum.test.js");
    git("commit", "-qm", "sum");
    write("tests/sum.test.js", "done();\n");
    write("tests/añadido.test.js", "expect(sum(1, 2)).toBe(3);\n");
    const diff = treeDiff(repo);
    expect(diff).toContain(String.raw`diff --git "a/tests/a\303\261adido.test.js" "b/tests/a\303\261adido.test.js"`);
    const facts = diffFacts(diff, { list: { personal: [], allow: [] } });
    expect(facts).toContainEqual({ kind: "size", file: "tests/añadido.test.js", text: "+1 / -0" });
    expect(facts.filter((f) => f.kind === "test-weakened")).toEqual([]);
  });

  it("names a file by its quoted path decoded, an escaped quote and a tab included", () => {
    write("tests/q\"t\tx.test.js", "expect(1).toBe(1);\n");
    const diff = treeDiff(repo);
    expect(diff).toContain(String.raw`diff --git "a/tests/q\"t\tx.test.js" "b/tests/q\"t\tx.test.js"`);
    expect(diffFacts(diff, { list: { personal: [], allow: [] } })).toContainEqual({ kind: "size", file: "tests/q\"t\tx.test.js", text: "+1 / -0" });
  });

  it("takes each name literally, never as pathspec magic", () => {
    write(":/top.test.js", "expect(top()).toBe(1);\n");
    expect(treeDiff(repo)).toContain("+++ b/:/top.test.js\n@@ -0,0 +1 @@\n+expect(top()).toBe(1);\n");
  });

  it("takes a diff over execFileSync's 1 MiB default, tracked and new files alike", () => {
    const big = `${"x".repeat(99)}\n`.repeat(15000);
    write("a.js", big);
    write("big.txt", big);
    const diff = treeDiff(repo);
    expect(diff).toContain("+++ b/a.js\n@@ -1 +1,15000 @@\n");
    expect(diff).toContain("+++ b/big.txt\n@@ -0,0 +1,15000 @@\n");
  });

  it("leaves out an untracked nested repository", () => {
    write("nested/n.txt", "MARKER_NESTED\n");
    execFileSync("git", ["init", "-q"], { cwd: path.join(repo, "nested") });
    write("kept.txt", "kept\n");
    const diff = treeDiff(repo);
    expect(diff).toContain("+++ b/kept.txt\n@@ -0,0 +1 @@\n+kept\n");
    expect(diff).not.toContain("nested");
  });

  it("never writes the person's index or objects, and leaves no scratch behind", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-diff-tmp-"));
    const tmpBefore = process.env.TMPDIR;
    write("e.txt", "");
    write("t.test.js", "expect(1).toBe(1);\n");
    const before = [git("ls-files", "--stage"), git("count-objects", "-v")];
    process.env.TMPDIR = tmp;
    try {
      expect(treeDiff(repo)).toContain("+expect(1).toBe(1);");
    } finally {
      if (tmpBefore === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = tmpBefore;
    }
    expect([git("ls-files", "--stage"), git("count-objects", "-v")]).toEqual(before);
    expect(fs.readdirSync(tmp)).toEqual([]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
