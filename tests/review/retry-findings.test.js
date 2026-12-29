// HU-3533 (KJC-TSK-1445): a retry of kj code learns what the review rejected in the staged work,
// as kj run's loop handed the reviewer's findings to the next coder iteration.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { diffHash, latestVerdictWhere, saveVerdict } from "../../src/review/verdict-store.js";
import { pinnedRetryRange, rangeVerdict, rejectedReview } from "../../src/review/retry-findings.js";
import { runCommand } from "../../src/utils/process.js";

let dir;
const git = (cmd) => execSync(`git ${cmd}`, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-retry-"));
  git("init -q -b main");
  git("commit -q --allow-empty -m init");
  fs.writeFileSync(path.join(dir, "a.js"), "export const a = 1;\n");
  git("add a.js");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const issue = { id: "R-1", severity: "high", file: "a.js", line: 1, description: "a is never validated", suggested_fix: "validate a" };

describe("rejectedReview", () => {
  it("gives the findings of the review that rejected the staged diff", async () => {
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [issue] });
    const review = await rejectedReview({ projectDir: dir });
    expect(review).toMatchObject({ reviewer: "codex", count: 1 });
    expect(review.section).toMatch(/^- [^\n]*\[high\][^\n]*a\.js:1: a is never validated\. Fix: validate a/m);
  });

  // HU-4843 (KJC-TSK-1732, épica KJC-PCS-0113): the coder gets what holds as its task; what does not
  // anchor is named apart as unverified, so nobody writes code to fix a problem that is not there.
  it("hands the coder only the anchored findings; the unanchored ones go apart, marked unverified", async () => {
    const ghost = { id: "R-2", severity: "medium", file: "ghost.js", line: 3, description: "ghost leaks", suggested_fix: "x", reason: "missing-file" };
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [issue], unanchored: [ghost] });
    const review = await rejectedReview({ projectDir: dir });
    expect(review.count).toBe(1);
    const [task, unverified] = review.section.split(/^## Not verified/m);
    expect(task).toMatch(/a\.js:1: a is never validated/);
    expect(task).not.toMatch(/ghost/);
    expect(unverified).toMatch(/do not fix[\s\S]*ghost\.js:3: ghost leaks[\s\S]*missing-file/i);
  });

  it("a verdict whose findings all anchor has no Not verified section", async () => {
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [issue], unanchored: [] });
    const review = await rejectedReview({ projectDir: dir });
    expect(review.count).toBe(1);
    expect(review.section).not.toMatch(/Not verified/);
  });

  it("an older verdict without an unanchored field is anchored when the retry reads it", async () => {
    const ghost = { id: "R-2", severity: "medium", file: "ghost.js", line: 3, description: "ghost leaks", suggested_fix: "x" };
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [issue, ghost] });
    const review = await rejectedReview({ projectDir: dir });
    expect(review.count).toBe(1);
    const [task, unverified] = review.section.split(/^## Not verified/m);
    expect(task).not.toMatch(/ghost/);
    expect(unverified).toMatch(/ghost\.js:3[\s\S]*missing-file/);
  });

  it("a protected finding that does not anchor stays in the task, marked", async () => {
    const leak = { id: "R-3", severity: "high", category: "security", file: "a.js", line: 1, description: "token leak", suggested_fix: "drop it", unanchored: "snippet-mismatch" };
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [leak] });
    const review = await rejectedReview({ projectDir: dir });
    expect(review.count).toBe(1);
    expect(review.section).toMatch(/a\.js:1: token leak[^\n]*not anchored: snippet-mismatch/);
    expect(review.section).not.toMatch(/^## Not verified/m);
  });

  it("refuses when the staged diff has no rejected review: approved, or none at all", async () => {
    await expect(rejectedReview({ projectDir: dir })).rejects.toThrow(/--retry.*kj review --staged/);
    await saveVerdict(dir, git("diff --cached"), { verdict: "approved", reviewer: "codex", issues: [] });
    await expect(rejectedReview({ projectDir: dir })).rejects.toThrow(/--retry/);
  });

  // HU-5484: a sonar finding has no file; its path sits in the description, so the tester filter reads it there.
  it("with files, keeps a file-less finding whose description names one of them as [path:line] or [path]", async () => {
    const named = { severity: "high", file: undefined, description: "(HIGH) [tests/a.test.js:4] rule — add assertion" };
    const bare = { severity: "high", file: undefined, description: "(HIGH) [tests/b.test.js] rule — whole file" };
    const other = { severity: "high", file: undefined, description: "(HIGH) [tests/a.test.js.extra:4] rule — other suffix" };
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "sonar", issues: [named, bare, other] });
    const review = await rejectedReview({ projectDir: dir, files: ["tests/a.test.js", "tests/b.test.js"] });
    expect(review.count).toBe(2);
    expect(review.section).toMatch(/add assertion/);
    expect(review.section).toMatch(/whole file/);
    expect(review.section).not.toMatch(/other suffix/);
  });

  // HU-5923: the coder needs each finding's id to dispute it in a cycle, also under Not verified; no id keeps today's line.
  it("carries each finding's id when it has one, also under Not verified, and lists findings without an id as today", async () => {
    const withId = { id: "MARKER_FINDING_1", severity: "high", file: "a.js", line: 1, description: "MARKER_BLOCKING_DESC", suggested_fix: "MARKER_FIX_1" };
    const noId = { severity: "low", file: "a.js", line: 1, description: "MARKER_NO_ID_DESC", suggested_fix: "MARKER_FIX_NONE" };
    const ghostWithId = { id: "MARKER_FINDING_2", severity: "medium", file: "ghost.js", line: 3, description: "MARKER_UNVERIFIED_DESC", suggested_fix: "x", reason: "missing-file" };
    const ghostNoId = { severity: "low", file: "ghost.js", line: 4, description: "MARKER_GHOST_NO_ID", reason: "missing-file" };
    await saveVerdict(dir, git("diff --cached"), { verdict: "rejected", reviewer: "codex", issues: [withId, noId], unanchored: [ghostWithId, ghostNoId] });
    const review = await rejectedReview({ projectDir: dir });
    const [task, unverified] = review.section.split(/^## Not verified/m);
    const blockingLine = task.split("\n").find((l) => l.includes("MARKER_BLOCKING_DESC"));
    const unverifiedLine = unverified.split("\n").find((l) => l.includes("MARKER_UNVERIFIED_DESC"));
    expect(blockingLine).toContain("MARKER_FINDING_1");
    expect(blockingLine).toContain("[high]");
    expect(blockingLine).toContain("a.js:1: MARKER_BLOCKING_DESC. Fix: MARKER_FIX_1");
    expect(task.split("\n")).toContain("- [low] a.js:1: MARKER_NO_ID_DESC. Fix: MARKER_FIX_NONE");
    expect(unverifiedLine).toContain("MARKER_FINDING_2");
    expect(unverifiedLine).toContain("ghost.js:3: MARKER_UNVERIFIED_DESC");
    expect(unverified.split("\n")).toContain("- [low] ghost.js:4: MARKER_GHOST_NO_ID. (reason: missing-file)");
  });

  const r0 = "HEAD~1..HEAD", d0 = () => git(`diff ${r0}`).trimEnd(), rr = (o) => rejectedReview({ projectDir: dir, range: r0, optional: o });
  const sv = (d, v = "approved", i = []) => saveVerdict(dir, d, { verdict: v, reviewer: "codex", issues: i });
  it("range", async () => { git("commit -qm M"); await sv(d0(), "rejected", [{ ...issue, id: "R-9", description: "MARKER_I", suggested_fix: "MARKER_F" }]); const r = await rr(); expect(r).toMatchObject({ reviewer: "codex", count: 1 }); expect(r.section).toContain(`${r0}, already committed (fix them in the code as it is now)`); expect(r.section).toContain("MARKER_I"); });
  it("refuses", async () => { git("commit -qm M"); await expect(rr(true)).rejects.toThrow(/--retry --range HEAD~1\.\.HEAD.*kj review --range HEAD~1\.\.HEAD/); await sv(d0()); await expect(rr(true)).rejects.toThrow(/--retry --range HEAD~1\.\.HEAD/); });
});
describe("rangeVerdict", () => {
  const r0 = "HEAD~1..HEAD", rej = { verdict: "rejected", reviewer: "codex", issues: [issue] };
  const d0 = () => git(`diff ${r0}`).trimEnd(), rv = (r, fn) => rangeVerdict({ projectDir: dir, range: r, ...(fn && { run: fn }) });
  beforeEach(() => git("commit -qm M"));
  it("saved", async () => { const d = d0(); expect(await rv(r0)).toMatchObject({ verdict: null, diff: d }); await saveVerdict(dir, d, rej); expect(await rv(r0)).toMatchObject({ diff: d, verdict: rej }); });
  it.each(["", null, undefined, "-p", "--cached", "HEAD", "a.js", "..HEAD", "HEAD..", "--output=retry..HEAD", "HEAD..--output=retry", "--output=retry...HEAD", "HEAD...--output=retry"])("%j", async (b) => { const f = vi.fn(); await expect(rv(b, f)).rejects.toThrow("--range must be a revision range"); expect(f).not.toHaveBeenCalled(); });
  it("peel", async () => {
    const from = git("rev-parse HEAD~1").trim(), to = git("rev-parse HEAD").trim();
    const f = vi.fn(runCommand);
    expect((await rv(r0, f)).diff).toBe(d0());
    expect(f).toHaveBeenCalledWith("git", ["rev-parse", "--verify", "--end-of-options", "HEAD~1^{commit}"], { cwd: dir });
    expect(f).toHaveBeenCalledWith("git", ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], { cwd: dir });
    expect(f).toHaveBeenCalledWith("git", ["diff", "--ignore-submodules=dirty", `${from}..${to}`, "--"], { cwd: dir });
  });
  it.each(["x..HEAD", "a.js..HEAD", "HEAD^{tree}..HEAD"])("bad %j", (b) => expect(rv(b)).rejects.toThrow());
  it("err", () => {
    const fake = async (_cmd, args) => (args[0] === "rev-parse"
      ? { exitCode: 0, stderr: "", stdout: `${args.some((a) => String(a).startsWith("HEAD~1")) ? "a".repeat(40) : "b".repeat(40)}\n` }
      : { exitCode: 1, stderr: "", stdout: "" });
    return expect(rv(r0, fake)).rejects.toThrow(`git diff ${r0} failed`);
  });

  // HU-5937: range verdicts bind to their commit ends (via latestVerdictWhere), never another range or a merge with the same diff.
  const sameDiffRanges = () => {
    git("rm -q a.js"); git("commit -qm R");
    fs.writeFileSync(path.join(dir, "a.js"), "export const a = 1;\n"); git("add a.js"); git("commit -qm M2");
    const sha = (ref) => git(`rev-parse ${ref}`).trim();
    return { r1: "HEAD~3..HEAD~2", b1: { from: sha("HEAD~3"), to: sha("HEAD~2") }, r2: r0, b2: { from: sha("HEAD~1"), to: sha("HEAD") } };
  };

  it("ignores a rejection bound to another range with the same diff, and counts one bound to the asked range", async () => {
    const { b1, r2, b2 } = sameDiffRanges();
    await saveVerdict(dir, d0(), { ...rej, range: b1 });
    expect((await rv(r2)).verdict).toBeNull();
    await expect(rejectedReview({ projectDir: dir, range: r2 })).rejects.toThrow(/needs the review that rejected that range/);
    await saveVerdict(dir, d0(), { ...rej, range: b2 });
    expect((await rv(r2)).verdict).toMatchObject({ verdict: "rejected", range: b2 });
    expect(await rejectedReview({ projectDir: dir, range: r2 })).toMatchObject({ reviewer: "codex", count: 1 });
  });

  it("reads the first range's review from the log via latestVerdictWhere after a second range overwrites the verdict file", async () => {
    const { r1, b1, r2, b2 } = sameDiffRanges();
    const first = { verdict: "rejected", reviewer: "claude", issues: [{ ...issue, description: "MARKER_FIRST_RANGE" }], range: b1 };
    await saveVerdict(dir, d0(), first);
    await saveVerdict(dir, d0(), { ...rej, issues: [{ ...issue, description: "MARKER_SECOND_RANGE" }], range: b2 });
    expect((await rv(r1)).verdict).toMatchObject({ reviewer: "claude", range: b1 });
    expect((await rv(r2)).verdict).toMatchObject({ reviewer: "codex", range: b2 });
    expect(await latestVerdictWhere(dir, diffHash(d0()), (v) => v.range?.to === b1.to)).toMatchObject({ reviewer: "claude" });
    expect(await latestVerdictWhere(dir, diffHash(d0()), () => false)).toBeNull();
  });

  it("counts an unbound rejection for a range with that diff", async () => {
    await saveVerdict(dir, d0(), rej);
    expect((await rv(r0)).verdict).toMatchObject({ verdict: "rejected" });
    expect(await rejectedReview({ projectDir: dir, range: r0 })).toMatchObject({ reviewer: "codex", count: 1 });
  });

  it("ignores a rejection bound to a merge even when its net diff matches the range", async () => {
    await saveVerdict(dir, d0(), { ...rej, merge: [git("rev-parse HEAD~1").trim()] });
    expect((await rv(r0)).verdict).toBeNull();
    await expect(rejectedReview({ projectDir: dir, range: r0 })).rejects.toThrow(/needs the review that rejected that range/);
  });
});

describe("pinnedRetryRange", () => {
  it("gives both ends as full shas so moving the branch changes neither diff nor rangeVerdict", async () => {
    git("commit -qm M");
    const c1 = git("rev-parse HEAD").trim();
    fs.writeFileSync(path.join(dir, "a.js"), "export const a = 2;\n"); git("add a.js"); git("commit -qm M2");
    const c2 = git("rev-parse HEAD").trim();
    const pinned = await pinnedRetryRange({ projectDir: dir, range: "main~1..main" });
    expect(pinned).toBe(`${c1}..${c2}`);
    expect(pinned).toMatch(/^[0-9a-f]{40,64}\.\.[0-9a-f]{40,64}$/);
    const diff = git(`diff ${pinned}`).trimEnd();
    await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [issue], range: { from: c1, to: c2 } });
    fs.writeFileSync(path.join(dir, "a.js"), "export const a = 3;\n"); git("add a.js"); git("commit -qm M3");
    expect(await rangeVerdict({ projectDir: dir, range: pinned })).toMatchObject({ diff, verdict: { verdict: "rejected", range: { from: c1, to: c2 } } });
  });

  it.each(["HEAD", "..HEAD", "HEAD..", "-p..HEAD", "", null, undefined])("returns %j as given", async (value) => {
    expect(await pinnedRetryRange({ projectDir: dir, range: value })).toBe(value);
  });
});
