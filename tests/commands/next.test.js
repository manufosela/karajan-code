// HU-5829: kj next end to end on a real git tree: it reads the card, the PR and the handoffs, prints the one next
// command (or why there is none) in text and JSON, and writes nothing.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { nextCommand } from "../../src/commands/next.js";
import { addHandoff } from "../../src/harden/handoff.js";

describe("kj next on a committed card", () => {
  let dir;
  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const ghFails = (stderr) => async () => {
    throw Object.assign(new Error("Command failed: gh pr view --json state,number"), { stderr });
  };
  const NO_PR = ghFails('no pull requests found for branch "feat/x"\n');
  const RULES = "kj rules approve";
  const PR_NEXT = "next: gh pr create --fill\nthen: kj review --publish-pr <n>";
  const snapshot = () => [git("status", "--porcelain", "--ignored"),
    fs.readdirSync(dir, { recursive: true }).filter((p) => !p.startsWith(".git")).sort()];
  const kjNext = async (runGh, json = false) => {
    const out = [];
    await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-7", base: "trunk", json }, log: (line) => out.push(line), runGh });
    return out.join("\n");
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-next-e2e-")));
    git("init", "-q", "-b", "trunk");
    fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/x");
    fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER_A = 1;\n");
    git("add", "a.js");
    git("commit", "-qm", "feat: a");
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a PR lookup that fails proposes no gh pr create and names the error, in the text and in the JSON", async () => {
    const failing = ghFails("HTTP 401: Bad credentials\n");
    const warning = "could not read the PR state (HTTP 401: Bad credentials)";
    const text = await kjNext(failing);
    expect(text).not.toContain("gh pr create");
    expect(text).toContain("next: unknown, it depends on the PR, whose state could not be read");
    expect(text).toContain(`warning: ${warning}`);
    expect(JSON.parse(await kjNext(failing, true))).toMatchObject({ state: "committed", next: null, command: null, warning });
  });

  it("no PR for the branch proposes the pr step, with no warning", async () => {
    expect(await kjNext(NO_PR)).toBe(`HU-7: committed\n${PR_NEXT}`);
    expect(JSON.parse(await kjNext(NO_PR, true))).toMatchObject({ next: "pr", command: "gh pr create --fill", warning: null });
  });

  it("a handoff that does not block this worktree is listed apart and leaves the command", async () => {
    const { id } = addHandoff({ projectDir: dir, command: RULES, why: "approve the rules" });
    expect(await kjNext(NO_PR)).toBe(`HU-7: committed\n${PR_NEXT}\npending for you: ${RULES}`);
    expect(JSON.parse(await kjNext(NO_PR, true)).pendingHandoffs).toEqual([{ id, command: RULES }]);
  });

  it("reads only: a blocking handoff of this worktree is the user's turn, and the tree and kj's state stay as they were", async () => {
    addHandoff({ projectDir: dir, command: RULES, why: "approve the rules", blocking: true });
    const before = snapshot();
    expect(await kjNext(ghFails("HTTP 401\n"))).toContain(`next: yours, not the agent's (handoff ${RULES}): approve the rules`);
    expect(snapshot()).toEqual(before);
  });
});
