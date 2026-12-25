// KJC-TSK-0913: the cross-AI verdict kj already holds for each commit of a PR is
// published as ONE GitHub review (it counts in reviews.totalCount), never as a
// loose comment, never duplicated, and never when a commit has no verdict.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { approvedVerdictOf, publishPrReview } from "../../src/review/publish-pr.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { runCommand } from "../../src/utils/process.js";
import { typeChangeCommit } from "./_type-change.js";
import { verifiedSupervisorFiles } from "../../src/policy/supervisor-verify.js";

vi.mock("../../src/policy/supervisor-verify.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, verifiedSupervisorFiles: vi.fn(real.verifiedSupervisorFiles) };
});

let dir;
// A real repo, so git check-attr (linguist-generated) answers instead of failing.
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-publish-")); execFileSync("git", ["init", "-q", dir]); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const DIFFS = { aaa1111: "diff --git a/a.js b/a.js\n+const a = 1;\n", bbb2222: "diff --git a/b.js b/b.js\n+const b = 2;\n" };
const PR = { headRefOid: "bbb2222", commits: [{ oid: "aaa1111", messageHeadline: "feat: a" }, { oid: "bbb2222", messageHeadline: "fix: b" }] };
const PUBLISHED = "- `aaa1111` feat: a: approved · sonar ok\n- `bbb2222` fix: b: approved · sonar n/a\n<!-- kj-review head=bbb2222 -->";
// HU-4046: what the Sonar pre-gate stamps on a verdict that analysed every source (a.js is the code).
const SONAR = { ran: true, covered: ["a.js"] };

// KJC-BUG-0391: mmm3333 is a clean merge of main (its tree is what git merge-tree gives).
const MERGE = { rev: "mmm3333 bbb2222 main000", tree: "t1" };
// KJC-BUG-0470: sss4444 touches only what the signed seal vouches for (a hook + the provenance).
const NAMES = { sss4444: ".karajan/hooks/pre-push\n.karajan/supervisor-provenance.json\n", aaa1111: "a.js\n", bbb2222: "README.md\n" };
const gitOf = (args) => {
  if (args[3] === "--name-only") return NAMES[args.at(-1)] ?? "";
  if (args[2] === "rev-list") return args.at(-1) === "mmm3333" ? MERGE.rev : `${args.at(-1)} p0`;
  if (args[2] === "merge-tree" || args[2] === "rev-parse") return MERGE.tree;
  return DIFFS[args.at(-1)] ?? "";
};

function fakeRun({ reviews = [], posted = [], ghDirs = [], pr = PR, labels = [] } = {}) {
  return async (cmd, args, opts) => {
    if (cmd === "gh") ghDirs.push(opts?.cwd);
    if (cmd === "gh" && (args[0] === "label" || String(args[3] ?? "").endsWith("/labels"))) { labels.push(args.join(" ")); return { exitCode: 0, stdout: "" }; }
    if (cmd === "gh" && args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
    if (cmd === "git") return { exitCode: 0, stdout: gitOf(args) };
    if (cmd === "gh" && args.includes("POST")) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
    if (cmd === "gh" && String(args[1]).endsWith("/jorge/permission")) return { exitCode: 0, stdout: "write\n" };
    if (cmd === "gh" && args[0] === "api") return { exitCode: 0, stdout: JSON.stringify(reviews) };
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
}

describe("publishPrReview", () => {
  it("publishes the repeated Solomon's bias on its commit, naming the arbiter", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "rejected", reviewer: "codex", sonar: SONAR, issues: [{ id: "R-1", severity: "medium", category: "style", description: "MARKER_FINDING" }] });
    const config = { roles: { coder: { provider: "claude" }, solomon: { provider: "agy", fallback: { provider: "claude" } } } };
    const result = await runSolomonArbitration({ diff: DIFFS.aaa1111, position: "MARKER_POSITION", config, projectDir: dir, hostAgent: "claude", detectAgents: async () => ["agy", "claude", "codex"].map((name) => ({ name, available: true })), createAgentFn: (who) => ({ reviewTask: async () => who === "agy" ? { ok: false, error: "429 rate limit exceeded" } : { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_RULING" }) } }) });
    await saveVerdict(dir, DIFFS.bbb2222, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted }) });
    const lines = posted[0].find((arg) => arg.startsWith("body=")).split("\n");
    const line = lines.find((entry) => entry.includes("aaa1111"));
    expect(result.record.reviewer).toBe("solomon:claude");
    expect(line).toMatch(/same AI[^\n]*claude/i);
    expect(line).not.toMatch(/same AI[^\n]*codex/i);
    expect(lines.find((entry) => entry.includes("bbb2222"))).not.toMatch(/same AI/i);
  });
  it("marks only the commit whose verdict is from the same AI in the published body", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "approved", reviewer: "claude", sonar: SONAR, same_ai: "claude is also coder" });
    await saveVerdict(dir, DIFFS.bbb2222, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted }) });
    const lines = posted[0].find((arg) => arg.startsWith("body=")).split("\n");
    expect(lines.find((line) => line.includes("bbb2222"))).not.toMatch(/same AI/i);
    expect(lines.find((line) => line.includes("aaa1111"))).toMatch(/same AI/i);
  });
  it("every commit with an approved verdict: one review with event COMMENT, each commit, reviewer and diff hash", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR, summary: "looks right" });
    const posted = [];
    const ghDirs = [];
    const r = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, ghDirs }) });
    expect(r).toMatchObject({ published: true, commits: 2 });
    expect(posted).toHaveLength(1);
    expect(new Set(ghDirs)).toEqual(new Set([dir])); // every gh call targets the project's own repo
    const args = posted[0].join(" ");
    expect(args).toMatch(/repos\/\{owner\}\/\{repo\}\/pulls\/42\/reviews/);
    expect(args).toMatch(/event=COMMENT/);
    expect(args).toMatch(/commit_id=bbb2222/);
    expect(args).toMatch(/aaa1111.*feat: a.*codex/s);
    expect(args).toMatch(/kj-review head=bbb2222/);
  });

  // KJC-BUG-0461 (#2315): with kj run retired, publishing the verdicts is where Karajan meets every PR.
  it("the PR gets the Karajan label, on a new publish and when the review was already there", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const labels = [];
    await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ labels }) });
    expect(labels.some((l) => l.startsWith("label create Karajan"))).toBe(true);
    expect(labels).toContain("api -X POST repos/{owner}/{repo}/issues/42/labels -f labels[]=Karajan");
    const again = [];
    const r = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ labels: again, reviews: [{ body: PUBLISHED, author_association: "OWNER" }] }) });
    expect(r.published).toBe(false);
    expect(again).toContain("api -X POST repos/{owner}/{repo}/issues/42/labels -f labels[]=Karajan");
  });

  it("a commit without an approved verdict: fails naming it and publishes nothing", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    await saveVerdict(dir, DIFFS.bbb2222, { verdict: "rejected", reviewer: "codex", issues: [] });
    const posted = [];
    await expect(publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted }) })).rejects.toThrow(/bbb2222 \(fix: b\)/);
    expect(posted).toHaveLength(0);
  });

  // HU-4046: the commit gate's Sonar requirement, evaluated again where --no-verify cannot skip it.
  it("each approved line carries its Sonar proof: ok for analysed code, n/a for a docs-only commit", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR, summary: "two\nlines" });
    const posted = [];
    await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted }) });
    const lines = posted[0].find((a) => a.startsWith("body=")).split("\n");
    expect(lines.find((l) => l.startsWith("- `aaa1111`"))).toMatch(/\(diff [0-9a-f]{12}\)\. two lines · sonar ok$/);
    expect(lines.find((l) => l.startsWith("- `bbb2222`"))).toMatch(/ · sonar n\/a$/);
  });

  it("an approved code commit whose verdict carries no sonar block: fails naming it and publishes nothing", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "approved", reviewer: "codex" });
    await saveVerdict(dir, DIFFS.bbb2222, { verdict: "approved", reviewer: "codex" });
    const posted = [];
    await expect(publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted }) })).rejects.toThrow(/aaa1111 \(feat: a\): Sonar is mandatory for code/);
    expect(posted).toHaveLength(0);
  });

  it("a commit that only changes a source's type (git T) is code: without its Sonar proof nothing is published", async () => {
    const { oid, diff } = typeChangeCommit(dir);
    await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex" });
    const posted = [];
    const gh = fakeRun({ posted, pr: { headRefOid: oid, commits: [{ oid, messageHeadline: "feat: x" }] } });
    const run = (cmd, args, opts) => (cmd === "git" ? runCommand(cmd, args, opts) : gh(cmd, args, opts));
    await expect(publishPrReview({ projectDir: dir, pr: 42, run })).rejects.toThrow(/\(feat: x\): Sonar is mandatory for code/);
    expect(posted).toHaveLength(0);
  });

  it("a review for that head published before the Sonar marks: it publishes again", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const reviews = [{ body: "- `aaa1111` feat: a\n- `bbb2222` fix: b\n<!-- kj-review head=bbb2222 -->", author_association: "OWNER" }];
    expect(await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, reviews }) })).toMatchObject({ published: true });
    expect(posted).toHaveLength(1);
  });

  // KJC-BUG-0470: verify-pr accepts the owner's kj harden --commit as a signed act; publish-pr must too.
  it("the owner's seal commit needs no AI verdict: the review lists it as the sealed act", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const sealed = { signed: true, complete: true, files: new Set([".karajan/hooks/pre-push"]) };
    const pr = { headRefOid: "sss4444", commits: [PR.commits[0], { oid: "sss4444", messageHeadline: "chore(harden): sealed" }] };
    const posted = [];
    expect(await publishPrReview({ projectDir: dir, pr: 42, sealed, run: fakeRun({ posted, pr }) })).toMatchObject({ published: true, commits: 1 });
    expect(posted[0].join(" ")).toMatch(/sss4444.*sealed act/s);
    // Unsigned with a hook kj did not re-render (HU-4654), or a commit that is not the seal: still refused.
    await expect(publishPrReview({ projectDir: dir, pr: 42, sealed: { ...sealed, signed: false, files: new Set() }, run: fakeRun({ pr }) })).rejects.toThrow(/sss4444/);
  });

  it("a clean merge of main on top needs no verdict and is not listed", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const pr = { headRefOid: "mmm3333", commits: [...PR.commits, { oid: "mmm3333", messageHeadline: "Merge branch 'main'" }] };
    expect(await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, pr }) })).toMatchObject({ published: true, commits: 2 });
    expect(posted[0].join(" ")).not.toMatch(/`mmm3333`/);
  });

  it("already published for that head: it does not duplicate the review", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const r = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, reviews: [{ body: PUBLISHED, author_association: "OWNER" }] }) });
    expect(r).toMatchObject({ published: false, reason: expect.stringMatching(/already/) });
    expect(posted).toHaveLength(0);
  });

  // HU-5500 (#5500): run from any checkout, the seal is judged at the PR's head, never at HEAD.
  it("the seal commit is judged at the PR head, not at the local checkout's HEAD", async () => {
    const pr = { headRefOid: "mmm3333", commits: [{ oid: "sss4444", messageHeadline: "chore(harden): sealed" }] };
    const revs = [];
    const gh = fakeRun({ pr });
    const run = (cmd, args, opts) => {
      if (args.includes("--verify")) revs.push(args.at(-1).split(":")[0]);
      return gh(cmd, args, opts);
    };
    vi.mocked(verifiedSupervisorFiles).mockReturnValueOnce({ signed: true, complete: true, files: new Set([NAMES.sss4444.split("\n")[0]]) });
    await publishPrReview({ projectDir: dir, pr: 42, run });
    expect(verifiedSupervisorFiles).toHaveBeenLastCalledWith({ projectDir: dir, trackedOnly: true, ref: "mmm3333" });
    expect(new Set(revs)).toEqual(new Set(["sss4444", "mmm3333"]));
  });

  // HU-5247: a request to Codex that failed is retried by publishing again, and it is made once.
  it("already published for that head and Codex's review is of an earlier commit: it asks it, once", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const state = JSON.stringify({ code_review: { commit_sha: "a".repeat(40), status: "completed", has_unresolved_findings: false } });
    const comments = [{ author: { __typename: "Bot", login: "chatgpt-codex-connector" }, editor: null, body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${state} -->` }];
    const gh = fakeRun({ reviews: [{ body: PUBLISHED, author_association: "OWNER" }] });
    const run = async (cmd, args, opts) => {
      if (args[1] === "graphql") return { exitCode: 0, stdout: comments.map((c) => JSON.stringify(c)).join("\n") };
      if (args[1] === "comment") { comments.push({ body: args.at(-1) }); return { exitCode: 0, stdout: "" }; }
      return gh(cmd, args, opts);
    };
    expect(await publishPrReview({ projectDir: dir, pr: 42, run })).toMatchObject({ published: false, codex: { asked: "bbb2222" } });
    expect(await publishPrReview({ projectDir: dir, pr: 42, run })).toMatchObject({ published: false, codex: {} });
    expect(comments.map((c) => c.body).slice(1)).toEqual(["@codex review\n\n<!-- kj-head: bbb2222 -->"]);
  });

  // KJC-BUG-0477 (#3127): a retargeted stacked PR gains its base's commit under the same head.
  it("a review for that head that misses a commit of the PR: it publishes again", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const reviews = [{ body: "- `bbb2222` fix: b: approved\n<!-- kj-review head=bbb2222 -->", author_association: "OWNER" }];
    const r = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, reviews }) });
    expect(r).toMatchObject({ published: true, commits: 2 });
    expect(posted[0].join(" ")).toMatch(/`aaa1111` feat: a/);
  });

  // KJC-BUG-0456: verify-pr ignores a review by a non-member (another gh account), so it must not block publishing.
  it("a review for that head by a non-member does not count: it publishes again", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const r = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, reviews: [{ body: "…<!-- kj-review head=bbb2222 -->", author_association: "NONE" }] }) });
    expect(r).toMatchObject({ published: true, commits: 2 });
    expect(posted).toHaveLength(1);
  });

  // HU-4270: the same judge as verify-pr, a CONTRIBUTOR who can write to the repo counts.
  it("a review for that head by a CONTRIBUTOR with write permission counts: it does not duplicate it", async () => {
    for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    const reviews = [{ body: PUBLISHED, author_association: "CONTRIBUTOR", user: { login: "jorge" } }];
    expect(await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun({ posted, reviews }) })).toMatchObject({ published: false });
    expect(posted).toHaveLength(0);
  });

  it("approvedVerdictOf returns the approved verdict for a commit's exact diff and null when rejected or missing", async () => {
    await saveVerdict(dir, DIFFS.aaa1111, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    await saveVerdict(dir, DIFFS.bbb2222, { verdict: "rejected", reviewer: "codex", issues: [] });
    const run = fakeRun();
    expect(await approvedVerdictOf(dir, "aaa1111", run)).toMatchObject({ v: { verdict: "approved", reviewer: "codex" }, from: "aaa1111^" });
    expect(await approvedVerdictOf(dir, "bbb2222", run)).toBeNull();
    expect(await approvedVerdictOf(dir, "ccc3333", run)).toBeNull();
  });
});
