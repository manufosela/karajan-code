// HU-6159: unit tests for branchPullRequest, isNoPr, askThrowing, and askResult.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { askResult, askThrowing, branchPullRequest, isNoPr } from "../../src/hu/branch-pr.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const makeRepo = (branch = "feat/p2") => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kj-branch-pr-unit-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.js"), "export const MARKER_A = 1;\n");
  git("add", "a.js"); git("commit", "-qm", "init");
  if (branch) git("checkout", "-qb", branch);
  else git("checkout", "--detach", "-q", "HEAD");
  return dir;
};

describe("branchPullRequest", () => {
  it("discards a PR on the tracked branch, returns the current branch PR, and returns null when neither exists", async () => {
    const dir = makeRepo("feat/p2");
    const calls = [];
    const ask = async (args) => {
      calls.push(args);
      return args[2] === "feat/p2" ? { number: 2, headRefName: "feat/p2" } : { number: 1, headRefName: "feat/p1" };
    };
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask })).toEqual({ number: 2, headRefName: "feat/p2" });
    expect(calls.map((c) => c.slice(0, -1))).toEqual([["pr", "view", "--json"], ["pr", "view", "feat/p2", "--json"]]);
    expect(new Set(calls[0][3].split(","))).toEqual(new Set(["number", "headRefName", "state"]));
    expect(new Set(calls[1][4].split(","))).toEqual(new Set(["number", "headRefName", "state"]));
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: async () => null })).toBeNull();
  });

  it("finds an open tracked PR of a renamed branch only when no local branch has its head name, and never a merged or closed one", async () => {
    const dir = makeRepo("feat/p2");
    const askPr = (tracked, named = null) => async (args) => (args[2] === "feat/p2" ? named : tracked);

    const openP1 = { number: 1, state: "OPEN", headRefName: "feat/p1" };
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: askPr(openP1) })).toEqual(openP1);
    const openP2 = { number: 2, state: "OPEN", headRefName: "feat/p2" };
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: askPr(openP1, openP2) })).toEqual(openP2);
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: askPr({ number: 1, state: "MERGED", headRefName: "feat/p1" }) })).toBeNull();
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: askPr({ number: 1, state: "CLOSED", headRefName: "feat/p1" }) })).toBeNull();

    execFileSync("git", ["-C", dir, "branch", "feat/p1"], { env: isolatedGitEnv(), stdio: "ignore" });
    expect(await branchPullRequest({ projectDir: dir, fields: ["number"], ask: askPr(openP1) })).toBeNull();
  });

  it("rethrows non-no-PR errors from either question and asks only once on detached HEAD", async () => {
    const dir = makeRepo("feat/p2");
    await expect(branchPullRequest({ projectDir: dir, fields: ["number"], ask: async () => { throw new Error("boom 1"); } })).rejects.toThrow("boom 1");
    await expect(branchPullRequest({
      projectDir: dir,
      fields: ["number"],
      ask: async (args) => { if (args[2] === "feat/p2") throw new Error("boom 2"); return null; },
    })).rejects.toThrow("boom 2");

    const detached = makeRepo(null);
    const calls = [];
    const res = await branchPullRequest({ projectDir: detached, fields: ["number"], ask: async (args) => { calls.push(args); return { number: 9 }; } });
    expect(res).toEqual({ number: 9 });
    expect(calls).toEqual([["pr", "view", "--json", "number"]]);
  });
});

describe("isNoPr, askThrowing, and askResult", () => {
  it("recognizes no-PR messages and handles success, no-PR, and errors in askThrowing and askResult", async () => {
    expect(isNoPr("no pull requests found for branch")).toBe(true);
    expect(isNoPr("HTTP 502")).toBe(false);
    expect(isNoPr(null)).toBe(false);

    expect(await askThrowing(async () => '{"number":1}')([])).toEqual({ number: 1 });
    expect(await askThrowing(async () => { throw Object.assign(new Error("x"), { stderr: "No pull request found" }); })([])).toBeNull();
    await expect(askThrowing(async () => { throw Object.assign(new Error("auth"), { stderr: "auth" }); })([])).rejects.toThrow("auth");

    expect(await askResult(async () => ({ exitCode: 0, stdout: '{"number":2}', stderr: "" }), ".")([])).toEqual({ number: 2 });
    expect(await askResult(async () => ({ exitCode: 1, stdout: "", stderr: "no pull requests found" }), ".")([])).toBeNull();
    await expect(askResult(async () => ({ exitCode: 1, stdout: "", stderr: "HTTP 500" }), ".")([])).rejects.toThrow("HTTP 500");
  });
});
