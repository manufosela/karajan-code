// HU-5832: the retry brief reads the PR's open findings as written, and reports a failed read instead of hiding it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { handedThreads, prFindings, retryBrief } from "../../src/review/retry-brief.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const thread = (over) => ({ isResolved: false, isOutdated: false, path: "a.js", line: 3, author: "codex", body: "fix it\nmore", url: "https://x/pr/1#r1", ...over });
const fakeGh = ({ pr = { number: 1, author: { login: "me" } }, threads = [], fail = null }) => async (_cmd, args) => {
  if (fail) return { exitCode: 1, stderr: fail, stdout: "" };
  if (args[0] === "pr") return pr ? { exitCode: 0, stdout: JSON.stringify(pr) } : { exitCode: 1, stderr: "no pull requests found for branch" };
  return { exitCode: 0, stdout: threads.map((t) => JSON.stringify(t)).join("\n") };
};

describe("prFindings", () => {
  it("keeps only open, current threads of others, with file, line, body and link", async () => {
    const run = fakeGh({ threads: [thread({}), thread({ isResolved: true, body: "RESOLVED" }), thread({ isOutdated: true, body: "OUTDATED" }), thread({ author: "me", body: "OWN" })] });
    const res = await prFindings({ projectDir: ".", run });
    expect(res.count).toBe(1);
    expect(res.section).toContain("a.js:3 (codex, https://x/pr/1#r1)");
    expect(res.section).toContain("  more");
    expect(res.section).not.toMatch(/RESOLVED|OUTDATED|OWN/);
  });

  it("is empty without a PR and reports a failed read", async () => {
    expect(await prFindings({ projectDir: ".", run: fakeGh({ pr: null }) })).toMatchObject({ count: 0, error: null });
    expect((await prFindings({ projectDir: ".", run: fakeGh({ fail: "auth required" }) })).error).toBe("auth required");
  });
});

describe("retryBrief", () => {
  const logger = { warn: () => {} };
  it("names the failed GitHub read when there is nothing else to retry from", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-retry-brief-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const run = async (cmd, args) => (cmd === "git" ? { exitCode: 0, stdout: "" } : fakeGh({ fail: "boom" })(cmd, args));
    await expect(retryBrief({ projectDir: dir, logger, run })).rejects.toThrow(/needs the review that rejected.*boom/);
  });

  it("retries from the recorded rejection when the PR read fails, and warns of the failed read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-retry-brief-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const diff = "diff --git a/a.js b/a.js\n+export const a = 1;\n";
    await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [{ id: "R-1", severity: "high", file: "a.js", line: 1, description: "MARKER_RECORDED guard a" }] });
    const warn = vi.fn();
    const run = async (cmd, args) => (cmd === "git" ? { exitCode: 0, stdout: diff } : fakeGh({ fail: "auth required" })(cmd, args));
    const brief = await retryBrief({ projectDir: dir, logger: { warn }, run });
    expect(brief.review.section).toContain("MARKER_RECORDED guard a");
    expect(brief.pr.error).toBe("auth required");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auth required"));
  });
});

describe("branchPr resolves the current branch PR (HU-6159)", () => {
  it("ignores a tracked PR of another head branch, reads the current branch PR for findings and handed threads, and surfaces gh errors", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "kj-branch-pr-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const [origin, repo] = [join(root, "origin.git"), join(root, "repo")];
    const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@e", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
    git(root, "init", "--bare", "-q", "-b", "main", origin); git(root, "clone", "-q", origin, repo);
    writeFileSync(join(repo, "a.js"), "export const a = 1;\n"); git(repo, "add", "a.js"); git(repo, "commit", "-qm", "init"); git(repo, "push", "-q", "-u", "origin", "main");
    git(repo, "checkout", "-qb", "feat/p1"); git(repo, "push", "-q", "-u", "origin", "feat/p1"); git(repo, "fetch", "-q");
    git(repo, "checkout", "-qb", "feat/p2", "origin/feat/p1");
    let prs = { tracked: { number: 11, author: { login: "me" }, headRefName: "feat/p1" } };
    const threads = { 11: [thread({ id: "PRRT_1", body: "MARKER_PR1" })], 22: [thread({ id: "PRRT_2", body: "MARKER_PR2" })] };
    const run = async (_cmd, args) => {
      if (args[0] === "api") { const n = Number(args.find((a) => a.startsWith("number="))?.slice(7) ?? 11); return { exitCode: 0, stdout: (threads[n] ?? []).map((t) => JSON.stringify(t)).join("\n"), stderr: "" }; }
      let sel = null; for (let i = 2; i < args.length; i += 1) { if (["--json", "-q", "--jq"].includes(args[i])) { i += 1; continue; } if (!args[i].startsWith("-")) { sel = args[i]; break; } }
      const hit = prs[sel ?? "tracked"];
      if (!hit) return { exitCode: 1, stdout: "", stderr: "no pull requests found for branch" };
      return hit.err ? { exitCode: 1, stdout: "", stderr: hit.err } : { exitCode: 0, stdout: JSON.stringify(hit), stderr: "" };
    };
    expect(await prFindings({ projectDir: repo, run })).toMatchObject({ count: 0, error: null });
    git(repo, "branch", "-u", "origin/main");
    prs = { "feat/p2": { number: 22, author: { login: "me" }, headRefName: "feat/p2" } };
    appendCardEvent(repo, "HU-6159", { threads: [{ id: "PRRT_2", side: "coder" }], head: "abc" });
    const found = await prFindings({ projectDir: repo, run });
    expect(found).toMatchObject({ count: 1, error: null });
    expect(found.section).toContain("MARKER_PR2");
    expect((await handedThreads({ projectDir: repo, cardId: "HU-6159", run })).map((t) => t.id)).toEqual(["PRRT_2"]);
    prs = { tracked: { number: 11, author: { login: "me" }, headRefName: "feat/p1" }, "feat/p2": { err: "HTTP 502" } };
    expect(await prFindings({ projectDir: repo, run })).toMatchObject({ count: 0, error: "HTTP 502" });
  });
});
