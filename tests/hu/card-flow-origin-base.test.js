// HU-5895: the card's commits count from origin/<base> when it exists, not from a local base branch that fell behind.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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

  it("ignores a tester contract whose files and retirements origin/main already holds, and counts one with missing, changed, or still-present retired files", async () => {
    const other = path.join(root, "other");
    const testA = "it('MARKER_A', () => {});\n", shaA = createHash("sha256").update(testA).digest("hex");
    const writeContract = (files, retired = []) => {
      fs.mkdirSync(path.join(clone, ".karajan/harness/test-contract"), { recursive: true });
      fs.writeFileSync(path.join(clone, ".karajan/harness/test-contract/HU-9.json"), JSON.stringify({ card: "HU-9", files, retired, red: "verified" }));
    };
    fs.mkdirSync(path.join(other, "tests"), { recursive: true });
    fs.writeFileSync(path.join(other, "tests/a.test.js"), testA);
    gitIn(other, "add", "tests/a.test.js"); gitIn(other, "commit", "-qm", "feat: merged test a"); gitIn(other, "push", "-q", "origin", "main");
    git("fetch", "-q"); git("checkout", "-qb", "feat/HU-9-p2", "origin/main");

    writeContract([{ path: "tests/a.test.js", sha256: shaA }], ["tests/old.test.js"]);
    expect(await state()).toBe("new");
    expect(await assertStep({ projectDir: clone, cardId: "HU-9", step: "test", base: "main" })).toMatchObject({ legal: true, state: "new" });

    writeContract([{ path: "tests/a.test.js", sha256: shaA }, { path: "tests/b.test.js", sha256: shaA }]);
    fs.writeFileSync(path.join(clone, "tests/b.test.js"), testA);
    expect(await state()).toBe("red_checked");
    fs.rmSync(path.join(clone, "tests/b.test.js"));

    writeContract([{ path: "tests/a.test.js", sha256: createHash("sha256").update("it('MARKER_DIFF', () => {});\n").digest("hex") }]);
    expect(await state()).not.toBe("new");

    fs.rmSync(path.join(clone, "a.txt"));
    writeContract([{ path: "tests/a.test.js", sha256: shaA }], ["a.txt"]);
    expect(await state()).toBe("red_checked");
  });

  it("ignores a merged tester contract whose on-disk CRLF bytes differ from git's LF blob under .gitattributes eol=crlf", async () => {
    const other = path.join(root, "other");
    const testCrlf = "it('MARKER_CRLF', () => {});\r\n";
    const shaCrlf = createHash("sha256").update(testCrlf).digest("hex");
    fs.mkdirSync(path.join(other, "tests"), { recursive: true });
    fs.writeFileSync(path.join(other, ".gitattributes"), "*.test.js text eol=crlf\n");
    fs.writeFileSync(path.join(other, "tests/crlf.test.js"), testCrlf);
    gitIn(other, "add", ".gitattributes", "tests/crlf.test.js");
    gitIn(other, "commit", "-qm", "feat: merged crlf test");
    gitIn(other, "push", "-q", "origin", "main");
    git("fetch", "-q"); git("checkout", "-qb", "feat/HU-9-crlf", "origin/main");

    expect(fs.readFileSync(path.join(clone, "tests/crlf.test.js"), "utf8")).toBe(testCrlf);
    fs.mkdirSync(path.join(clone, ".karajan/harness/test-contract"), { recursive: true });
    fs.writeFileSync(path.join(clone, ".karajan/harness/test-contract/HU-9.json"), JSON.stringify({
      card: "HU-9", files: [{ path: "tests/crlf.test.js", sha256: shaCrlf }], retired: [], red: "verified",
    }));

    expect(await state()).toBe("new");
    expect(await assertStep({ projectDir: clone, cardId: "HU-9", step: "test", base: "main" })).toMatchObject({ legal: true, state: "new" });
  });

  it("ignores a merged tester contract when the project is in app/, even if the root holds the same path with other content", async () => {
    const other = path.join(root, "other");
    const appTest = "it('MARKER_APP', () => {});\n";
    const shaApp = createHash("sha256").update(appTest).digest("hex");
    fs.mkdirSync(path.join(other, "app/tests"), { recursive: true });
    fs.mkdirSync(path.join(other, "tests"), { recursive: true });
    fs.writeFileSync(path.join(other, "app/tests/a.test.js"), appTest);
    fs.writeFileSync(path.join(other, "tests/a.test.js"), "it('MARKER_ROOT', () => {});\n");
    gitIn(other, "add", "app/tests/a.test.js", "tests/a.test.js");
    gitIn(other, "commit", "-qm", "feat: app and root tests");
    gitIn(other, "push", "-q", "origin", "main");
    git("fetch", "-q");
    git("checkout", "-qb", "feat/HU-9-app", "origin/main");

    const appDir = path.join(clone, "app");
    fs.mkdirSync(path.join(appDir, ".karajan/harness/test-contract"), { recursive: true });
    fs.writeFileSync(path.join(appDir, ".karajan/harness/test-contract/HU-9.json"), JSON.stringify({
      card: "HU-9", files: [{ path: "tests/a.test.js", sha256: shaApp }], retired: [], red: "verified",
    }));

    expect(await cardState({ projectDir: appDir, cardId: "HU-9", base: "main" })).toBe("new");
    expect(await assertStep({ projectDir: appDir, cardId: "HU-9", step: "test", base: "main" })).toMatchObject({ legal: true, state: "new" });
  });
});
