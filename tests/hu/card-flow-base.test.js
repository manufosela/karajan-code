// HU-5828: cardState fails loudly without its base branch, and a staged diff's verdict never covers the work beyond it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { cardState, checkTransition, deriveCardState } from "../../src/hu/card-flow.js";

describe("cardState against the git tree", () => {
  let dir;
  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const write = (file, body) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const state = () => cardState({ projectDir: dir, cardId: "HU-5828", base: "trunk" });
  const rule = (verdict) => saveVerdict(dir, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", branch: "feat/x", issues: [], ...verdict });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5828-base-")));
    git("init", "-q", "-b", "trunk");
    fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("throws naming the missing base instead of assuming no commits", async () => {
    await expect(cardState({ projectDir: dir, cardId: "HU-5828" })).rejects.toThrow(/base branch main not found/);
  });

  it("counts commits against the base it is given", async () => {
    git("checkout", "-qb", "feat/x");
    fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER_A = 1;\n");
    git("add", "a.js");
    git("commit", "-qm", "feat: a");
    expect(await cardState({ projectDir: dir, cardId: "HU-5828", base: "trunk" })).toBe("committed");
  });

  it("a staged diff's verdict covers no edit left unstaged nor untracked file, the tester's files at their hash aside", async () => {
    const body = "// MARKER_TEST\n";
    write("a.test.js", body);
    const files = [{ path: "a.test.js", sha256: createHash("sha256").update(body).digest("hex") }];
    write(".karajan/harness/test-contract/HU-5828.json", JSON.stringify({ card: "HU-5828", files }));
    git("checkout", "-qb", "feat/x");
    write("a.js", "export const MARKER_A = 1;\n");
    git("add", "a.js");
    await rule();
    expect(await state()).toBe("approved");
    write("a.js", "export const MARKER_A = 2;\n"); // the reviewed file edited again, left unstaged
    expect(checkTransition(await state(), "commit")).toMatchObject({ state: "code_written", legal: false, next: "review" });
    write("a.js", "export const MARKER_A = 1;\n");
    write("b.js", "export const MARKER_B = 1;\n"); // an untracked file
    expect(await state()).toBe("code_written");
    fs.rmSync(path.join(dir, "b.js"));
    write("a.test.js", `${body}// MARKER_EDIT\n`); // the tester's file drifted from its recorded hash
    expect(await state()).toBe("code_written");
    git("add", "a.test.js");
    await rule({ reviewer: "solomon:agy", arbitration: { ruling: "approve" } });
    expect(await state()).toBe("settled_by_solomon");
    write("a.test.js", body); // back at its hash, but the staged diff holds another version
    expect(await state()).toBe("code_written");
  });

  it("verified red does not hold once a recorded test file is gone (clean tree) or edited (dirty tree)", async () => {
    write(".karajan/harness/test-contract/HU-5828.json", JSON.stringify({ card: "HU-5828", files: [{ path: "a.test.js", sha256: "0".repeat(64) }], red: "verified" }));
    expect(checkTransition(await state(), "code")).toMatchObject({ state: "tests_written", legal: false, next: "test" });
    write("a.test.js", "// MARKER_EDIT\n");
    expect(checkTransition(await state(), "code")).toMatchObject({ state: "tests_written", legal: false, next: "test" });
  });
});

it.each([["codex", undefined, "rejected_3"], ["solomon:agy", { ruling: "approve" }, "settled_by_solomon"]])("an open loop of three rejections and an approval by %s of the restored diff", (reviewer, arbitration, expected) => expect(deriveCardState({ changedFiles: ["a.js"], verdict: { verdict: "approved", reviewer, arbitration }, rejections: 3 })).toBe(expected));
