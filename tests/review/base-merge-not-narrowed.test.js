import { describe, expect, it } from "vitest";
import { binaryMerge, commit, dir, git, merge, reviewer, run, useBaseMergeRepo, write } from "./_base-merge-repo.js";

import { rangeBaseline, rangeResolution } from "../../src/review/merge-scope.js";
import { runCommand } from "../../src/utils/process.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6379: committed base merge review, when the range is not narrowed", () => {
  useBaseMergeRepo();

  it("reviews the full range when a deleted file is kept with edits in the merge", async () => {
    commit({ "deleted.md": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    git("rm", "-q", "deleted.md");
    git("commit", "-qm", "delete file");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "-q", "main");
    const base = commit({ "deleted.md": "MARKER_BASE_MODIFIED\n", "src/upstream.js": "MARKER_UPSTREAM\n" }, "modify file");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("deleted.md", "MARKER_BASE_MODIFIED\nMARKER_RESOLUTION\n");
    git("add", "deleted.md");
    git("commit", "-qm", "keep edited file");
    const tip = git("rev-parse", "HEAD").trim();
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
    seedRagLedger(dir, ["deleted.md", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_RESOLUTION");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
  });

  it("reviews conflict markers committed from merge-tree after an empty commit", async () => {
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "feature");
    git("commit", "--allow-empty", "-qm", "empty");
    const first = git("rev-parse", "HEAD").trim();
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE_CHANGE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    const automatic = await runCommand("git", ["-C", dir, "merge-tree", "--write-tree", first, base]);
    const tree = automatic.stdout.split("\n")[0];
    const oid = git("commit-tree", tree, "-p", first, "-p", base, "-m", "merge markers").trim();
    git("checkout", "-q", "feature");
    git("reset", "--hard", "-q", oid);
    const scope = await rangeResolution({ projectDir: dir, range: { from: first, to: oid }, base: "main", run: runCommand });
    seedRagLedger(dir, ["CHANGELOG.md"]);
    await run(`${first}..${oid}`);
    expect(scope).toBeNull();
    expect(reviewer.mock.calls[0][0].rendered).toContain("<<<<<<<");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_BASE_CHANGE");
  });

  it("reviews remaining conflict markers when another conflict was resolved", async () => {
    commit({ "other.md": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n", "other.md": "MARKER_BRANCH_OTHER\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE_CHANGE\n", "other.md": "MARKER_BASE_OTHER\n", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLUTION\n");
    git("add", "CHANGELOG.md", "other.md");
    git("commit", "-qm", "merge with markers");
    const oid = git("rev-parse", "HEAD").trim();
    seedRagLedger(dir, ["CHANGELOG.md", "other.md", "src/upstream.js"]);
    await run(`${oid}^..${oid}`);
    expect(reviewer.mock.calls[0][0].rendered).toContain("<<<<<<<");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_BASE_OTHER");
  });

  it.each(["alone", "above", "below"])("does not narrow a modify/delete conflict with work %s", async (position) => {
    commit({ "deleted.md": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    git("rm", "-q", "deleted.md");
    git("commit", "-qm", "delete");
    const from = git("rev-parse", "HEAD").trim();
    if (position === "below") commit({ "work.md": "MARKER_WORK\n" }, "work below");
    git("checkout", "-q", "main");
    const base = commit({ "deleted.md": "MARKER_MODIFIED\n" }, "modify");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    git("add", "deleted.md");
    git("commit", "-qm", "merge modify delete");
    if (position === "above") commit({ "work.md": "MARKER_WORK\n" }, "work above");
    const tip = git("rev-parse", "HEAD").trim();
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
  });

  it.each(["alone", "above", "below"])("does not narrow an unchanged binary conflict with work %s", async (position) => {
    const { from, tip } = binaryMerge(position);
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
    if (position === "alone") {
      seedRagLedger(dir, ["src/upstream.js"]);
      await run(`${from}..${tip}`);
      expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
    }
  });

  it("can narrow a binary conflict resolved to the base version", async () => {
    const { from, tip } = binaryMerge("alone", true);
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).not.toBeNull();
  });

  it.each(["alone", "above", "below"])("reviews the full range when a kept binary becomes executable with work %s", async (position) => {
    commit({ "image.bin": "MARKER_INITIAL\0" }, "prepare");
    git("checkout", "-qb", "feature");
    commit({ "image.bin": "MARKER_BRANCH\0" }, "feature");
    const from = git("rev-parse", "HEAD").trim();
    if (position === "below") commit({ "work.md": "MARKER_WORK\n" }, "below");
    git("checkout", "-q", "main");
    const base = commit({ "image.bin": "MARKER_BASE\0", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    git("checkout", "--ours", "--", "image.bin");
    git("add", "image.bin");
    git("update-index", "--chmod=+x", "image.bin");
    git("commit", "-qm", "keep executable binary");
    if (position === "above") commit({ "work.md": "MARKER_WORK\n" }, "above");
    const tip = git("rev-parse", "HEAD").trim();
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
    seedRagLedger(dir, ["image.bin", "src/upstream.js", "work.md"]);
    await run(`${from}..${tip}`);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
  });

  it("does not narrow a binary conflict kept as a renamed first-parent blob", async () => {
    commit({ "image.bin": "MARKER_INITIAL\0" }, "prepare");
    git("checkout", "-qb", "feature");
    const from = commit({ "image.bin": "MARKER_BRANCH\0" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "image.bin": "MARKER_BASE\0", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    git("checkout", "--ours", "--", "image.bin");
    git("add", "image.bin");
    git("mv", "image.bin", "renamed.bin");
    git("commit", "-qm", "keep renamed binary");
    const tip = git("rev-parse", "HEAD").trim();
    expect(git("diff", "--summary", from, tip)).toContain("100%");
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
  });

  it("does not narrow a -merge text conflict kept with an edit", async () => {
    commit({ ".gitattributes": "conflict.txt -merge\n", "conflict.txt": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    const from = commit({ "conflict.txt": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "conflict.txt": "MARKER_BASE\n", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("conflict.txt", "MARKER_BRANCH\nMARKER_EDIT\n");
    git("add", "conflict.txt");
    git("commit", "-qm", "keep edited text");
    const tip = git("rev-parse", "HEAD").trim();
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).toBeNull();
  });

  it("can narrow a binary conflict resolved by deleting the file", async () => {
    commit({ "image.bin": "MARKER_INITIAL\0" }, "prepare");
    git("checkout", "-qb", "feature");
    const from = commit({ "image.bin": "MARKER_BRANCH\0" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "image.bin": "MARKER_BASE\0", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    git("rm", "-q", "image.bin");
    git("commit", "-qm", "delete binary");
    const tip = git("rev-parse", "HEAD").trim();
    expect(await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand })).not.toBeNull();
  });

  it("does not narrow a pathless directory rename conflict alongside a text resolution", async () => {
    commit({ "old/a": "MARKER_A\n", "old/b": "MARKER_B\n" }, "prepare");
    git("checkout", "-qb", "feature"); git("mv", "old/a", "a"); git("mv", "old/b", "b");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "rename");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "-q", "main");
    const base = commit({ "old/new": "MARKER_NEW\n", "CHANGELOG.md": "MARKER_BASE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base); git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLUTION\n"); git("add", "-A"); git("commit", "-qm", "merge");
    expect(await rangeResolution({ projectDir: dir, range: { from, to: git("rev-parse", "HEAD").trim() }, base: "main", run: runCommand })).toBeNull();
  });

  it.each(["outside", "missing"])("keeps the full diff when the base is %s", async (scenario) => {
    const oid = merge({ remote: scenario !== "outside" });
    if (scenario === "missing") git("update-ref", "-d", "refs/remotes/origin/main");
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${oid}^..${oid}`);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_RESOLUTION");
  });

  it.each(["outside", "missing", "ordinary", "git failure"])("rangeResolution and rangeBaseline fail closed for %s", async (scenario) => {
    const oid = scenario === "ordinary" ? commit({ "src/ordinary.js": "MARKER_ORDINARY\n" }, "ordinary") : merge({ remote: scenario !== "outside" });
    const range = { from: git("rev-parse", `${oid}^`).trim(), to: oid };
    if (scenario === "missing") git("update-ref", "-d", "refs/remotes/origin/main");
    const run = scenario === "git failure" ? async (cmd, args) => args.includes("merge-tree") ? { exitCode: 128, stdout: "", stderr: "MARKER_GIT_FAILURE" } : runCommand(cmd, args) : runCommand;
    expect(await rangeResolution({ projectDir: dir, range, base: "main", run })).toBeNull();
    expect(await rangeBaseline(dir, range, "origin/main", run)).toBe(range.from);
  });
});
