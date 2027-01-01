import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
let p;
const run = (command, args, cwd = p.dir) => {
  const r = spawnSync(command, args, { cwd, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const git = (...args) => run("git", args);
const write = (dir, file, contents = "MARKER_CONTENT_HU6392\n") => {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
};
const setup = (fresh = false) => {
  p = makeScenarioProject({ prefix: "kj-hu6392-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  delete p.env.LINEAR_API_KEY;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "rag:\n  exclude: ['**']\nroles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'codex 1.0'; exit 0; fi\necho '{"approved":true,"blocking_issues":[],"non_blocking_suggestions":[],"summary":"MARKER_APPROVED_HU6392"}'\n`, { mode: 0o755 });
  for (const name of ["qmd", "claude"]) fs.writeFileSync(path.join(p.root, "bin", name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (fresh) { p.git("update-ref", "-d", "HEAD"); p.git("read-tree", "--empty"); }
  else p.git("checkout", "-qb", "chore/setup");
  write(p.dir, ".gitignore", "node_modules\n");
};
const excludePath = () => path.resolve(p.dir, git("rev-parse", "--git-path", "info/exclude").output.trim());
const identity = () => kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
afterEach(() => { p?.cleanup(); p = null; });

describe("HU-6392 shared lane ignores", () => {
  it("ignores local files in a lane while admitting work and contract files", () => {
    setup(true);
    p.git("read-tree", "--empty");
    fs.rmSync(path.join(p.dir, "package.json"));
    fs.rmSync(path.join(p.dir, ".gitignore"));
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(git("cat-file", "-e", "HEAD:.gitignore").status).toBe(0);
    expect(identity().status).toBe(0);
    const add = kj("hu", "add", "MARKER_LANE_HU6392", "--id", "HU-0001", "--ac", "Given MARKER_AC_HU6392", "--tier", "trivial");
    expect(add.status, add.output).toBe(0);
    const start = kj("hu", "start", "HU-0001");
    expect(start.status, start.output).toBe(0);
    const lanes = git("worktree", "list", "--porcelain").output.match(/^worktree (.+)$/gm) ?? [];
    const lane = lanes.map((line) => line.slice(9)).find((dir) => dir !== p.dir);
    expect(lane, start.output).toBeTruthy();
    for (const file of [".karajan/identity.local.yml", ".karajan/rag.db", ".karajan/rag.db-wal", ".karajan/rag.db-shm", ".karajan/traces/x.jsonl", ".karajan/harness/test-contract/HU-0001.json", "src/new.js"]) write(lane, file);
    const status = run("git", ["status", "--porcelain", "--untracked-files=all"], lane);
    expect(status.output).toContain("src/new.js");
    expect(status.output).not.toContain(".karajan/");
    write(lane, ".karajan/policy.yml");
    expect(run("git", ["status", "--porcelain", "--untracked-files=all"], lane).output).toContain(".karajan/policy.yml");
    const staged = run("git", ["add", ".karajan/policy.yml"], lane);
    expect(staged.status, staged.output).toBe(0);
    expect(run("git", ["diff", "--cached", "--name-only"], lane).output).toContain(".karajan/policy.yml");
  }, 300000);

  it("leaves a user-owned uncommitted .gitignore out of the setup commit", () => {
    setup();
    expect(identity().status).toBe(0);
    expect(git("cat-file", "-e", "HEAD:.gitignore").status).not.toBe(0);
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(git("cat-file", "-e", "HEAD:.gitignore").status).not.toBe(0);
    expect(git("diff", "--cached", "--name-only").output).not.toContain(".gitignore");
    expect(git("status", "--porcelain", "--untracked-files=all").output).toContain("?? .gitignore");
  }, 300000);

  it.each([
    ["init", ["init", ...flags]],
    ["harden", ["harden"]],
    ["env install", ["env", "install", "--no-rag"]],
    ["bootstrap", ["bootstrap"]],
  ])("%s mirrors an uncommitted block once without staging the person's file", (_name, args) => {
    setup();
    expect(identity().status).toBe(0);
    const exclude = excludePath();
    fs.appendFileSync(exclude, "MARKER_PERSON_FIRST_HU6392\nMARKER_PERSON_SECOND_HU6392\n");
    const first = kj(...args);
    expect(first.status, first.output).toBe(0);
    const ignore = fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8");
    const before = fs.readFileSync(exclude, "utf8");
    expect(before.split("\n")).toContain(".karajan/*");
    const second = kj(...args);
    expect(second.status, second.output).toBe(0);
    expect(fs.readFileSync(exclude, "utf8")).toBe(before);
    expect(before.match(/^\.karajan\/\*$/gm)).toHaveLength(1);
    expect(before).toContain("MARKER_PERSON_FIRST_HU6392\nMARKER_PERSON_SECOND_HU6392\n");
    expect(fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8")).toBe(ignore);
    expect(git("diff", "--cached", "--name-only").output).not.toContain(".gitignore");
    expect(git("log", "--all", "--format=", "--name-only").output).not.toContain(".gitignore");
  }, 300000);

  it("does not add exclusions when the block is committed", () => {
    setup();
    expect(identity().status).toBe(0);
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(git("add", ".gitignore").status).toBe(0);
    const commit = git("-c", "core.hooksPath=/dev/null", "commit", "-m", "chore: commit ignore");
    expect(commit.status, commit.output).toBe(0);
    const exclude = excludePath();
    const before = fs.readFileSync(exclude, "utf8").replace(/^\.karajan\/\*\r?\n/gm, "");
    fs.writeFileSync(exclude, before);
    const harden = kj("harden");
    expect(harden.status, harden.output).toBe(0);
    expect(fs.readFileSync(exclude, "utf8")).toBe(before);
  }, 300000);
});
