// HU-5895: the card's commits count from origin/<base> when it exists, not from a local base branch that fell behind.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { cardState, countingRef } from "../../src/hu/card-flow.js";
import { assertStep } from "../../src/hu/step-gate.js";

describe("the card counts against origin/<base>", () => {
  let root;
  let clone;
  const gitIn = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const git = (...args) => gitIn(clone, ...args);
  const commit = (cwd, file) => { fs.writeFileSync(path.join(cwd, file), `MARKER_${file}\n`); gitIn(cwd, "add", file); gitIn(cwd, "commit", "-qm", `feat: ${file}`); };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5895-")));
    const origin = path.join(root, "origin.git");
    const other = path.join(root, "other");
    clone = path.join(root, "clone");
    gitIn(root, "init", "-q", "--bare", "-b", "main", origin);
    gitIn(root, "clone", "-q", origin, other); gitIn(other, "checkout", "-qb", "main"); commit(other, "a.txt"); gitIn(other, "push", "-q", "origin", "main");
    gitIn(root, "clone", "-q", origin, clone);
    commit(other, "b.txt"); gitIn(other, "push", "-q", "origin", "main");
    git("fetch", "-q"); git("checkout", "-qb", "feat/HU-9", "origin/main");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const state = (base = "main") => cardState({ projectDir: clone, cardId: "HU-9", base });

  it("a fresh card cut from origin/main is new and kj test is legal, though local main is behind", async () => {
    expect(await state()).toBe("new");
    expect(await assertStep({ projectDir: clone, cardId: "HU-9", step: "test", base: "main" })).toMatchObject({ legal: true });
  });
  it("one commit of its own makes it committed, counted against origin/main", async () => {
    commit(clone, "c.txt");
    expect(await state()).toBe("committed");
    expect(git("rev-list", "--count", "main..HEAD").trim()).toBe("2");
  });
  it("a base passed as origin/main is used as is", () => {
    expect(countingRef(clone, "origin/main")).toBe("origin/main");
  });
  it("a clone with no local main but with origin/main is not refused for a missing base", async () => {
    git("branch", "-D", "main");
    const gate = await assertStep({ projectDir: clone, cardId: "HU-9", step: "test", base: "main" });
    expect(gate.reason ?? "").not.toMatch(/not found/);
    expect(gate.legal).toBe(true);
  });
  it("a repo without any remote counts against the local branch", async () => {
    git("remote", "remove", "origin");
    git("branch", "-f", "main", "HEAD"); commit(clone, "d.txt");
    expect(countingRef(clone, "main")).toBe("main");
    expect(await state()).toBe("committed");
  });
});
