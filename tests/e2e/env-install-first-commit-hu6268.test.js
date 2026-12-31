import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

let p;
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const git = (...args) => run("git", args);
const identity = () => kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
const install = () => kj("env", "install", "--no-rag");
const files = () => git("show", "--format=", "--name-only", "HEAD").output.split("\n").filter(Boolean);
const setup = (fresh = true, prerequisites = true) => {
  p = makeScenarioProject({ prefix: "kj-hu6268-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'codex 1.0'; exit 0; fi\necho called >> "$HOME/reviewer-calls"\necho '{"approved":true,"blocking_issues":[],"non_blocking_suggestions":[],"summary":"MARKER_APPROVED_HU6268"}'\n`, { mode: 0o755 });
  for (const name of ["qmd", "claude"]) {
    fs.writeFileSync(path.join(p.root, "bin", name), `#!/bin/sh\nexit ${prerequisites ? 0 : 1}\n`, { mode: 0o755 });
  }
  if (fresh) {
    p.git("update-ref", "-d", "HEAD");
    p.git("read-tree", "--empty");
  } else p.git("checkout", "-qb", "chore/setup");
  fs.mkdirSync(path.join(p.dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(p.dir, "src/person.js"), "export const MARKER_PERSON_HU6268 = 1;\n");
};
afterEach(() => { p?.cleanup(); p = null; });

describe("HU-6268 env install without prior init", () => {
  it("commits the whole contract alone without review when identity is declared", () => {
    setup();
    expect(identity().status).toBe(0);
    const result = install();
    expect(result.status, result.output).toBe(0);
    expect(git("rev-list", "--count", "HEAD").output.trim()).toBe("1");
    expect(files()).toEqual(expect.arrayContaining([".karajan/review-gate", "AGENTS.md", ".mcp.json", ".karajan/hooks/pre-commit"]));
    expect(files().some((f) => /^\.github\/workflows\/kj-.*\.yml$/.test(f))).toBe(true);
    expect(files()).not.toContain("src/person.js");
    expect(files()).not.toContain("package.json");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("src/person.js");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("package.json");
    expect(fs.existsSync(path.join(p.root, "reviewer-calls"))).toBe(false);
  }, 300000);

  it("makes no commit without identity and commits the whole contract after identity is set", () => {
    setup();
    const first = install();
    expect(first.status, first.output).toBe(3);
    expect(git("rev-parse", "--verify", "HEAD").status).not.toBe(0);
    expect(identity().status).toBe(0);
    const retry = install();
    expect(retry.status, retry.output).toBe(0);
    expect(git("rev-list", "--count", "HEAD").output.trim()).toBe("1");
    expect(files()).toEqual(expect.arrayContaining([".karajan/review-gate", "AGENTS.md", ".mcp.json", ".karajan/hooks/pre-commit"]));
    expect(files().some((f) => /^\.github\/workflows\/kj-.*\.yml$/.test(f))).toBe(true);
    expect(files()).not.toContain("src/person.js");
    expect(files()).not.toContain("package.json");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("src/person.js");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("package.json");
    expect(fs.existsSync(path.join(p.root, "reviewer-calls"))).toBe(false);
  }, 300000);

  it("commits the available contract when qmd and Claude are unavailable", () => {
    setup(true, false);
    expect(identity().status).toBe(0);
    const result = install();
    expect(result.status, result.output).toBe(0);
    expect(git("rev-list", "--count", "HEAD").output.trim()).toBe("1");
    expect(files()).toEqual(expect.arrayContaining([".karajan/review-gate", "AGENTS.md", ".karajan/hooks/pre-commit"]));
    expect(files().some((f) => /^\.github\/workflows\/kj-.*\.yml$/.test(f))).toBe(true);
    expect(files()).not.toContain(".mcp.json");
    expect(files()).not.toContain("package.json");
    expect(files()).not.toContain("src/person.js");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("src/person.js");
    expect(fs.existsSync(path.join(p.root, "reviewer-calls"))).toBe(false);
  }, 300000);

  it("refuses a later code commit without a verdict", () => {
    setup();
    expect(identity().status).toBe(0);
    const result = install();
    expect(result.status, result.output).toBe(0);
    expect(git("add", "src/person.js").status).toBe(0);
    const commit = git("commit", "-m", "feat: add person code");
    expect(commit.status, commit.output).not.toBe(0);
  }, 300000);

  it("reviews setup on a work branch and leaves hooks and workflows for the seal", () => {
    setup(false);
    expect(identity().status).toBe(0);
    const result = install();
    expect(result.status, result.output).toBe(0);
    expect(fs.existsSync(path.join(p.root, "reviewer-calls"))).toBe(true);
    expect(git("log", "--format=", "--name-only", "main..HEAD").output).not.toContain(".karajan/hooks/");
    expect(git("log", "--format=", "--name-only", "main..HEAD").output).not.toContain(".github/workflows/kj-");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain(".karajan/hooks/pre-commit");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain(".github/workflows/kj-");
  }, 300000);

  it("harden alone makes the first commit without the person's files", () => {
    setup();
    expect(identity().status).toBe(0);
    const result = kj("harden");
    expect(result.status, result.output).toBe(0);
    expect(git("rev-list", "--count", "HEAD").output.trim()).toBe("1");
    expect(files()).toContain(".karajan/hooks/pre-commit");
    expect(files().some((f) => /^\.github\/workflows\/kj-.*\.yml$/.test(f))).toBe(true);
    expect(files()).not.toContain("src/person.js");
    expect(files()).not.toContain("package.json");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("src/person.js");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("package.json");
  }, 300000);
});
