// HU-5669 (#5666): a session whose source edits only change whitespace owes no
// test, a non-whitespace edit still demands one, and kj sentinel status and the
// stop gate read the same record for touched tests.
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

let treeKjBin;

const cleanEnv = (extra = {}) => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== "CLAUDE_PROJECT_DIR" && k !== "KJ_POLICY_ROLE"),
  );
  return { ...env, PATH: `${treeKjBin}${path.delimiter}${process.env.PATH ?? ""}`, ...extra };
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

const runStatus = (projectDir) =>
  spawnSync(process.execPath, [KJ_BIN, "sentinel", "status"], {
    cwd: projectDir,
    encoding: "utf8",
    env: cleanEnv(),
  });

const editPayload = (file, cwd) => ({
  session_id: "s1",
  ...(cwd ? { cwd } : {}),
  tool_name: "Edit",
  tool_input: { file_path: file },
});

beforeAll(() => {
  treeKjBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-ws-bin-"));
  fs.writeFileSync(path.join(treeKjBin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
});

afterAll(() => fs.rmSync(treeKjBin, { recursive: true, force: true }));

describe("stop gate × whitespace-only source edits (HU-5669)", () => {
  let dir;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-ws-stop-")));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export function greet(name) {\n  return name;\n}\n");
    fs.writeFileSync(path.join(dir, "src", "b.js"), "export const count = 1;\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    git(dir, "checkout", "-q", "-b", "feat/KJC-TSK-0001-demo");
    installSentinelHooks({ projectDir: dir, logger: SILENT });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("indentation, spacing, and trailing whitespace edits owe no test", () => {
    const file = path.join(dir, "src", "a.js");
    fs.writeFileSync(file, "export function greet(name) {   \n    return   name;\n}\n");
    runHook(dir, "posttooluse", editPayload(file));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(`${r.stdout}${r.stderr}`).not.toMatch(NO_TEST_RE);
    expect(r.status).toBe(0);
  });

  it("adding blank lines alone owes no test", () => {
    const file = path.join(dir, "src", "a.js");
    fs.writeFileSync(file, "export function greet(name) {\n\n  \n  return name;\n}\n");
    runHook(dir, "posttooluse", editPayload(file));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(`${r.stdout}${r.stderr}`).not.toMatch(NO_TEST_RE);
    expect(r.status).toBe(0);
  });

  it("multiple source files with only whitespace changes owe no test", () => {
    const fileA = path.join(dir, "src", "a.js");
    const fileB = path.join(dir, "src", "b.js");
    fs.writeFileSync(fileA, "export function greet(name) {\n\treturn name;\n}\n");
    fs.writeFileSync(fileB, "export const   count = 1;  \n");
    runHook(dir, "posttooluse", editPayload(fileA));
    runHook(dir, "posttooluse", editPayload(fileB));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(`${r.stdout}${r.stderr}`).not.toMatch(NO_TEST_RE);
    expect(r.status).toBe(0);
  });

  it("changing a single non-whitespace character still demands a test", () => {
    const file = path.join(dir, "src", "b.js");
    fs.writeFileSync(file, "export const count = 2;\n");
    runHook(dir, "posttooluse", editPayload(file));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  it("a mix of whitespace-only and non-whitespace edits still demands a test", () => {
    const fileA = path.join(dir, "src", "a.js");
    const fileB = path.join(dir, "src", "b.js");
    fs.writeFileSync(fileA, "export function greet(name) {\n    return name;\n}\n");
    fs.writeFileSync(fileB, "export const count = 2;\n");
    runHook(dir, "posttooluse", editPayload(fileA));
    runHook(dir, "posttooluse", editPayload(fileB));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  it("a new untracked source file with code still demands a test", () => {
    const fileC = path.join(dir, "src", "c.js");
    fs.writeFileSync(fileC, "export const added = true;\n");
    runHook(dir, "posttooluse", editPayload(fileC));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });

  it("a committed non-whitespace source edit still demands a test", () => {
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    const file = path.join(dir, "src", "b.js");
    fs.writeFileSync(file, "export const count = 2;\n");
    git(dir, "commit", "-q", "-am", "bump count");
    runHook(dir, "posttooluse", editPayload(file));
    const r = runHook(dir, "stop", { session_id: "s1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(NO_TEST_RE);
  });
});

describe("stop gate × kj sentinel status shared test record (HU-5669)", () => {
  let tmp, dir, lane;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-ws-record-")));
    dir = path.join(tmp, "repo");
    lane = path.join(tmp, "lane");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.js"), "export const value = 1;\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    git(dir, "worktree", "add", "-q", "-b", "feat/KJC-TSK-0002-lane", lane);
    installSentinelHooks({ projectDir: dir, logger: SILENT });
    fs.writeFileSync(path.join(lane, "src", "a.js"), "export const value = 2;\n");
    fs.mkdirSync(path.join(lane, "tests"), { recursive: true });
    fs.writeFileSync(path.join(lane, "tests", "a.test.js"), "export const MARKER_TEST_HU5669 = 1;\n");
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("when a test is touched in the lane (cwd=lane) and source is edited from root (cwd=dir), status and stop both see the test", () => {
    runHook(dir, "posttooluse", editPayload(path.join(lane, "tests", "a.test.js"), lane));
    runHook(dir, "posttooluse", editPayload(path.join(lane, "src", "a.js"), dir));
    const status = runStatus(dir);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("tests/a.test.js");
    expect(status.stdout).not.toMatch(NO_TEST_RE);
    const stop = runHook(dir, "stop", { session_id: "s1", cwd: lane });
    expect(`${stop.stdout}${stop.stderr}`).not.toMatch(NO_TEST_RE);
    expect(stop.status).toBe(0);
  });

  it("when source is edited from root (cwd=dir) and a test is then touched in the lane (cwd=lane), status and stop both see the test", () => {
    runHook(dir, "posttooluse", editPayload(path.join(lane, "src", "a.js"), dir));
    runHook(dir, "posttooluse", editPayload(path.join(lane, "tests", "a.test.js"), lane));
    const status = runStatus(dir);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("tests/a.test.js");
    expect(status.stdout).not.toMatch(NO_TEST_RE);
    const stop = runHook(dir, "stop", { session_id: "s1", cwd: lane });
    expect(`${stop.stdout}${stop.stderr}`).not.toMatch(NO_TEST_RE);
    expect(stop.status).toBe(0);
  });

  it("when source is edited in the lane (cwd=lane) and a test is touched from root (cwd=dir), status and stop both see the test", () => {
    runHook(dir, "posttooluse", editPayload(path.join(lane, "src", "a.js"), lane));
    runHook(dir, "posttooluse", editPayload(path.join(lane, "tests", "a.test.js"), dir));
    const status = runStatus(dir);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("tests/a.test.js");
    expect(status.stdout).not.toMatch(NO_TEST_RE);
    const stop = runHook(dir, "stop", { session_id: "s1", cwd: lane });
    expect(`${stop.stdout}${stop.stderr}`).not.toMatch(NO_TEST_RE);
    expect(stop.status).toBe(0);
  });
});
