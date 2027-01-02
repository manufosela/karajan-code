// HU-6434: shared node_modules linking helper fails loudly when vitest is missing,
// excludes the link from git, and executes this repository's real vitest through it.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "./_helpers/isolated-git.js";
import { linkRepoNodeModules } from "./_helpers/link-node-modules.js";

const NPX_BIN = process.platform === "win32" ? "npx.cmd" : "npx";
let root;

const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8" });

beforeEach(() => {
  root = mkTmp("kj-link-nm-");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("tests/_helpers/link-node-modules.js (HU-6434)", () => {
  it("fails loudly if the repository has no vitest binary installed", () => {
    const missingRepo = path.join(root, "no-vitest");
    fs.mkdirSync(path.join(missingRepo, "node_modules", ".bin"), { recursive: true });
    const targetProject = path.join(root, "target");
    fs.mkdirSync(targetProject, { recursive: true });

    expect(() => linkRepoNodeModules(targetProject, { repoRoot: missingRepo })).toThrow(/vitest/i);
    expect(fs.existsSync(path.join(targetProject, "node_modules"))).toBe(false);
  });

  it("keeps the node_modules symlink out of git status, git add -A, git ls-files, and linked worktrees", () => {
    const project = path.join(root, "git-proj");
    const worktree = path.join(root, "git-wt");
    fs.mkdirSync(project, { recursive: true });
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "MARKER_TESTER");
    git(project, "config", "user.email", "tester@example.com");
    fs.writeFileSync(path.join(project, ".gitignore"), ".karajan/\n");
    fs.writeFileSync(path.join(project, "src.js"), "export const MARKER_SRC = 1;\n");

    const { excludeFile } = linkRepoNodeModules(project);
    const excludeLines = fs.readFileSync(excludeFile, "utf8").split(/\r?\n/);
    expect(excludeLines).toContain("node_modules");
    expect(excludeLines).not.toContain("node_modules/");
    expect(git(project, "status", "--porcelain")).not.toContain("node_modules");

    git(project, "add", "-A");
    expect(git(project, "diff", "--cached", "--name-only")).not.toContain("node_modules");
    git(project, "commit", "-qm", "base");
    expect(git(project, "ls-files")).not.toContain("node_modules");

    git(project, "worktree", "add", "--detach", worktree, "HEAD");
    linkRepoNodeModules(worktree);
    git(worktree, "add", "-A");
    expect(git(worktree, "status", "--porcelain")).not.toContain("node_modules");
    expect(git(worktree, "diff", "--cached", "--name-only")).not.toContain("node_modules");
  });

  it("executes this repository's real vitest through the symlink and teardown leaves repo node_modules intact", () => {
    const project = path.join(root, "vitest-proj");
    fs.mkdirSync(project, { recursive: true });
    git(project, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
    const resolvedMarkerFile = path.join(project, "resolved-vitest.txt");
    fs.writeFileSync(
      path.join(project, "probe.test.js"),
      `import { realpathSync, writeFileSync } from "node:fs";\nimport { fileURLToPath } from "node:url";\nimport { expect, it } from "vitest";\nit("MARKER_REAL_VITEST", () => {\n  writeFileSync(${JSON.stringify(resolvedMarkerFile)}, realpathSync(fileURLToPath(import.meta.resolve("vitest/package.json"))));\n  expect(1).toBe(1);\n});\n`,
    );

    const { sourceModules, linkPath } = linkRepoNodeModules(project);
    const res = spawnSync(NPX_BIN, ["vitest", "run", "probe.test.js"], {
      cwd: project,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 30000,
    });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(fs.readFileSync(resolvedMarkerFile, "utf8")).toBe(fs.realpathSync(path.join(sourceModules, "vitest", "package.json")));

    fs.rmSync(project, { recursive: true, force: true });
    expect(fs.existsSync(linkPath)).toBe(false);
    expect(fs.existsSync(path.join(sourceModules, ".bin", process.platform === "win32" ? "vitest.cmd" : "vitest"))).toBe(true);
    expect(fs.existsSync(path.join(sourceModules, "vitest", "package.json"))).toBe(true);
  });
});
