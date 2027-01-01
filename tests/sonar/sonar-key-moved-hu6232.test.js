import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";

const scanner = vi.hoisted(() => ({ calls: [], fail: false, omit: false }));
vi.mock("../../src/utils/process.js", async (original) => {
  const real = await original();
  return { ...real, runCommand: async (cmd, args, options) => {
    if (cmd === "git") return real.runCommand(cmd, args, options);
    if (cmd === "docker" && args[0] === "run") {
      scanner.calls.push(options.env.SONAR_SCANNER_OPTS);
      if (scanner.fail) { scanner.fail = false; return { exitCode: 1, stdout: "", stderr: "scan failed" }; }
      const files = scanner.omit ? ["src/a.js"] : ["src/a.js", "extra/b.js"];
      scanner.omit = false;
      return { exitCode: 0, stdout: files.map((f) => `'${f}' indexed with language 'js'`).join("\n") + "\napi/ce/task?id=DONE", stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: "unavailable" };
  } };
});
vi.mock("../../src/sonar/ready.js", () => ({ ensureSonarReady: async ({ host }) => ({ ok: true, host }) }));
vi.mock("../../src/sonar/own-container.js", () => ({ kjContainerUrl: async () => null }));
vi.mock("../../src/sonar/api.js", async (original) => ({
  ...(await original()), waitForAnalysis: async () => ({ ok: true, status: "SUCCESS" }),
  getOpenIssues: async () => ({ total: 0, issues: [] })
}));

import { runSonarPregate } from "../../src/review/sonar-pregate.js";

let root, cwd;
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe", env: isolatedGitEnv() }).trim();
const repo = (name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "extra"));
  fs.writeFileSync(path.join(dir, "src/a.js"), "export const a = 1;\n");
  fs.writeFileSync(path.join(dir, "extra/b.js"), "export const b = 1;\n");
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "tester");
  git(dir, "config", "user.email", "tester@example.com");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "initial");
  return dir;
};
const remote = (dir, url = "git@github.com:Acme/Repo.git") => git(dir, "remote", "add", "origin", url);
const config = (named) => ({ sonarqube: { host: "http://localhost:9000", token: randomUUID(), scanner: { sources: "src" }, ...(named ? { project_key: named } : {}) } });
const review = async (dir, { named, files = ["src/a.js"] } = {}) => {
  cwd.mockReturnValue(dir);
  const lines = [];
  const logger = { warn: (...args) => lines.push(args.join(" ")), info: (...args) => lines.push(args.join(" ")) };
  const result = await runSonarPregate({ config: config(named), stagedFiles: files, projectDir: dir, logger });
  return { result, lines };
};
const notices = (lines, oldKey, newKey) => lines.filter((line) => line.includes(oldKey) && line.includes(newKey));
const scanKeys = () => scanner.calls.map((call) => /-Dsonar\.projectKey=([^\s]+)/.exec(call)?.[1]);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6232-"));
  vi.stubEnv("KARAJAN_HOME", path.join(root, "home"));
  vi.stubEnv("KJ_SONAR_PROJECT_KEY", "");
  vi.stubEnv("KJ_SONAR_TOKEN", "");
  vi.stubEnv("SONAR_TOKEN", "");
  for (const [name, value] of Object.entries(isolatedGitEnv())) if (name.startsWith("GIT_CONFIG_")) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", async () => ({ status: 200, text: async () => JSON.stringify({ valid: true }) }));
  vi.spyOn(os, "arch").mockReturnValue("x64");
  vi.spyOn(os, "platform").mockReturnValue("linux");
  cwd = vi.spyOn(process, "cwd");
  scanner.calls = [];
  scanner.fail = false;
  scanner.omit = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  removeFolder(root);
});

describe("HU-6232 remote key change notice", () => {
  it.each(["git@github.com:Acme/Repo.git", "https://github.com/acme/repo.git"])("announces the transition once for %s", async (url) => {
    const dir = repo("clone");
    const first = await review(dir);
    remote(dir, url);
    const second = await review(dir);
    const third = await review(dir);
    const before = first.result.projectKey;
    const after = "kj-repo-6cc5ac83fc5f";
    expect(first.result.available).toBe(true);
    expect(before).toMatch(/^kj-local-[0-9a-f]{12}$/);
    expect(scanKeys()).toEqual([before, after, after]);
    expect(notices(first.lines, before, after)).toHaveLength(0);
    expect(notices(second.lines, before, after)).toHaveLength(1);
    expect(notices(third.lines, before, after)).toHaveLength(0);
  });

  it.each(["remote", "configured", "declared"])("does not announce a project with %s from its first review", async (kind) => {
    const dir = repo("clone");
    if (kind === "remote") remote(dir);
    if (kind === "declared") fs.writeFileSync(path.join(dir, "sonar-project.properties"), "sonar.projectKey=MARKER_DECLARED\nsonar.sources=src\n");
    const opts = kind === "configured" ? { named: "configured-by-hand" } : {};
    const first = await review(dir, opts);
    const second = await review(dir, opts);
    expect(first.result.available).toBe(true);
    expect(second.result.available).toBe(true);
    expect([...first.lines, ...second.lines].filter((line) => line.includes("kj-local-"))).toHaveLength(0);
  });

  it("uses a new local key after moving a remoteless project without announcing a remote switch", async () => {
    const dir = repo("before");
    const first = await review(dir);
    const moved = path.join(root, "after");
    fs.renameSync(dir, moved);
    const second = await review(moved);
    expect(first.result.projectKey).toMatch(/^kj-local-[0-9a-f]{12}$/);
    expect(second.result.projectKey).toMatch(/^kj-local-[0-9a-f]{12}$/);
    expect(second.result.projectKey).not.toBe(first.result.projectKey);
    expect(scanKeys()).toEqual([first.result.projectKey, second.result.projectKey]);
    expect(notices(second.lines, first.result.projectKey, second.result.projectKey)).toHaveLength(0);
  });

  it("announces in a linked worktree only once across the clone", async () => {
    const main = repo("main");
    const lane = path.join(root, "lane");
    git(main, "worktree", "add", "-qb", "lane", lane);
    const first = await review(main);
    remote(main);
    const second = await review(lane);
    const third = await review(main);
    expect(second.result.available).toBe(true);
    expect(second.result.projectKey).toBe("kj-repo-6cc5ac83fc5f");
    expect(notices(second.lines, first.result.projectKey, second.result.projectKey)).toHaveLength(1);
    expect(notices(third.lines, first.result.projectKey, second.result.projectKey)).toHaveLength(0);
  });

  it("announces once when the staged sources require a second scan", async () => {
    const dir = repo("clone");
    const first = await review(dir);
    remote(dir);
    scanner.omit = true;
    const before = scanner.calls.length;
    const second = await review(dir, { files: ["src/a.js", "extra/b.js"] });
    expect(second.result.available).toBe(true);
    expect(scanner.calls.length - before).toBe(2);
    expect(second.result.covered).toContain("extra/b.js");
    expect(notices(second.lines, first.result.projectKey, second.result.projectKey)).toHaveLength(1);
  });

  it("retains the notice until a scan after the remote change succeeds", async () => {
    const dir = repo("clone");
    const first = await review(dir);
    remote(dir);
    scanner.fail = true;
    const failed = await review(dir);
    const success = await review(dir);
    const later = await review(dir);
    expect(failed.result.available).toBe(false);
    expect(success.result.available).toBe(true);
    expect(notices(success.lines, first.result.projectKey, success.result.projectKey)).toHaveLength(1);
    expect(notices(later.lines, first.result.projectKey, success.result.projectKey)).toHaveLength(0);
  });

  it("does not announce another clone's remote in an unrelated clone", async () => {
    const one = repo("one");
    const two = repo("two");
    const first = await review(one);
    const other = await review(two);
    remote(one);
    const changed = await review(one);
    const unchanged = await review(two);
    expect(first.result.projectKey).not.toBe(other.result.projectKey);
    expect(unchanged.result.projectKey).toBe(other.result.projectKey);
    expect(notices(unchanged.lines, first.result.projectKey, changed.result.projectKey)).toHaveLength(0);
    expect(unchanged.lines.filter((line) => line.includes("kj-local-") && line.includes("kj-repo-"))).toHaveLength(0);
  });
});
