import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commit, dir, git, merge, reviewer, run, useBaseMergeRepo, write } from "./_base-merge-repo.js";

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { uncoveredCommits } from "../../src/git/pr-branch.js";
import { rangeBaseline } from "../../src/review/merge-scope.js";
import { approvedVerdictOf, publishPrReview } from "../../src/review/publish-pr.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { runCommand } from "../../src/utils/process.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6379: committed base merge review, publication", () => {
  useBaseMergeRepo();

  it("accepts a scoped range approval in uncovered, publication and verification", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\nMARKER_FIX\n" }, "fix");
    await saveVerdict(dir, git("diff", `${from}^..${from}`), { verdict: "approved", reviewer: "codex" });
    await saveVerdict(dir, git("diff", `${tip}^..${tip}`), { verdict: "approved", reviewer: "codex" });
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    const posted = [];
    const pr = { headRefOid: tip, headRefName: "feature", baseRefName: "main", commits: [oid, tip].map((sha) => ({ oid: sha, messageHeadline: git("show", "-s", "--format=%s", sha).trim() })) };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(git("diff", `${from}..${tip}`)).toContain("MARKER_UPSTREAM");
    expect(await uncoveredCommits({ projectDir: dir, base: "main" })).toEqual([]);
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5);
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ ok: true });
  });

  it("counts a baseline-bound verdict only for the matching base and falls back to a later range", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    const range = { from, to: oid };
    git("update-ref", "refs/remotes/origin/other", git("merge-base", from, `${oid}^2`).trim());
    const baseline = await rangeBaseline(dir, range, "origin/main", runCommand);
    await saveVerdict(dir, git("diff", `${from}..${oid}`), { verdict: "approved", reviewer: "codex", range: { ...range, baseline } });
    expect((await approvedVerdictOf(dir, oid, runCommand, [], "origin/main"))?.from).toBe(baseline);
    expect(await approvedVerdictOf(dir, oid, runCommand, [], "origin/other")).toBeNull();
    expect(await approvedVerdictOf(dir, oid, runCommand)).toBeNull();
    const posted = [];
    const pr = { headRefOid: oid, headRefName: "feature", baseRefName: "other", commits: [{ oid, messageHeadline: "merge" }] };
    const gh = async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST")) posted.push(args);
      return { exitCode: 0, stdout: "[]" };
    };
    await expect(publishPrReview({ projectDir: dir, pr: 7, run: gh })).rejects.toThrow();
    expect(posted).toEqual([]);
    const tip = commit({ "CHANGELOG.md": "MARKER_LATER_FIX\n" }, "fix");
    await saveVerdict(dir, git("diff", `${from}..${tip}`), { verdict: "approved", reviewer: "codex", range: { from, to: tip } });
    expect(await approvedVerdictOf(dir, oid, runCommand, [tip], "origin/other")).toMatchObject({ to: tip, from: `${oid}^` });
  });

  it.each(["local attributes", "later tracked attributes"])("requires a verdict for a union merge with %s", async (setting) => {
    git("checkout", "-qb", "feature");
    const feature = commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    const attributes = path.join(dir, "MARKER_attributes");
    fs.writeFileSync(attributes, "* merge=union\n");
    git("config", "core.attributesFile", attributes);
    git("merge", "--no-ff", "-qm", "union merge", "main");
    const oid = git("rev-parse", "HEAD").trim();
    if (setting === "later tracked attributes") {
      git("config", "--unset", "core.attributesFile");
      const later = commit({ ".gitattributes": "* merge=union\n" }, "attributes");
      await saveVerdict(dir, git("diff", `${later}^..${later}`), { verdict: "approved", reviewer: "codex" });
    }
    const tip = git("rev-parse", "HEAD").trim();
    const automatic = await runCommand("git", ["-C", dir, "merge-tree", "--write-tree", feature, base]);
    expect(automatic.exitCode).toBe(0);
    expect(automatic.stdout.split("\n")[0]).toBe(git("rev-parse", `${oid}^{tree}`).trim());
    await saveVerdict(dir, git("diff", `${feature}^..${feature}`), { verdict: "approved", reviewer: "codex" });
    const posted = [];
    let pr = { headRefOid: feature, headRefName: "feature", baseRefName: "main", commits: [{ oid: feature, messageHeadline: "feature" }] };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    await publishPrReview({ projectDir: dir, pr: 7, run: gh() });
    const featureBody = posted.pop().find((arg) => arg.startsWith("body=")).slice(5);
    pr = { ...pr, headRefOid: tip, commits: [feature, oid, ...(tip === oid ? [] : [tip])].map((sha) => ({ oid: sha, messageHeadline: git("show", "-s", "--format=%s", sha).trim() })) };
    const reviews = [{ body: featureBody, author_association: "OWNER" }];
    expect((await uncoveredCommits({ projectDir: dir, base: "main" })).map((row) => row.sha)).toContain(oid);
    await expect(publishPrReview({ projectDir: dir, pr: 7, run: gh() })).rejects.toThrow(oid.slice(0, 7));
    expect(posted).toEqual([]);
    const before = await verifyPrReview({ projectDir: dir, pr: 7, run: gh(reviews) });
    expect(before.ok).toBe(false);
    expect(before.problems.join("\n")).toContain(oid.slice(0, 7));
    seedRagLedger(dir, ["CHANGELOG.md"]);
    await run(`${oid}^..${oid}`);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(await uncoveredCommits({ projectDir: dir, base: "main" })).toEqual([]);
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5);
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ ok: true });
  });

  it("invalidates a range approval when a local merge driver is removed", async () => {
    commit({ "conflict.txt": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    const feature = commit({ "CHANGELOG.md": "MARKER_BRANCH\n", "conflict.txt": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n", "conflict.txt": "MARKER_BASE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    git("config", "merge.mine.driver", "true");
    write(".git/info/attributes", "CHANGELOG.md merge=mine\n");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("conflict.txt", "MARKER_RESOLVED\n");
    git("add", "CHANGELOG.md", "conflict.txt");
    git("commit", "-qm", "merge");
    const oid = git("rev-parse", "HEAD").trim();
    const range = `${feature}..${oid}`;
    await saveVerdict(dir, git("diff", `${feature}^..${feature}`), { verdict: "approved", reviewer: "codex" });
    seedRagLedger(dir, ["CHANGELOG.md", "conflict.txt"]);
    expect((await run(range)).verdict).toBe("approved");
    const verdict = await loadVerdict(dir, diffHash(git("diff", range)));
    expect(verdict.range).toMatchObject({ from: feature, to: oid, base: "main" });
    expect(verdict.range.baseline).toBeTruthy();
    const posted = [];
    const pr = { headRefOid: oid, headRefName: "feature", baseRefName: "main", commits: [feature, oid].map((sha) => ({ oid: sha, messageHeadline: "commit" })) };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted.pop().find((arg) => arg.startsWith("body=")).slice(5);
    git("config", "--unset", "merge.mine.driver");
    write(".git/info/attributes", "");
    expect((await reviewGateCommand({ config: { projectDir: dir }, flags: { check: true, range }, logger: { info() {}, warn() {}, error() {} } })).ok).toBe(false);
    expect((await uncoveredCommits({ projectDir: dir, base: "main" })).map((row) => row.sha)).toContain(oid);
    await expect(publishPrReview({ projectDir: dir, pr: 7, run: gh() })).rejects.toThrow(oid.slice(0, 7));
    expect(posted).toEqual([]);
    const verified = await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) });
    expect(verified.ok).toBe(false);
    expect(verified.problems.join("\n")).toContain(oid.slice(0, 7));
  });

  it("publishes the baseline alongside the diff hash once", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\nMARKER_FIX\n" }, "fix");
    const baseline = await rangeBaseline(dir, { from, to: tip }, "origin/main", runCommand);
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    await saveVerdict(dir, git("diff", `${tip}^..${tip}`), { verdict: "approved", reviewer: "codex" });
    const posted = [];
    const pr = { headRefOid: tip, headRefName: "feature", baseRefName: "main", commits: [{ oid, messageHeadline: "merge" }, { oid: tip, messageHeadline: "fix" }] };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((review) => JSON.stringify(review)).join("\n") };
      if (args[0] === "api" && args[1]?.endsWith("/reviews")) return { exitCode: 0, stdout: JSON.stringify(reviews) };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5);
    expect(body).toContain(`${diffHash(git("diff", `${from}..${tip}`)).slice(0, 12)}), without what the base brings, from tree ${baseline.slice(0, 12)}`);
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ published: false });
    expect(posted).toHaveLength(1);
  });
  it("binds a release range approval to release for checks and publication", async () => {
    git("update-ref", "refs/remotes/origin/release", git("rev-parse", "HEAD").trim());
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_RELEASE_CHANGE\n" }, "feature");
    const range = `${from}..${tip}`;
    const config = { projectDir: dir };
    const logger = { info() {}, warn() {}, error() {} };
    seedRagLedger(dir, ["CHANGELOG.md"]);
    expect((await reviewGateCommand({ config, flags: { range, base: "release" }, logger })).verdict).toBe("approved");
    const diff = git("diff", range);
    const verdict = await loadVerdict(dir, diffHash(diff));
    expect(verdict.range).toMatchObject({ from, to: tip, base: "release" });
    expect(await approvedVerdictOf(dir, tip, runCommand, [], "origin/release")).not.toBeNull();
    expect(await approvedVerdictOf(dir, tip, runCommand, [], "origin/main")).toBeNull();
    expect(await uncoveredCommits({ projectDir: dir, base: "release" })).toEqual([]);
    expect((await uncoveredCommits({ projectDir: dir, base: "main" })).map((row) => row.sha)).toContain(tip);
    const posted = [];
    const gh = (base) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify({ headRefOid: tip, headRefName: "feature", baseRefName: base, commits: [{ oid: tip, messageHeadline: "feature" }] }) };
      if (args.includes("POST")) posted.push(args);
      return { exitCode: 0, stdout: "[]" };
    };
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh("release") })).toMatchObject({ published: true });
    posted.length = 0;
    await expect(publishPrReview({ projectDir: dir, pr: 7, run: gh("main") })).rejects.toThrow();
    expect(posted).toEqual([]);
    expect((await reviewGateCommand({ config, flags: { check: true, range }, logger })).ok).toBe(false);
    write("CHANGELOG.md", "MARKER_RELEASE_CHANGE\n");
    git("reset", "--soft", from);
    expect((await reviewGateCommand({ config, flags: { check: true }, logger })).ok).toBe(false);
    await saveVerdict(dir, diff, { ...verdict, reviewer: "solomon:agy", arbitration: { ruling: "approve" } });
    expect((await reviewGateCommand({ config, flags: { check: true, range }, logger })).ok).toBe(false);
    expect((await reviewGateCommand({ config, flags: { check: true }, logger })).ok).toBe(false);
  });

  it.each([undefined, "main"])("keeps ordinary range binding without a different base: %s", async (base) => {
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_ORDINARY\n" }, "feature");
    seedRagLedger(dir, ["CHANGELOG.md"]);
    expect((await reviewGateCommand({ config: { projectDir: dir }, flags: { range: `${from}..${tip}`, ...(base ? { base } : {}) }, logger: { info() {}, warn() {}, error() {} } })).verdict).toBe("approved");
    expect((await loadVerdict(dir, diffHash(git("diff", `${from}..${tip}`)))).range).toEqual({ from, to: tip });
  });

  it.each(["three-dot", "missing"])("rejects an invalid explicit base before review: %s", async (kind) => {
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_INVALID\n" }, "feature");
    git("update-ref", "refs/remotes/origin/release", from);
    const flags = kind === "three-dot" ? { range: `${from}...${tip}`, base: "release" } : { range: `${from}..${tip}`, base: "missing" };
    await expect(reviewGateCommand({ config: { projectDir: dir }, flags, logger: { info() {}, warn() {}, error() {} } })).rejects.toThrow();
    expect(reviewer).not.toHaveBeenCalled();
  });

});
