// HU-6107: checkedOutBranch reads the branch checked out in a directory synchronously.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkedOutBranch } from "../../src/utils/checked-out-branch.js";

let tmp;
let main;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-branch-")));
  main = path.join(tmp, "main");
  fs.mkdirSync(path.join(main, "sub"), { recursive: true });
  git(main, "init", "-q", "-b", "main");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("checkedOutBranch", () => {
  it("returns the short branch name for the main checkout, a subdirectory, and a linked worktree", () => {
    const lane = path.join(tmp, "lane");
    git(main, "worktree", "add", "-q", "-b", "feat/hu-6107", lane);

    expect(checkedOutBranch(main)).toBe("main");
    expect(checkedOutBranch(path.join(main, "sub"))).toBe("main");
    expect(checkedOutBranch(lane)).toBe("feat/hu-6107");
  });

  it("returns null on a detached HEAD", () => {
    const detachedLane = path.join(tmp, "detached");
    git(main, "worktree", "add", "-q", "--detach", detachedLane);
    git(main, "checkout", "-q", "--detach");

    expect(checkedOutBranch(detachedLane)).toBeNull();
    expect(checkedOutBranch(main)).toBeNull();
  });

  it("returns null outside a git repository or when the path does not exist", () => {
    const plain = path.join(tmp, "plain");
    fs.mkdirSync(plain);

    expect(checkedOutBranch(plain)).toBeNull();
    expect(checkedOutBranch(path.join(tmp, "missing"))).toBeNull();
  });
});
