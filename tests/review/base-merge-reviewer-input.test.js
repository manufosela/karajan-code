import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commit, dir, git, merge, reviewer, run, sonar, useBaseMergeRepo, write } from "./_base-merge-repo.js";

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { diffHash, loadVerdict } from "../../src/review/verdict-store.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6379: committed base merge review, what the reviewer receives", () => {
  useBaseMergeRepo();

  it("reviews only the manual conflict resolution and stores it against the first-parent diff", async () => {
    const oid = merge();
    seedRagLedger(dir, ["CHANGELOG.md"]);
    const result = await run(`${oid}^..${oid}`);
    expect(result.verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    const input = reviewer.mock.calls[0][0];
    expect(input.rendered).toContain("MARKER_RESOLUTION");
    expect(input.rendered).not.toContain("MARKER_UPSTREAM");
    expect(sonar.mock.calls[0]?.[0].stagedFiles ?? []).not.toContain("src/upstream.js");
    const stored = await loadVerdict(dir, diffHash(git("diff", `${oid}^..${oid}`)));
    expect(stored.merge.parents).toEqual(git("show", "-s", "--format=%P", oid).trim().split(" "));
  });

  it("includes manual content in another file while excluding unchanged upstream code", async () => {
    const oid = merge({ extra: true });
    seedRagLedger(dir, ["CHANGELOG.md", "src/manual.js", "src/upstream.js"]);
    await run(`${oid}^..${oid}`);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL_OTHER");
    expect(reviewer.mock.calls[0][0].rendered).not.toContain("MARKER_UPSTREAM");
    expect(sonar.mock.calls[0][0].stagedFiles).toContain("src/manual.js");
    expect(sonar.mock.calls[0][0].stagedFiles).not.toContain("src/upstream.js");
  });

  it("does not call the reviewer for an automatic merge of the base", async () => {
    const oid = merge({ conflict: false });
    seedRagLedger(dir, ["src/upstream.js"]);
    const result = await run(`${oid}^..${oid}`);
    expect(result.verdict).toBe("approved");
    expect(reviewer).not.toHaveBeenCalled();
  });

  it("includes a fix on top and excludes base content even from the start-commit note", async () => {
    const oid = merge();
    const tip = commit({ "CHANGELOG.md": "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\nMARKER_FIX\n" }, "fix resolution");
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${oid}^..${tip}`);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_RESOLUTION");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_FIX");
    expect(reviewer.mock.calls[0][0].rendered).not.toContain("MARKER_UPSTREAM");
    expect(reviewer.mock.calls[0][0].task).not.toContain("MARKER_UPSTREAM");
  });

  it("explains the automatic merge baseline for a manually resolved merge at the start of a range", async () => {
    const oid = merge();
    const tip = commit({ "src/fix.js": "const MARKER_FIX = 1;\n" }, "later work");
    seedRagLedger(dir, ["CHANGELOG.md", "src/fix.js", "src/upstream.js"]);
    await run(`${oid}^..${tip}`);
    const { task } = reviewer.mock.calls[0][0];
    expect(task).toContain("## The merges of the base in this range that were solved by hand");
    expect(task).toContain("git's automatic merge of its parents, conflict markers included");
    expect(task).toContain("MARKER_RESOLUTION");
    expect(task).not.toContain("MARKER_UPSTREAM");
  });

  it("includes merge-only content removed by a later fix without including base code", async () => {
    const oid = merge({ extra: true });
    git("rm", "-q", "src/manual.js");
    git("commit", "-qm", "remove merge content");
    const tip = git("rev-parse", "HEAD").trim();
    seedRagLedger(dir, ["CHANGELOG.md", "src/manual.js", "src/upstream.js"]);
    await run(`${oid}^..${tip}`);
    const input = reviewer.mock.calls[0][0];
    expect(`${input.rendered}\n${input.task}`).toContain("MARKER_MANUAL_OTHER");
    expect(`${input.rendered}\n${input.task}`).not.toContain("MARKER_UPSTREAM");
  });

  it("judges a resolution a later commit fixed on the final state, and checks it without what the base brings (HU-6401)", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}~2`).trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_FIX\n" }, "fix resolution");
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    const { task, history } = reviewer.mock.calls[0][0];
    const merges = task.slice(task.indexOf("## The merges of the base"));
    expect(merges).toContain("MARKER_RESOLUTION");
    expect(merges).toMatch(/no longer has[^\n]*at most a note/);
    expect(merges).toMatch(/history[^\n]*still blocks/);
    expect(history.own).toContain("+MARKER_RESOLUTION");
    const later = await history.later();
    expect(later).toContain("-MARKER_RESOLUTION");
    expect(later).toContain("+MARKER_FIX");
    expect(later).not.toContain("MARKER_UPSTREAM");
  });

  it("retains a reverted merge resolution when the range starts before branch work", async () => {
    const file = (x, y) => `${x}\n${Array.from({ length: 12 }, (_, i) => `context ${i}`).join("\n")}\n${y}\n`;
    const from = commit({ "src/two-hunks.js": file("MARKER_INITIAL_X", "MARKER_INITIAL_Y") }, "prepare");
    git("checkout", "-qb", "feature");
    commit({ "src/two-hunks.js": file("MARKER_BRANCH_X", "MARKER_INITIAL_Y") }, "branch work");
    git("checkout", "-q", "main");
    const base = commit({ "src/two-hunks.js": file("MARKER_BASE_X", "MARKER_INITIAL_Y"), "src/upstream.js": "MARKER_UPSTREAM\n" }, "base work");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("src/two-hunks.js", file("MARKER_RESOLUTION", "MARKER_INITIAL_Y"));
    git("add", "src/two-hunks.js");
    git("commit", "-qm", "resolve merge");
    const tip = commit({ "src/two-hunks.js": file("MARKER_BASE_X", "MARKER_UNRELATED") }, "later work");
    seedRagLedger(dir, ["src/two-hunks.js", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    expect(reviewer).toHaveBeenCalledTimes(1);
    const input = reviewer.mock.calls[0][0];
    expect(`${input.rendered}\n${input.task}`).toContain("MARKER_RESOLUTION");
    expect(`${input.rendered}\n${input.task}`).toContain("MARKER_UNRELATED");
    expect(`${input.rendered}\n${input.task}`).not.toContain("MARKER_UPSTREAM");
  });

  it("preserves ordinary range review", async () => {
    const oid = commit({ "src/ordinary.js": "const MARKER_ORDINARY = 1;\n" }, "ordinary");
    seedRagLedger(dir, ["src/ordinary.js"]);
    await run(`${oid}^..${oid}`);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_ORDINARY");
    expect(sonar.mock.calls[0][0].stagedFiles).toContain("src/ordinary.js");
  });

  it("sends an in-progress union merge resolution to the reviewer", async () => {
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    const attributes = path.join(dir, "MARKER_attributes");
    fs.writeFileSync(attributes, "* merge=union\n");
    git("config", "core.attributesFile", attributes);
    git("merge", "--no-commit", "--no-ff", "main");
    seedRagLedger(dir, ["CHANGELOG.md"]);
    const result = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true }, logger: { info() {}, warn() {}, error() {} } });
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(result.reviewer).toBe("codex");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_BASE");
  });

  it("does not reuse a range verdict for the same in-progress merge diff", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    expect((await run(`${from}..${oid}`)).verdict).toBe("approved");
    git("reset", "--hard", from);
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\n");
    git("add", "CHANGELOG.md");
    expect(git("diff", "--cached")).toBe(git("diff", `${from}..${oid}`));
    reviewer.mockClear();
    const result = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true }, logger: { info() {}, warn() {}, error() {} } });
    expect(result.verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect((await reviewGateCommand({ config: { projectDir: dir }, flags: { check: true }, logger: { info() {}, warn() {}, error() {} } })).ok).toBe(true);
  });
});
