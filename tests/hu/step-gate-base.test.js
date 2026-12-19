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
    git("init", "-q", "-b", branch);
    fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
  };
  const step = (extra = {}) => assertStep({ projectDir: dir, cardId: "HU-9", step: "test", ...extra });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a repo without origin whose branch is master takes master as the base", async () => {
    repoOn("master");
    expect(await step()).toMatchObject({ legal: true, step: "test" });
  });

  it("counts the card's commits against master, so a committed card refuses kj test", async () => {
    repoOn("master");
    git("checkout", "-qb", "feat/HU-9");
    fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER_A = 1;\n");
    git("add", "a.js");
    git("commit", "-qm", "feat: a");
    const gate = await step();
    expect(gate.legal).toBe(false);
    expect(gate.state).toBe("committed");
  });

  it("takes the --base it is given", async () => {
    repoOn("trunk");
    expect(await step({ base: "trunk" })).toMatchObject({ legal: true });
  });

  it("refuses naming the base and how to give it when no base can be resolved", async () => {
    repoOn("trunk");
    const gate = await step();
    expect(gate.legal).toBe(false);
    expect(gate.reason).toMatch(/HU-9: cannot tell whether test is legal, base branch main not found/);
    expect(gate.reason).toContain("--base <branch>");
  });

  it("refuses naming a base_branch main somebody set that is not here, it never counts from master", async () => {
    repoOn("master");
    const gate = await step({ config: { base_branch: "main", [BASE_EXPLICIT]: true } });
    expect(gate.legal).toBe(false);
    expect(gate.reason).toMatch(/HU-9: cannot tell whether test is legal, base branch main not found/);
  });

  it("refuses naming a lane base main that is not here, it never counts from master", async () => {
    repoOn("master");
    const lane = path.join(dir, "lane");
    git("worktree", "add", "-q", "-b", "feat/HU-9", lane);
    fs.writeFileSync(path.join(git("-C", lane, "rev-parse", "--path-format=absolute", "--git-dir").trim(), LANE_BASE_FILE), "main\n");
    const gate = await step({ projectDir: lane });
    expect([gate.legal, gate.reason]).toEqual([false, expect.stringMatching(/base branch main not found/)]);
  });

  it("refuses naming a --base that does not exist", async () => {
    repoOn("master");
    const gate = await step({ base: "MARKER_NO_SUCH_BRANCH" });
    expect(gate.legal).toBe(false);
    expect(gate.reason).toMatch(/base branch MARKER_NO_SUCH_BRANCH not found/);
  });
});
