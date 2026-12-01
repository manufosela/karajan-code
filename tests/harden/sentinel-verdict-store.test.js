// HU-5196: kj review --check trusts .karajan/reviews/<sha256>.json; a session that could
// write one would approve its own diff. Only kj review writes the store, never the agent.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { saveVerdict, loadVerdict, diffHash } from "../../src/review/verdict-store.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";
import { declareTestIdentity } from "./_test-identity.js";

pinSentinelLanguage("en");
let dir, pre, idEnv;
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const env = () => { const e = { ...process.env, ...idEnv }; delete e.KJ_POLICY_ROLE; delete e.KJ_SENTINEL_OFF; return e; };
const hook = (tool_name, tool_input, extra = {}) => spawnSync("node", [pre], { input: JSON.stringify({ session_id: "s1", tool_name, tool_input, ...extra }), encoding: "utf8", cwd: dir, env: env() });
const bash = (command) => hook("Bash", { command });
const sandbox = (denyWrite) => fs.writeFileSync(path.join(dir, ".claude", "settings.local.json"),
  JSON.stringify({ sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyWrite } } }));
const BEFORE = [".karajan/harness", ".karajan/hooks", ".claude/settings.json", ".claude/settings.local.json", "kj.config.yml", ".ragignore"];
const WRITES = ["echo {} > .karajan/reviews/x.json", "cp a .karajan/reviews/x.json", "mv a .karajan/reviews/x.json", "ln -s /tmp/v.json .karajan/reviews/x.json", "echo {} | tee .karajan/reviews/x.json",
  "rm -rf .karajan/reviews", "mv .karajan/reviews x", "ln -s /tmp/x .karajan/reviews", "rm -rf .karajan/reviews; true", "rm -rf '.karajan/reviews'"];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-verdicts-"));
  fs.mkdirSync(path.join(dir, ".karajan", "reviews"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".karajan", "reviews", "x.json"), "{}\n");
  execSync("git init -q -b main && git commit -q --allow-empty -m init", { cwd: dir, env: { ...process.env, ...gitEnv } });
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), ".karajan/\n.claude/\n");
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  pre = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the verdict store is out of the session's reach", () => {
  it.each(["Write", "Edit", "MultiEdit"])("denies %s into .karajan/reviews/", (tool) => {
    const r = hook(tool, { file_path: path.join(dir, ".karajan", "reviews", "x.json") });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(".karajan/reviews/x.json");
  });

  it("denies NotebookEdit into .karajan/reviews/", () => {
    expect(hook("NotebookEdit", { notebook_path: path.join(dir, ".karajan", "reviews", "x.ipynb") }).status).toBe(2);
  });

  it.each(WRITES)("denies the Bash write %s, also when an earlier sandbox covers only the supervisor", (cmd) => {
    expect(bash(cmd).status, cmd).toBe(2);
    sandbox(BEFORE);
    expect(bash(cmd).status, cmd).toBe(2);
  });

  it("steps aside only where the sandbox denies the store as well", () => {
    sandbox([...BEFORE, ".karajan/reviews"]);
    expect(bash("cp a .karajan/reviews/x.json").stderr).not.toMatch(/supervisor|Edit\/Write/);
  });

  it("lets the session read the store", () => {
    for (const cmd of ["cat .karajan/reviews/x.json", "ls .karajan/reviews/", "ls .karajan/reviews"]) expect(bash(cmd).status, cmd).toBe(0);
  });

  it("leaves kj review's own writer saving the verdict", async () => {
    await saveVerdict(dir, "diff --git a/x b/x\n", { verdict: "approved", reviewer: "codex" });
    expect((await loadVerdict(dir, diffHash("diff --git a/x b/x\n")))?.verdict).toBe("approved");
  });
});

describe("a link does not hide the supervisor: the real path is judged, not its text", () => {
  let out;
  const inside = (...p) => path.join(dir, ".karajan", ...p);
  const link = (to, name, base = out) => { const l = path.join(base, name); fs.symlinkSync(to, l); return l; };
  const write = (file_path, tool = "Write") => hook(tool, { file_path });
  const DENIED = { status: 2, stderr: expect.stringContaining("is part of the supervisor") };

  beforeEach(() => { out = fs.mkdtempSync(path.join(os.tmpdir(), "kj-alias-")); });
  afterEach(() => fs.rmSync(out, { recursive: true, force: true }));

  it.each(["Write", "Edit", "MultiEdit"])("denies %s through a file link outside the repo", (tool) => {
    expect(write(link(inside("reviews", "x.json"), "v.json"), tool), tool).toMatchObject(DENIED);
  });

  it("denies a directory link, in or out of the repo, also for files not created yet", () => {
    for (const base of [out, dir]) {
      const alias = link(inside("reviews"), "store", base);
      for (const f of ["x.json", "new.json", "sub/new.json"]) expect(write(path.join(alias, f)), f).toMatchObject(DENIED);
      expect(hook("NotebookEdit", { notebook_path: path.join(alias, "n.ipynb") }), "n.ipynb").toMatchObject(DENIED);
    }
  });

  it("covers the whole protected set, also going up from a linked directory", () => {
    expect(write(path.join(link(inside("hooks"), "h"), "pre-commit")), "hooks").toMatchObject(DENIED);
    expect(write(link(inside("harness", "installed.json"), "i.json")), "harness").toMatchObject(DENIED);
    expect(write(path.join(link(path.join(dir, ".claude"), "c"), "settings.local.json")), "settings").toMatchObject(DENIED);
    expect(write(`${link(inside("reviews"), "r")}/../harness/installed.json`), "link/..").toMatchObject(DENIED);
  });

  it("follows a dangling link to the verdict it would create, for Write and for Bash", () => {
    link(inside("reviews", "new.json"), "next.json");
    const alias = link("next.json", "hop.json");
    expect(write(alias), alias).toMatchObject(DENIED);
    expect(bash(`echo {} > ${alias}`).status).toBe(2);
  });

  it("reads <link>/.. as the kernel does (after the link), for Write and for Bash", () => {
    fs.mkdirSync(path.join(dir, "sub"));
    const alias = link(path.join(dir, "sub"), "link");
    for (const f of ["x.json", "new.json"]) {
      const target = `${alias}/../.karajan/reviews/${f}`;
      expect(write(target), target).toMatchObject(DENIED);
      expect(bash(`echo {} > ${target}`).status, target).toBe(2);
      // Quoted apart, the text no longer names the store: only its resolved target does.
      const split = bash(`echo {} > ${target.replace(".karajan", ".kara'jan'")}`);
      expect(split, target).toMatchObject({ status: 2, stderr: expect.stringContaining("Edit/Write") });
    }
  });

  it("joins a relative Write target to the session's cwd without normalizing it", () => {
    link(inside("hooks"), "h");
    expect(hook("Write", { file_path: "h/../harness/installed.json" }, { cwd: out })).toMatchObject(DENIED);
  });

  it("fails closed when the real path cannot be resolved", () => {
    expect(write(path.join(link("loop", "loop"), "v.json")), "loop").toMatchObject(DENIED);
  });

  it("allows ordinary paths, new ones and links that lead elsewhere", () => {
    fs.mkdirSync(path.join(dir, "docs"));
    const alias = link(path.join(dir, "docs"), "docs-alias");
    for (const f of [path.join(dir, "docs", "a.md"), path.join(dir, "docs", "new", "a.md"), path.join(alias, "a.md"), path.join(out, "a.md")]) {
      expect(write(f).status, f).toBe(0);
    }
  });
});
