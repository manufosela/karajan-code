import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commit, dir, git, merge, reviewer, run, useBaseMergeRepo, write } from "./_base-merge-repo.js";

import { baselineBindingHolds, baselineRunner, commitBaseline, isAutomaticMerge, rangeBaseline, rangeResolution } from "../../src/review/merge-scope.js";
import { diffHash, loadVerdict } from "../../src/review/verdict-store.js";
import { gitConfigEnv } from "../../src/utils/git-diff-format.js";
import { lastMergeSides } from "../../src/review/range-commits.js";
import { uncoveredCommits } from "../../src/git/pr-branch.js";
import { publishPrReview } from "../../src/review/publish-pr.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { runCommand } from "../../src/utils/process.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6379: committed base merge review, baseline and Git configuration", () => {
  useBaseMergeRepo();

  const octopus = (extra = false) => {
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "-qb", "one", "main");
    const one = commit({ "one.md": "MARKER_ONE\n" }, "one");
    git("checkout", "-qb", "two", "main");
    const two = commit({ "two.md": "MARKER_TWO\n" }, "two");
    git("checkout", "-q", "main");
    git("merge", "--no-ff", "-qm", "base joins", "one", "two");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-q", "feature");
    git("merge", "--no-ff", "--no-commit", "one", "two");
    if (extra) { write("manual.md", "MARKER_MANUAL\n"); git("add", "manual.md"); }
    git("commit", "-qm", "octopus");
    return { from, oid: git("rev-parse", "HEAD").trim(), one, two };
  };

  it("folds octopus parents and accepts a clean base merge without a verdict", async () => {
    const { from, oid, one, two } = octopus();
    const gitRun = (args) => runCommand("git", ["-C", dir, ...args]);
    const noGit = vi.fn();
    expect(await lastMergeSides(noGit, oid, [from, one])).toEqual([from, one]);
    expect(noGit).not.toHaveBeenCalled();
    const [fold, last] = await lastMergeSides(gitRun, oid, [from, one, two]);
    expect(last).toBe(two);
    expect(git("show", "-s", "--format=%P", fold).trim().split(" ")).toEqual([from, one]);
    const scope = await rangeResolution({ projectDir: dir, range: { from, to: oid }, base: "main", run: runCommand });
    expect(scope.clean).toBe(true);
    expect(scope.automatic.has(oid)).toBe(true);
    expect(await isAutomaticMerge(dir, oid, runCommand)).toBe(true);
    expect((await run(`${from}..${oid}`)).verdict).toBe("approved");
    expect(reviewer).not.toHaveBeenCalled();
    expect(await uncoveredCommits({ projectDir: dir, base: "main" })).toEqual([]);
    const posted = [];
    const pr = { headRefOid: oid, headRefName: "feature", baseRefName: "main", commits: [{ oid, messageHeadline: "octopus" }] };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5);
    expect(body).not.toMatch(new RegExp(`^.*${oid.slice(0, 7)}.*octopus`, "m"));
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ ok: true });
  });

  it("reviews only a file added manually to an otherwise clean octopus", async () => {
    const { from, oid } = octopus(true);
    const scope = await rangeResolution({ projectDir: dir, range: { from, to: oid }, base: "main", run: runCommand });
    expect(scope.clean).toBe(false);
    expect(await isAutomaticMerge(dir, oid, runCommand)).toBe(false);
    seedRagLedger(dir, ["manual.md"]);
    expect((await run(`${from}..${oid}`)).verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    const input = reviewer.mock.calls[0][0];
    const prompt = `${input.rendered}\n${input.task}`;
    expect(prompt).toContain("MARKER_MANUAL");
    expect(prompt).not.toContain("MARKER_ONE");
    expect(prompt).not.toContain("MARKER_TWO");
  });

  it("does not classify a manually resolved octopus conflict as automatic", async () => {
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "-qb", "one", "main");
    const one = commit({ "CHANGELOG.md": "MARKER_ONE\n" }, "one");
    git("checkout", "-qb", "two", "main");
    const two = commit({ "CHANGELOG.md": "MARKER_TWO\n" }, "two");
    git("checkout", "-q", "main");
    git("merge", "--no-ff", "-qm", "first", "one");
    try { git("merge", "--no-ff", "--no-commit", "two"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLVED\n"); git("add", "CHANGELOG.md"); git("commit", "-qm", "join");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-q", "feature");
    write("CHANGELOG.md", "MARKER_RESOLVED\n"); git("add", "CHANGELOG.md");
    const tree = git("write-tree").trim();
    const oid = git("commit-tree", tree, "-p", from, "-p", one, "-p", two, "-m", "manual octopus").trim();
    git("reset", "--hard", oid);
    const scope = await rangeResolution({ projectDir: dir, range: { from, to: oid }, base: "main", run: runCommand });
    expect(scope.clean).toBe(false);
    expect(await isAutomaticMerge(dir, oid, runCommand)).toBe(false);
    seedRagLedger(dir, ["CHANGELOG.md"]);
    expect((await run(`${from}..${oid}`)).verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(`${reviewer.mock.calls[0][0].rendered}\n${reviewer.mock.calls[0][0].task}`).toContain("MARKER_RESOLVED");
  });

  it("recognizes a clean merge of unrelated histories as automatic", async () => {
    git("checkout", "-qb", "feature");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "--orphan", "unrelated");
    git("rm", "-q", "-f", "-r", ".");
    const base = commit({ "unrelated.md": "MARKER_UNRELATED\n" }, "unrelated root");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    git("merge", "--allow-unrelated-histories", "--no-ff", "-qm", "merge unrelated", "unrelated");
    const oid = git("rev-parse", "HEAD").trim();
    const scope = await rangeResolution({ projectDir: dir, range: { from, to: oid }, base: "main", run: runCommand });
    expect(scope.clean).toBe(true);
    expect(scope.automatic.has(oid)).toBe(true);
    expect(await isAutomaticMerge(dir, oid, runCommand)).toBe(true);
  });

  it.each(["default", "encoding", "identity"])("recomputes the same baseline for independent conflicting base commits with %s", async (setting) => {
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_FEATURE\n" }, "feature");
    const from = git("rev-parse", "HEAD").trim();
    git("checkout", "-qb", "base-one", "main");
    const one = commit({ "CHANGELOG.md": "MARKER_BASE_ONE\n" }, "base one");
    git("checkout", "-qb", "base-two", "main");
    const two = commit({ "CHANGELOG.md": "MARKER_BASE_TWO\n" }, "base two");
    try { git("merge", "--no-commit", "--no-ff", one); } catch {}
    write("CHANGELOG.md", "MARKER_BASE_ONE\nMARKER_BASE_TWO\n");
    git("add", "CHANGELOG.md");
    git("commit", "-qm", "join base");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-q", "feature");
    for (const parent of [one, two]) {
      try { git("merge", "--no-commit", "--no-ff", parent); } catch {}
      write("CHANGELOG.md", `MARKER_FEATURE\nMARKER_RESOLUTION\n${parent === one ? "MARKER_BASE_ONE" : "MARKER_BASE_ONE\nMARKER_BASE_TWO"}\n`);
      git("add", "CHANGELOG.md");
      git("commit", "-qm", "merge base parent");
    }
    const tip = git("rev-parse", "HEAD").trim(), range = { from, to: tip };
    const first = await rangeResolution({ projectDir: dir, range, base: "main", run: runCommand });
    if (setting === "encoding") git("config", "i18n.commitEncoding", "ISO-8859-1");
    const configuredRun = setting === "identity" ? (cmd, args, opts = {}) => runCommand(cmd, args, { ...opts, env: { GIT_AUTHOR_NAME: "MARKER_AUTHOR", GIT_COMMITTER_NAME: "MARKER_COMMITTER", ...opts.env } }) : runCommand;
    seedRagLedger(dir, ["CHANGELOG.md"]);
    await run(`${from}..${tip}`);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = await rangeResolution({ projectDir: dir, range, base: "main", run: configuredRun });
    const verdict = await loadVerdict(dir, diffHash(git("diff", `${from}..${tip}`)));
    expect(first?.tree).toBeTruthy();
    expect(second?.tree).toBe(first.tree);
    expect(await rangeBaseline(dir, range, "origin/main", configuredRun)).toBe(first.tree);
    expect(baselineBindingHolds(verdict, { ...range, baseline: second.tree })).toBe(true);
  });

  it("rangeResolution uses the automatic merge tree and identifies the merge and its parents", async () => {
    const oid = merge();
    const parents = git("show", "-s", "--format=%P", oid).trim().split(" ");
    const automatic = await runCommand("git", ["-C", dir, "merge-tree", "--write-tree", ...parents]);
    const range = { from: parents[0], to: oid };
    const scope = await rangeResolution({ projectDir: dir, range, base: "main", run: runCommand });
    expect(scope.tree).toBe(automatic.stdout.split("\n")[0]);
    expect(scope.parents).toEqual(parents);
    expect([...scope.work]).toEqual([oid]);
    expect(scope.clean).toBe(false);
    const scopedDiff = git("diff", scope.tree, oid);
    expect(scopedDiff).toContain("MARKER_RESOLUTION");
    expect(scopedDiff).not.toContain("MARKER_UPSTREAM");
  });

  it("rangeResolution retains fixes on top and rangeBaseline returns the same tree", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    const tip = commit({ "src/fix.js": "const MARKER_FIX = 1;\n" }, "fix");
    const range = { from, to: tip };
    const scope = await rangeResolution({ projectDir: dir, range, base: "main", run: runCommand });
    expect(scope.work).toEqual(new Set([tip, oid]));
    expect(scope.parents).toBeNull();
    expect(await rangeBaseline(dir, range, "origin/main", runCommand)).toBe(scope.tree);
    const scopedDiff = git("diff", scope.tree, tip);
    expect(scopedDiff).toContain("MARKER_RESOLUTION");
    expect(scopedDiff).toContain("MARKER_FIX");
    expect(scopedDiff).not.toContain("MARKER_UPSTREAM");
  });

  it.each(["renormalize", "rename limit", "global attributes", "checkout attributes", "encoding", "identity"])("recomputes the same range baseline with %s", async (setting) => {
    let oid;
    if (setting === "renormalize" || setting === "rename limit") {
      const files = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`file${i}.txt`, `MARKER_INITIAL_${i}\r\nline two\r\nline three\r\n`]));
      commit(files, "prepare files");
      git("checkout", "-qb", "feature");
      if (setting === "renormalize") write(".gitattributes", "*.txt text\n");
      for (let i = 0; i < 4; i++) {
        if (setting === "rename limit") git("mv", `file${i}.txt`, `renamed${i}.txt`);
        write(setting === "rename limit" ? `renamed${i}.txt` : `file${i}.txt`, `MARKER_BRANCH_${i}\r\nline two\r\nline three\r\n`);
      }
      write("CHANGELOG.md", "MARKER_BRANCH\n");
      git("add", "-A"); git("commit", "-qm", "feature");
      git("checkout", "-q", "main");
      for (let i = 0; i < 4; i++) write(`file${i}.txt`, `MARKER_BASE_${i}\r\nline two\r\nline three\r\n`);
      write("CHANGELOG.md", "MARKER_BASE\n");
      git("add", "-A"); git("commit", "-qm", "base");
      git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
      git("checkout", "-q", "feature");
      try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
      write("CHANGELOG.md", "MARKER_RESOLVED\n");
      for (let i = 0; i < 4; i++) write(setting === "rename limit" ? `renamed${i}.txt` : `file${i}.txt`, `MARKER_RESOLVED_${i}\nline two\nline three\n`);
      git("add", "-A"); git("commit", "-qm", "merge");
      oid = git("rev-parse", "HEAD").trim();
    } else oid = merge();
    const range = { from: git("rev-parse", `${oid}^`).trim(), to: oid };
    const initial = await rangeResolution({ projectDir: dir, range, base: "main", run: runCommand });
    if (setting === "renormalize") git("config", "merge.renormalize", "true");
    if (setting === "rename limit") git("config", "merge.renameLimit", "1");
    if (setting === "global attributes") {
      const attributes = path.join(dir, "MARKER_attributes");
      fs.writeFileSync(attributes, "* merge=union\n");
      git("config", "core.attributesFile", attributes);
    }
    if (setting === "checkout attributes") write(".gitattributes", "* merge=union\n");
    if (setting === "encoding") git("config", "i18n.commitEncoding", "ISO-8859-1");
    const configuredRun = setting === "identity" ? (cmd, args, opts = {}) => runCommand(cmd, args, { ...opts, env: { GIT_AUTHOR_NAME: "MARKER_AUTHOR", GIT_COMMITTER_NAME: "MARKER_COMMITTER", ...opts.env } }) : runCommand;
    const configured = await rangeResolution({ projectDir: dir, range, base: "main", run: configuredRun });
    expect(initial?.tree).toBeTruthy();
    expect(configured?.tree).toBe(initial.tree);
    expect(await rangeBaseline(dir, range, "origin/main", configuredRun)).toBe(initial.tree);
  });

  it("baselineBindingHolds accepts only the reviewed range and baseline for scoped verdicts", () => {
    const range = { from: "MARKER_FROM", to: "MARKER_TO", base: "main", baseline: "MARKER_BASELINE" };
    const verdict = { range };
    expect(baselineBindingHolds(verdict, { ...range })).toBe(true);
    expect(baselineBindingHolds(verdict, { ...range, from: "MARKER_OTHER_FROM" })).toBe(false);
    expect(baselineBindingHolds(verdict, { ...range, to: "MARKER_OTHER_TO" })).toBe(false);
    expect(baselineBindingHolds(verdict, { ...range, baseline: "MARKER_OTHER_BASELINE" })).toBe(false);
    expect(baselineBindingHolds(verdict, null)).toBe(false);
    expect(baselineBindingHolds({ range: { from: range.from, to: range.to } }, null)).toBe(true);
  });

  it.each([["union", "text", false], ["text", "union", true]])("uses each merge's parent attributes when %s changes to %s", async (initial, changed, automatic) => {
    const from = commit({ ".gitattributes": `CHANGELOG.md merge=${initial}\n` }, "initial attributes");
    git("checkout", "-qb", "feature");
    commit({ ".gitattributes": `CHANGELOG.md merge=${changed}\n`, "CHANGELOG.md": "MARKER_BRANCH\n" }, "change attributes and branch");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n", "src/upstream.js": "MARKER_UPSTREAM\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch (error) { if (automatic) throw error; }
    if (!automatic) { write("CHANGELOG.md", "MARKER_BRANCH\nMARKER_BASE\n"); git("add", "CHANGELOG.md"); }
    git("commit", "-qm", "merge base");
    const oid = git("rev-parse", "HEAD").trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_INITIAL\n" }, "undo merge resolution");
    const scope = await rangeResolution({ projectDir: dir, range: { from, to: tip }, base: "main", run: runCommand });
    const baseline = await commitBaseline(dir, oid, runCommand);
    expect(await isAutomaticMerge(dir, oid, runCommand)).toBe(automatic);
    expect(scope).not.toBeNull();
    if (automatic) expect(scope.solved.has(oid)).toBe(false);
    else {
      expect(scope.solved.get(oid)).toBe(baseline.from);
      seedRagLedger(dir, [".gitattributes", "CHANGELOG.md", "src/upstream.js"]);
      await run(`${from}..${tip}`);
      const input = reviewer.mock.calls[0][0];
      expect(`${input.rendered}\n${input.task}`).toContain("<<<<<<<");
      expect(`${input.rendered}\n${input.task}`).toContain("MARKER_BRANCH");
      expect(`${input.rendered}\n${input.task}`).not.toContain("MARKER_UPSTREAM");
    }
  });

  it("appends git config entries and pins the baseline runner to its source attributes", async () => {
    const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "merge.renormalize", GIT_CONFIG_VALUE_0: "true" };
    expect(gitConfigEnv([["merge.renormalize", "false"]], env)).toEqual({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_1: "merge.renormalize", GIT_CONFIG_VALUE_1: "false" });
    const capture = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "" });
    await baselineRunner(capture, "MARKER_SOURCE")("git", ["status"]);
    const options = capture.mock.calls[0][2];
    expect(options.env).toMatchObject({ GIT_ATTR_SOURCE: "MARKER_SOURCE", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_PARAMETERS: "" });
    const entries = Array.from({ length: Number(options.env.GIT_CONFIG_COUNT) }, (_, i) => [options.env[`GIT_CONFIG_KEY_${i}`], options.env[`GIT_CONFIG_VALUE_${i}`]]);
    expect(entries).toContainEqual(["merge.renormalize", "false"]);
  });
});
