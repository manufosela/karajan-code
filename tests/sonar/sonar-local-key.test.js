import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { canResolveSonarqubeProjectKey, resolveSonarqubeProjectKey } from "../../src/sonar/project-key.js";

const config = { sonarqube: {} };
let root;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {
  encoding: "utf8", stdio: "pipe", env: isolatedGitEnv()
}).trim();
const repo = (dir, commit = true) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "tester");
  git(dir, "config", "user.email", "tester@example.com");
  if (commit) git(dir, "commit", "--allow-empty", "-qm", "initial");
  return dir;
};
const expected = (dir) => `kj-local-${createHash("sha256").update(fs.realpathSync(path.resolve(dir, git(dir, "rev-parse", "--git-common-dir")))).digest("hex").slice(0, 12)}`;
const inDir = (dir) => vi.spyOn(process, "cwd").mockReturnValue(dir);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sonar-local-"));
  vi.stubEnv("KJ_SONAR_PROJECT_KEY", "");
  for (const [name, value] of Object.entries(isolatedGitEnv())) {
    if (name.startsWith("GIT_CONFIG_")) vi.stubEnv(name, value);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("HU-6231 local SonarQube keys", () => {
  it.each(["none", "path", "file URL"])("derives the local key for %s origin", async (kind) => {
    const dir = repo(path.join(root, "clone"));
    if (kind !== "none") git(dir, "remote", "add", "origin", kind === "path" ? path.join(root, "origin.git") : `file://${root}/origin.git`);
    inDir(dir);
    await expect(resolveSonarqubeProjectKey(config, { cwd: dir })).resolves.toBe(expected(dir));
    await expect(resolveSonarqubeProjectKey(config)).resolves.toBe(expected(dir));
  });

  it("keeps one stable key across checkout, worktree and their subfolders", async () => {
    const main = repo(path.join(root, "main"));
    const lane = path.join(root, "lane");
    git(main, "worktree", "add", "-qb", "lane", lane);
    const dirs = [main, lane, path.join(main, "nested"), path.join(lane, "nested")];
    fs.mkdirSync(dirs[2]);
    fs.mkdirSync(dirs[3]);
    const cwd = inDir(main);
    for (const dir of dirs) {
      cwd.mockReturnValue(dir);
      await expect(resolveSonarqubeProjectKey(config, { cwd: dir })).resolves.toBe(expected(main));
      await expect(resolveSonarqubeProjectKey(config)).resolves.toBe(expected(main));
      await expect(resolveSonarqubeProjectKey(config)).resolves.toBe(expected(main));
    }
  });

  it("distinguishes same-named clones without exposing path components", async () => {
    const first = repo(path.join(root, "personname", "samefolder"));
    const second = repo(path.join(root, "elsewhere", "samefolder"));
    const cwd = inDir(first);
    const one = await resolveSonarqubeProjectKey(config).catch(() => null);
    cwd.mockReturnValue(second);
    const two = await resolveSonarqubeProjectKey(config).catch(() => null);
    expect(one).toBe(expected(first));
    expect(two).toBe(expected(second));
    expect(one).toMatch(/^kj-local-[0-9a-f]{12}$/);
    expect(one).not.toContain("personname");
    expect(one).not.toContain("samefolder");
    expect(one).not.toBe(two);
  });

  it("derives a key in an unborn repository without writing to .git", async () => {
    const dir = repo(path.join(root, "unborn"), false);
    inDir(dir);
    const before = fs.readdirSync(path.join(dir, ".git"), { recursive: true }).sort();
    await expect(resolveSonarqubeProjectKey(config)).resolves.toBe(expected(dir));
    expect(fs.readdirSync(path.join(dir, ".git"), { recursive: true }).sort()).toEqual(before);
  });

  it.each(["option", "environment", "configuration", "properties"])("honors the %s key", async (source) => {
    const dir = repo(path.join(root, "clone"));
    inDir(dir);
    const options = { cwd: dir };
    const settings = { sonarqube: {} };
    if (source === "option") options.projectKey = "MARKER_OPTION";
    if (source === "environment") vi.stubEnv("KJ_SONAR_PROJECT_KEY", "MARKER_ENVIRONMENT");
    if (source === "configuration") settings.sonarqube.project_key = "MARKER_CONFIGURATION";
    if (source === "properties") fs.writeFileSync(path.join(dir, "sonar-project.properties"), "sonar.projectKey=MARKER_PROPERTIES\n");
    await expect(resolveSonarqubeProjectKey(settings, options)).resolves.toBe(`marker_${source}`);
  });

  it.each(["git@github.com:Acme/Repo.git", "https://github.com/acme/repo.git"])("preserves the existing remote key for %s", async (remote) => {
    const dir = repo(path.join(root, "clone"));
    git(dir, "remote", "add", "origin", remote);
    inDir(dir);
    await expect(resolveSonarqubeProjectKey(config)).resolves.toBe("kj-repo-6cc5ac83fc5f");
  });

  it("allows resolution inside a remoteless git work tree", async () => {
    const dir = repo(path.join(root, "clone"));
    inDir(dir);
    await expect(canResolveSonarqubeProjectKey(config)).resolves.toBe(true);
  });

  it("still rejects resolution outside git with an actionable error", async () => {
    inDir(root);
    await expect(canResolveSonarqubeProjectKey(config)).resolves.toBe(false);
    await expect(resolveSonarqubeProjectKey(config)).rejects.toThrow("sonarqube.project_key");
  });
});
