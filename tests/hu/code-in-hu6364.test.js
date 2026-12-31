import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { codeIn } from "../../src/hu/card-cycle-steps.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let repo;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const put = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-code-in-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put("src/tracked.js", "export const value = 0;\n");
  git("add", "src/tracked.js");
  git("commit", "-qm", "chore: seed");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

it("codeIn identifies unstaged implementation without treating tests or unstaged notes as code", () => {
  put("src/tracked.js", "export const value = 1;\n");
  git("add", "src/tracked.js");
  put("src/tracked.js", "export const value = 2;\n");
  put("src/outside.js", "export const outside = 1;\n");
  put("tests/outside.test.js", "// MARKER_TEST\n");
  put("notes.md", "MARKER_NOTE\n");
  const result = codeIn(repo, "HU-6364");
  expect(result.code.toSorted()).toEqual(["src/outside.js", "src/tracked.js"]);
  expect(result.unstaged.toSorted()).toEqual(["src/outside.js", "src/tracked.js"]);
});
