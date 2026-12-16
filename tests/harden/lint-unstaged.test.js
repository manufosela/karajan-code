// HU-5301 (ADR 0085): lint and format read the working tree, so they block only when it holds what is staged.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookBody } from "../../src/harden/hook-templates.js";
import { bareToolsPath } from "./_fake-kj.js";

const clean = (file) => `! grep -q BAD ${file}`;
let repo;
let BARE_PATH;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const stage = (rel, text) => {
  write(rel, text);
  git("add", rel);
};
const preCommit = (cmds) => spawnSync("sh", ["-c", `set -e\n${hookBody("pre-commit", cmds)}`], {
  cwd: repo, encoding: "utf8", env: { PATH: BARE_PATH, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null" },
});

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-unstaged-"));
  git("init", "-q", "-b", "main", "--template=");
  BARE_PATH = bareToolsPath(repo);
  stage("a.txt", "ok\n");
  stage("app/b.txt", "ok\n");
  git("commit", "-qm", "base");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe.each([["lint", "lint failed"], ["format", "format check failed"]])("pre-commit %s and unstaged changes", (step, failure) => {
  const cmds = { [step]: clean("a.txt") };

  it("passes on a clean tree", () => {
    stage("a.txt", "fine\n");
    expect(preCommit(cmds).status).toBe(0);
  });

  it("blocks when what failed is what is staged", () => {
    stage("a.txt", "BAD\n");
    const res = preCommit(cmds);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain(`kj harden: ${failure}`);
  });

  it("warns and names the unstaged files instead of blocking", () => {
    stage("a.txt", "fine\n");
    write("a.txt", "BAD\n");
    const res = preCommit(cmds);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(`kj harden: ${failure}, but it read unstaged changes`);
    expect(res.stdout).toContain("CI lint");
    expect(res.stdout).toContain("\n  a.txt\n");
  });
});

describe("pre-commit per stack root and unstaged changes", () => {
  const cmds = { roots: [{ dir: "app", language: "python", lint: clean("b.txt") }] };

  it("warns instead of blocking when the root's failure read unstaged changes", () => {
    stage("app/b.txt", "fine\n");
    write("app/b.txt", "BAD\n");
    const res = preCommit(cmds);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("kj harden: lint failed in app, but it read unstaged changes");
  });

  it("blocks when the root's failure is staged", () => {
    stage("app/b.txt", "BAD\n");
    const res = preCommit(cmds);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("kj harden: lint failed in app");
  });
});
