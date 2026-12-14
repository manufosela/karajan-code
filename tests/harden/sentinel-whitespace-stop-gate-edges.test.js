// HU-5669 (#5666): the whitespace exemption never hides code next to it, and
// kj sentinel status lists each lane record the Stop gate judges.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const KJ_HOOK = fileURLToPath(new URL("../../bin/kj-hook.js", import.meta.url));
const NO_TEST_RE = /sin tocar un solo test/;
const SILENT = { info: () => {}, warn: () => {}, error: () => {} };

let binDir;

const cleanEnv = (extra = {}) => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== "CLAUDE_PROJECT_DIR" && k !== "KJ_POLICY_ROLE"),
  );
  return { ...env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, ...extra };
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

const runHook = (projectDir, guard, payload) =>
  spawnSync(process.execPath, [KJ_HOOK, guard], {
    cwd: projectDir,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: cleanEnv({ CLAUDE_PROJECT_DIR: projectDir }),
  });

const edit = (dir, file, cwd) =>
  runHook(dir, "posttooluse", { session_id: "s1", ...(cwd ? { cwd } : {}), tool_name: "Edit", tool_input: { file_path: file } });

beforeAll(() => {
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-wse-bin-"));
  fs.writeFileSync(path.join(binDir, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
});

afterAll(() => fs.rmSync(binDir, { recursive: true, force: true }));

describe("stop gate × whitespace exemption edges (HU-5669)", () => {
  let dir;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-wse-")));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "b.js"), "export const b = 1;\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    git(dir, "checkout", "-q", "-b", "feat/KJC-TSK-0003-edges");
    installSentinelHooks({ projectDir: dir, logger: SILENT });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a whitespace-only edit next to a new untracked source still demands a test", () => {
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a  = 1;  \n");
    fs.writeFileSync(path.join(dir, "src", "c.js"), "export const c = 1;\n");
    edit(dir, path.join(dir, "src", "a.js"));
    edit(dir, path.join(dir, "src", "c.js"));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  // An empty module still changes what resolves: new against the base, it is code at every stage,
  // next to an edit that only deletes; staged, the next commit takes it even with its working copy gone.
  it.each([
    ["untracked", () => {}],
    ["staged", () => git(dir, "add", "src/e.js")],
    ["added with intent to add", () => git(dir, "add", "-N", "src/e.js")],
    ["staged without its working copy", () => { git(dir, "add", "src/e.js"); fs.rmSync(path.join(dir, "src", "e.js")); }],
    ["committed", () => { git(dir, "add", "src/e.js"); git(dir, "commit", "-q", "-m", "add e"); }],
  ])("an empty new source %s next to a deletion-only edit demands a test", (_, stage) => {
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    fs.writeFileSync(path.join(dir, "src", "e.js"), "");
    fs.writeFileSync(path.join(dir, "src", "b.js"), "");
    edit(dir, path.join(dir, "src", "e.js"));
    edit(dir, path.join(dir, "src", "b.js"));
    stage();
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  it("a whitespace-only edit next to committed code on the branch still demands a test", () => {
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    fs.writeFileSync(path.join(dir, "src", "b.js"), "export const b = 2;\n");
    git(dir, "commit", "-q", "-am", "bump b");
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a  = 1;\n");
    edit(dir, path.join(dir, "src", "a.js"));
    edit(dir, path.join(dir, "src", "b.js"));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  // A base git cannot meet HEAD from (a shallow clone; here an unrelated history) hides what the
  // branch committed: measuring from HEAD alone would waive the test.
  it("a base that cannot be resolved keeps the violation even when the tree edits are whitespace-only", () => {
    git(dir, "update-ref", "refs/remotes/origin/main", git(dir, "commit-tree", "HEAD^{tree}", "-m", "unrelated").trim());
    fs.writeFileSync(path.join(dir, "src", "b.js"), "export const b = 2;\n");
    git(dir, "commit", "-q", "-am", "bump b");
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a  = 1;\n");
    edit(dir, path.join(dir, "src", "a.js"));
    edit(dir, path.join(dir, "src", "b.js"));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  // Without a base the work is measured from HEAD, where the third stage leaves the edit in the index only.
  it.each([["with", true], ["without", false]])("a whitespace-only edit on a branch %s a base owes no test, unstaged, staged or staged with its working copy restored to the base", (_, withBase) => {
    if (withBase) git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    fs.writeFileSync(path.join(dir, "src", "a.js"), "\texport const a = 1;\n\n");
    edit(dir, path.join(dir, "src", "a.js"));
    const restoreBase = () => fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a = 1;\n");
    for (const stage of [() => {}, () => git(dir, "add", "src/a.js"), restoreBase]) {
      stage();
      const r = runHook(dir, "stop", { session_id: "s1" });
      expect(`${r.stdout}${r.stderr}`).not.toMatch(NO_TEST_RE);
      expect(r.status).toBe(0);
    }
  });

  // The next commit takes the index: a behavior change staged there is code whatever the working
  // tree reads, whitespace-only or back at the ref, next to a whitespace-only edit.
  it.each([
    ["a whitespace-only working tree", "export const a  = 1;\n"],
    ["a working tree back at the ref", "export const a = 1;\n"],
  ])("a staged behavior change under %s still demands a test", (_, tree) => {
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a = 2;\n");
    git(dir, "add", "src/a.js");
    fs.writeFileSync(path.join(dir, "src", "a.js"), tree);
    fs.writeFileSync(path.join(dir, "src", "b.js"), "export const b  = 1;\n");
    edit(dir, path.join(dir, "src", "a.js"));
    edit(dir, path.join(dir, "src", "b.js"));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  // Whitespace is all each of these changes, yet each changes what the code does.
  it.each([
    ["a space dropped inside a string", "src/s.js", 'export const s = () => {\n  return "a b";\n};\n', 'export const s = () => {\n  return "ab";\n};\n'],
    ["a gap narrowed inside a string", "src/g.js", 'export const g = "a  b";\n', 'export const g = "a b";\n'],
    ["a gap narrowed inside a regex", "src/r.js", "export const r = /a  b/;\n", "export const r = /a b/;\n"],
    ["a line reindented inside a template literal", "src/t.js", "export const t = `\n  a\n`;\n", "export const t = `\n    a\n`;\n"],
    ["a blank line moved out of a template literal", "src/m.js", "export const m = `a\n\nb`;\nexport const n = 1;\n", "export const m = `a\nb`;\n\nexport const n = 1;\n"],
    ["a line reindented after a string continued by a backslash", "src/c.js", 'export const c = "a \\\n  b";\n', 'export const c = "a \\\n    b";\n'],
    ["a gap widened in JSX text", "src/v.jsx", "export const V = () => <p>\n  a b\n</p>;\n", "export const V = () => <p>\n  a  b\n</p>;\n"],
    ["a blank line pushed above a hashbang", "src/cli.js", "#!/usr/bin/env node\nexport const run = 1;\n", "\n#!/usr/bin/env node\nexport const run = 1;\n"],
    ["a line reindented in Python", "src/p.py", "if x:\n    a()\nb()\n", "if x:\n    a()\n    b()\n"],
  ])("%s still demands a test", (_, rel, before, after) => {
    const file = path.join(dir, rel);
    fs.writeFileSync(file, before);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", `add ${rel}`);
    fs.writeFileSync(file, after);
    edit(dir, file);
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  it("kj sentinel status lists the record of a lane the session wrote in", () => {
    const lane = path.join(path.dirname(dir), `${path.basename(dir)}-lane`);
    git(dir, "worktree", "add", "-q", "-b", "feat/KJC-TSK-0004-lane", lane);
    try {
      fs.writeFileSync(path.join(lane, "src", "a.js"), "export const a = 3;\n");
      edit(dir, path.join(lane, "src", "a.js"));
      const status = spawnSync(process.execPath, [KJ_BIN, "sentinel", "status"], { cwd: dir, encoding: "utf8", env: cleanEnv() });
      expect(status.stdout).toContain(`lane ${fs.realpathSync(lane)}: sources=[src/a.js] tests=[]`);
      expect(status.stdout).toMatch(NO_TEST_RE);
    } finally {
      fs.rmSync(lane, { recursive: true, force: true });
    }
  });
});
