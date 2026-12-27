// HU-5339: the tester's recorded tests are read back and checked against their recorded hashes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bytesAt, contractDrift, contractSection, gitListedFiles, readContract, workingTreeFiles } from "../../src/test/contract.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let dir;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const writeContract = (card, body) => {
  mkdirSync(join(dir, ".karajan/harness/test-contract"), { recursive: true });
  writeFileSync(join(dir, `.karajan/harness/test-contract/${card}.json`), JSON.stringify(body));
};
const contract = () => ({ card: "HU-1", ranBy: "codex", red: "verified", files: [{ path: "tests/a.test.js", sha256: sha("a") }] });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-contract-"));
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests/a.test.js"), "a");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readContract", () => {
  it("returns the recorded contract, null without one or with a card id that cannot name a file", () => {
    expect(readContract(dir, "HU-1")).toBeNull();
    writeContract("HU-1", contract());
    expect(readContract(dir, "HU-1")).toEqual(contract());
    expect(readContract(dir, "../x")).toBeNull();
    writeContract("HU-1", { card: "HU-1" });
    expect(() => readContract(dir, "HU-1")).toThrow(/run kj test --card HU-1 again/);
  });
});

describe("contractDrift", () => {
  it("is empty while every file holds its recorded hash", () => expect(contractDrift(dir, contract())).toEqual([]));
  it.each([["changed", () => writeFileSync(join(dir, "tests/a.test.js"), "b")], ["missing", () => unlinkSync(join(dir, "tests/a.test.js"))]])("names a %s file", (_, act) => {
    act();
    expect(contractDrift(dir, contract())).toEqual(["tests/a.test.js"]);
  });
  it("names a path outside the project", () => {
    expect(contractDrift(dir, { files: [{ path: "../a.test.js", sha256: sha("a") }, { path: "/etc/hosts", sha256: "x" }] })).toEqual(["../a.test.js", "/etc/hosts"]);
  });
});

it("contractSection names the tester and every contract file", () => {
  expect(contractSection(contract())).toBe("## Tester's tests\nThe tester (codex) wrote these tests; they are the contract: make them pass; never edit, move or delete them.\nTests are the tester's: write no new test file; a behaviour they leave uncovered reaches the tester with kj test --card HU-1 --retry.\n- tests/a.test.js");
});

describe("gitListedFiles", () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const initRepo = () => {
    git("init", "-q");
    writeFileSync(join(dir, ".gitignore"), "ignored/\n*.tmp\n");
    writeFileSync(join(dir, "tracked.txt"), "MARKER_TRACKED\n");
    git("add", ".gitignore", "tracked.txt");
    git("commit", "-qm", "base");
  };

  it("lists tracked, staged, and untracked non-ignored files including names with spaces", () => {
    initRepo();
    writeFileSync(join(dir, "staged.txt"), "MARKER_STAGED\n");
    git("add", "staged.txt");
    writeFileSync(join(dir, "untracked file.txt"), "MARKER_UNTRACKED\n");
    mkdirSync(join(dir, "ignored"));
    writeFileSync(join(dir, "ignored/excluded.txt"), "MARKER_IGNORED\n");
    writeFileSync(join(dir, "scratch.tmp"), "MARKER_TMP\n");

    const listed = gitListedFiles(dir);
    expect(listed).toEqual(expect.arrayContaining([".gitignore", "tracked.txt", "staged.txt", "untracked file.txt"]));
    expect(listed).not.toContain("ignored/excluded.txt");
    expect(listed).not.toContain("scratch.tmp");
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("keeps deleted tracked files and dangling symlinks that workingTreeFiles filters out", () => {
    initRepo();
    unlinkSync(join(dir, "tracked.txt"));
    symlinkSync("MARKER_MISSING_TARGET", join(dir, "dangling.link"));

    const listed = gitListedFiles(dir);
    const onDisk = workingTreeFiles(dir);
    expect(listed).toContain("tracked.txt");
    expect(listed).toContain("dangling.link");
    expect(onDisk).not.toContain("tracked.txt");
    expect(onDisk).not.toContain("dangling.link");
  });

  it("deduplicates paths that appear in multiple index stages and throws outside a git repo", () => {
    initRepo();
    writeFileSync(join(dir, "tracked.txt"), "MARKER_MODIFIED\n");
    git("add", "tracked.txt");
    expect(gitListedFiles(dir).filter((file) => file === "tracked.txt")).toHaveLength(1);

    const nonRepo = mkdtempSync(join(tmpdir(), "kj-nogit-"));
    try {
      expect(() => gitListedFiles(nonRepo)).toThrow();
    } finally {
      rmSync(nonRepo, { recursive: true, force: true });
    }
  });
});

describe("bytesAt", () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });

  it("reads a subfolder's file as a checkout writes it and returns null for one the revision lacks", () => {
    const subLf = "it('MARKER_SUB_CRLF', () => {});\n";
    const subCrlf = "it('MARKER_SUB_CRLF', () => {});\r\n";
    mkdirSync(join(dir, "app/tests"), { recursive: true });
    writeFileSync(join(dir, ".gitattributes"), "*.test.js text eol=crlf\n");
    writeFileSync(join(dir, "tests/a.test.js"), "it('MARKER_ROOT', () => {});\n");
    writeFileSync(join(dir, "tests/only-root.test.js"), "it('MARKER_ONLY_ROOT', () => {});\n");
    writeFileSync(join(dir, "app/tests/a.test.js"), subLf);
    git("init", "-q");
    git("add", ".gitattributes", "tests/a.test.js", "tests/only-root.test.js", "app/tests/a.test.js");
    git("commit", "-qm", "sub and root");

    const appDir = join(dir, "app");
    expect(bytesAt(appDir, "HEAD", "tests/a.test.js")).toEqual(Buffer.from(subCrlf));
    expect(bytesAt(appDir, "HEAD", "tests/only-root.test.js")).toBeNull();
    expect(bytesAt(appDir, "HEAD", "tests/missing.test.js")).toBeNull();
  });
});
