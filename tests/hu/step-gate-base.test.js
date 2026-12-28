// HU-5830: the step gate resolves the card's base as kj does for a repo without origin (its default branch, master on
// a CI runner), takes --base when given, and refuses naming the base when none of them exists.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { BASE_EXPLICIT, LANE_BASE_FILE } from "../../src/config/base-branch.js";
import { assertStep } from "../../src/hu/step-gate.js";

describe("assertStep resolves the card's base", () => {
  let dir;
  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const repoOn = (branch) => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5830-base-")));
    git("init", "-q", "-b", branch); fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md"); git("commit", "-qm", "base");
  };
  const step = (extra = {}) => assertStep({ projectDir: dir, cardId: "HU-9", step: "test", ...extra });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a repo without origin whose branch is master takes master as the base", async () => {
    repoOn("master"); git("checkout", "-qb", "work");
    expect(await step()).toMatchObject({ legal: true, step: "test" });
  });
  it("counts the card's commits against master, so a committed card refuses kj test", async () => {
    repoOn("master");
    git("checkout", "-qb", "feat/HU-9"); fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER_A = 1;\n");
    git("add", "a.js"); git("commit", "-qm", "feat: a");
    const gate = await step();
    expect(gate.legal).toBe(false);
    expect(gate.state).toBe("committed");
  });
  it("takes the --base it is given", async () => {
    repoOn("trunk"); git("checkout", "-qb", "work");
    expect(await step({ base: "trunk" })).toMatchObject({ legal: true });
  });
  describe("refuses naming", () => {
    it.each([
      ["the base and how to give it when no base can be resolved", "trunk", {}, /HU-9: cannot tell whether test is legal, base branch main not found/],
      ["a base_branch main somebody set that is not here, it never counts from master", "master", { config: { base_branch: "main", [BASE_EXPLICIT]: true } }, /HU-9: cannot tell whether test is legal, base branch main not found/],
      ["a --base that does not exist", "master", { base: "MARKER_NO_SUCH_BRANCH" }, /base branch MARKER_NO_SUCH_BRANCH not found/],
    ])("%s", async (_what, branch, extra, reason) => {
      repoOn(branch); git("checkout", "-qb", "work");
      const gate = await step(extra);
      expect(gate.legal).toBe(false);
      expect(gate.reason).toMatch(reason);
      expect(gate.reason).toContain("--base <branch>");
    });
    it("a lane base main that is not here, it never counts from master", async () => {
      repoOn("master");
      const lane = path.join(dir, "lane");
      git("worktree", "add", "-q", "-b", "feat/HU-9", lane);
      fs.writeFileSync(path.join(git("-C", lane, "rev-parse", "--path-format=absolute", "--git-dir").trim(), LANE_BASE_FILE), "main\n");
      const gate = await step({ projectDir: lane });
      expect([gate.legal, gate.reason]).toEqual([false, expect.stringMatching(/base branch main not found/)]);
    });
  });
  it("reads the PR first: merged refuses over a verified contract; an unread PR warns in red_checked, refuses when committed", async () => {
    repoOn("main"); git("checkout", "-qb", "work"); git("remote", "add", "origin", "https://example.invalid/r.git");
    fs.mkdirSync(path.join(dir, ".karajan/harness/test-contract"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan/harness/test-contract/HU-9.json"), '{"files":[],"red":"verified"}');
    const code = (pr, warning = null) => step({ step: "code", readPr: async () => ({ pr, warning }) });
    expect(await code({ state: "merged", number: 1 })).toMatchObject({ legal: false, state: "merged", reason: expect.stringContaining("the card is merged") });
    expect(await step({ step: "test", readPr: async () => ({ pr: { state: "merged", number: 1 }, warning: null }) })).toMatchObject({ legal: false, state: "merged", reason: expect.stringMatching(/new branch.*(?:base|main)/i) });
    expect(await code({ state: "merged", number: 1 })).toMatchObject({ legal: false, state: "merged", reason: expect.stringMatching(/new branch.*(?:base|main)/i) });
    expect(await code(null, "MARKER_NET")).toMatchObject({ legal: true, state: "red_checked", warning: "MARKER_NET" });
    git("checkout", "-qb", "feat/HU-9"); git("commit", "--allow-empty", "-qm", "feat: a");
    expect(await code(null, "MARKER_NET")).toMatchObject({ legal: false, state: "committed", reason: expect.stringContaining("MARKER_NET") });
  });
});
