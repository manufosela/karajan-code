// HU-6214 e2e: an unsealed kj install copies hooks into new lanes with clean git status and 0 branchSize,
// enforces commit-msg, pre-commit and pre-push in the lane, and merges cleanly once sealed on main.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";
import { hardenCommand } from "../../src/commands/harden.js";
import { huCommand } from "../../src/commands/hu.js";
import { branchSize } from "../../src/commands/pr-size.js";
import { worktreeCommand } from "../../src/commands/worktree.js";
import { pendingSeal } from "../../src/harden/pending-seal.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const FETCH_OK = async () => ({ ok: true, json: async () => ({ versions: { [PKG_VERSION]: {} } }) });
const KJ_BIN = path.resolve(import.meta.dirname, "..", "..", "bin", "kj.js");

let root, dir, home, bin, logger;
const gitEnv = () => ({ ...isolatedGitEnv(), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), KARAJAN_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, KJ_NO_UPDATE_CHECK: "1" });
const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: gitEnv(), encoding: "utf8" });
const runGit = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { env: gitEnv(), encoding: "utf8" });

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6214-e2e-")));
  dir = path.join(root, "repo"); home = path.join(root, "home"); bin = path.join(root, "bin");
  for (const d of [dir, home, bin]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nreviewer: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
  vi.stubEnv("HOME", home); vi.stubEnv("XDG_CONFIG_HOME", path.join(home, ".config")); vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("ATRIL_USER_ROOT", path.join(root, "no-atril"));
  vi.stubGlobal("fetch", vi.fn(FETCH_OK));
  logger = createNoopLoggerWithContext();
  gitIn(dir, "init", "-q", "-b", "main");
  gitIn(dir, "config", "user.name", "tester"); gitIn(dir, "config", "user.email", "tester@example.com");
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"hu6214-e2e","private":true,"scripts":{"test":"vitest run"}}\n');
  gitIn(dir, "add", "package.json"); gitIn(dir, "commit", "-qm", "chore: seed");
  gitIn(dir, "checkout", "-qb", "chore/kj-contract");
  await hardenCommand({ projectDir: dir, profile: "standard", guidelines: false, fetchFn: FETCH_OK, contractReview: async () => ({ status: "unavailable" }), logger });
  fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true }); fs.writeFileSync(path.join(dir, ".karajan/review-gate"), "# gate\n");
  gitIn(dir, "add", ".karajan/review-gate"); gitIn(dir, "commit", "--no-verify", "-qm", "chore: gate");
  gitIn(dir, "branch", "-f", "main", "HEAD"); gitIn(dir, "checkout", "-q", "main");
  await huCommand({ config: { projectDir: dir }, action: "add", args: ["MARKER_E2E"], flags: { id: "HU-1", ac: "Given MARKER_AC", tier: "trivial" } });
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); removeFolder(root); });

describe("HU-6214 e2e: unsealed lane hooks and seal merge", () => {
  it("gives the lane main's hooks with clean status and zero size, enforces gates, and merges cleanly once sealed", async () => {
    const lane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["HU-1-lane"], flags: {} })).path;
    const hooks = ["pre-commit", "prepare-commit-msg", "commit-msg", "pre-push", "post-merge"];
    for (const h of hooks) {
      const dst = path.join(lane, ".karajan/hooks", h);
      expect(fs.existsSync(dst)).toBe(true);
      expect(fs.readFileSync(dst)).toEqual(fs.readFileSync(path.join(dir, ".karajan/hooks", h)));
      expect(fs.statSync(dst).mode & 0o777).toBe(fs.statSync(path.join(dir, ".karajan/hooks", h)).mode & 0o777);
    }
    expect(gitIn(lane, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await branchSize({ projectDir: lane, base: "main" })).toMatchObject({ net: 0, codeNet: 0, testNet: 0 });

    fs.mkdirSync(path.join(lane, "src"), { recursive: true });
    fs.writeFileSync(path.join(lane, "src/feature.js"), "export const MARKER_F = 1;\n");
    gitIn(lane, "add", "src/feature.js");
    const headBefore = gitIn(lane, "rev-parse", "HEAD").trim();
    expect(runGit(lane, "commit", "-m", "feat: add feature").status).not.toBe(0);
    expect(gitIn(lane, "rev-parse", "HEAD").trim()).toBe(headBefore);

    const inventedLaneConfigValue = randomUUID();
    fs.writeFileSync(path.join(lane, ".karajan/kj.config.yml"), `claude:\n  api_key: ${inventedLaneConfigValue}\n`);
    gitIn(lane, "add", "-f", ".karajan/kj.config.yml");
    expect(runGit(lane, "commit", "-m", "chore: cfg").status).not.toBe(0);
    expect(gitIn(lane, "rev-parse", "HEAD").trim()).toBe(headBefore);
    gitIn(lane, "reset", "-q", "HEAD", "--", ".karajan/kj.config.yml");
    fs.rmSync(path.join(lane, ".karajan/kj.config.yml"));

    await saveVerdict(lane, gitIn(lane, "diff", "--cached"), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/feature.js"] }, rag: { mode: "pass", covered: ["src/feature.js"] } });
    const badHeader = runGit(lane, "commit", "-m", "bad header");
    expect(badHeader.status).not.toBe(0);
    expect(`${badHeader.stdout}${badHeader.stderr}`).toMatch(/Conventional Commits/);
    expect(gitIn(lane, "rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(runGit(lane, "commit", "-m", "feat: add feature").status).toBe(0);

    const bare = path.join(root, "remote.git");
    gitIn(root, "init", "--bare", "-q", bare);
    for (const p of [dir, lane]) fs.writeFileSync(path.join(p, ".karajan/identity.local.yml"), "git_email: other@example.com\n");
    expect(runGit(dir, "push", bare, "main").status).not.toBe(0);
    expect(runGit(lane, "push", bare, "HEAD:refs/heads/feat/HU-1-lane").status).not.toBe(0);
    for (const p of [dir, lane]) fs.rmSync(path.join(p, ".karajan/identity.local.yml"));

    gitIn(dir, "add", "-f", ...hooks.map((h) => `.karajan/hooks/${h}`));
    const sealed = gitIn(dir, "commit-tree", gitIn(dir, "write-tree").trim(), "-p", "main", "-m", "chore: seal hooks").trim();
    gitIn(dir, "update-ref", "refs/heads/main", sealed);
    expect(runGit(lane, "merge", "-q", "-m", "chore: merge sealed hooks", "main").status).toBe(0);
    expect(gitIn(lane, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(gitIn(lane, "ls-files", "--", ".karajan/hooks/pre-commit").trim()).toBe(".karajan/hooks/pre-commit");

    fs.writeFileSync(path.join(lane, "src/after.js"), "export const MARKER_AFTER = 2;\n");
    gitIn(lane, "add", "src/after.js");
    expect(runGit(lane, "commit", "-m", "feat: after seal").status).not.toBe(0);

    const committedLane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["HU-2-committed"], flags: {} })).path;
    expect(gitIn(committedLane, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(gitIn(committedLane, "ls-files", "--", ".karajan/hooks/pre-commit").trim()).toBe(".karajan/hooks/pre-commit");
  });

  it("hardenCommand in a lane holding copies drops the marked .gitignore, records every hook in pendingSeal, and keeps branchSize at 0", async () => {
    const postCommit = path.join(dir, ".karajan/hooks/post-commit");
    const helper = path.join(dir, ".karajan/hooks/helper.sh");
    const prePush = path.join(dir, ".karajan/hooks/pre-push");
    fs.writeFileSync(postCommit, "#!/bin/sh\necho MARKER_POST\n", { mode: 0o755 });
    fs.chmodSync(postCommit, 0o755);
    fs.writeFileSync(helper, "#!/bin/sh\necho MARKER_HELPER\n", { mode: 0o644 });
    fs.appendFileSync(prePush, "# MARKER_CUSTOM_PUSH\n");
    const lane = (await worktreeCommand({ config: { projectDir: dir }, action: "start", args: ["HU-3-harden"], flags: {} })).path;
    const hooks = ["pre-commit", "prepare-commit-msg", "commit-msg", "pre-push", "post-merge"].map((h) => `.karajan/hooks/${h}`);
    expect(fs.existsSync(path.join(lane, ".karajan/hooks/.gitignore"))).toBe(true);
    await hardenCommand({ projectDir: lane, profile: "standard", guidelines: false, fetchFn: FETCH_OK, contractReview: async () => ({ status: "unavailable" }), logger });
    expect(fs.existsSync(path.join(lane, ".karajan/hooks/.gitignore"))).toBe(false);
    for (const [src, name] of [[postCommit, "post-commit"], [helper, "helper.sh"], [prePush, "pre-push"]]) {
      const dst = path.join(lane, ".karajan/hooks", name);
      expect(fs.existsSync(dst)).toBe(true);
      expect(fs.readFileSync(dst)).toEqual(fs.readFileSync(src));
    }
    expect(fs.statSync(path.join(lane, ".karajan/hooks/post-commit")).mode & 0o777).toBe(fs.statSync(postCommit).mode & 0o777);
    expect(pendingSeal(lane)).toEqual(expect.arrayContaining(hooks));
    expect(await branchSize({ projectDir: lane, base: "main" })).toMatchObject({ net: 0, codeNet: 0, testNet: 0 });
  });
});
