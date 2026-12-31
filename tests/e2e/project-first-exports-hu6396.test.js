import { afterEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { removeFolder } from "../_helpers/remove-folder.js";
import { inRepository } from "../../src/git/index-state.js";
import { projectFirstMessage } from "../../src/environment/project-first.js";
import { recordOwned } from "../../src/environment/contract-ownership.js";

let dir;
let outside;
const create = () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6396-exports-")); return dir; };
const git = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
afterEach(() => { vi.unstubAllEnvs(); if (dir) removeFolder(dir); if (outside) removeFolder(outside); dir = undefined; outside = undefined; });

it("excludes staged files deleted from disk but includes dangling symlinks", () => {
  create();
  expect(git("init", "-q").status).toBe(0);
  fs.writeFileSync(path.join(dir, "foo.js"), "MARKER_FOO_HU6396\n");
  expect(git("add", "foo.js").status).toBe(0);
  fs.unlinkSync(path.join(dir, "foo.js"));
  expect(projectFirstMessage({ projectDir: dir, args: ["harden"] })).toBeNull();
  fs.writeFileSync(path.join(dir, "bar.js"), "MARKER_BAR_HU6396\n");
  const message = projectFirstMessage({ projectDir: dir, args: ["harden"] });
  expect(message).toContain("holds 1 file(s)");
  expect(message).toContain("bar.js");
  expect(message).not.toContain("foo.js");
  fs.unlinkSync(path.join(dir, "bar.js"));
  fs.symlinkSync("missing-target", path.join(dir, "dangling.js"));
  expect(git("add", "dangling.js").status).toBe(0);
  const linkMessage = projectFirstMessage({ projectDir: dir, args: ["harden"] });
  expect(linkMessage).toContain("holds 1 file(s)");
  expect(linkMessage).toContain("dangling.js");
});

it("counts a workflow symlink even when its target matches the template", () => {
  create();
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6396-outside-"));
  const workflow = path.join(dir, ".github/workflows/automerge.yml");
  const copy = path.join(outside, "automerge.yml");
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.copyFileSync(path.resolve("templates/workflows/automerge.yml"), copy);
  fs.symlinkSync(copy, workflow);
  const message = projectFirstMessage({ projectDir: dir, args: ["harden"] });
  expect(message).toContain("holds 1 file(s)");
  expect(message).toContain(".github/workflows/automerge.yml");
  fs.unlinkSync(workflow);
  fs.copyFileSync(copy, workflow);
  expect(projectFirstMessage({ projectDir: dir, args: ["harden"] })).toBeNull();
});

it.skipIf(process.platform === "win32")("does not read a workflow symlink to a named pipe", () => {
  create();
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6396-outside-"));
  const fifo = path.join(outside, "pipe");
  const workflow = path.join(dir, ".github/workflows/automerge.yml");
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
  fs.symlinkSync(fifo, workflow);
  const moduleUrl = pathToFileURL(path.resolve("src/environment/project-first.js")).href;
  const program = `import { projectFirstMessage } from ${JSON.stringify(moduleUrl)}; console.log(projectFirstMessage({ projectDir: process.cwd(), args: ['harden'] }));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], { cwd: dir, encoding: "utf8", timeout: 5000 });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("holds 1 file(s)");
  expect(result.stdout).toContain(".github/workflows/automerge.yml");
});

it("does not rewrite the index while excluding owned files", async () => {
  create();
  expect(git("init", "-q").status).toBe(0);
  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, "MARKER_OWNED_HU6396\n");
  expect(git("add", "AGENTS.md").status).toBe(0);
  await recordOwned(dir, ["AGENTS.md"]);
  fs.utimesSync(agents, new Date(2000, 0, 1), new Date(2000, 0, 1));
  fs.writeFileSync(path.join(dir, "person.js"), "MARKER_PERSON_HU6396\n");
  const index = path.join(dir, ".git/index");
  const before = fs.readFileSync(index);
  const message = projectFirstMessage({ projectDir: dir, args: ["harden"] });
  expect(message).toContain("holds 1 file(s)");
  expect(message).toContain("person.js");
  expect(message).not.toContain("AGENTS.md");
  expect(fs.readFileSync(index)).toEqual(before);
});

it("excludes its temporary repository when TMPDIR is inside the project", () => {
  create();
  const temp = path.join(dir, "temp");
  fs.mkdirSync(temp);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  try {
    expect(projectFirstMessage({ projectDir: dir, args: ["harden"] })).toBeNull();
    fs.writeFileSync(path.join(dir, "person.js"), "MARKER_PERSON_HU6396\n");
    const message = projectFirstMessage({ projectDir: dir, args: ["harden"] });
    expect(message).toContain("holds 1 file(s)");
    expect(message).toContain("person.js");
    expect(message).not.toContain("kj-project-first-");
    expect(fs.readdirSync(temp)).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});

it("inRepository distinguishes a folder without git from an unborn repository", () => {
  create();
  expect(inRepository(dir)).toBe(false);
  expect(git("init", "-q").status).toBe(0);
  expect(inRepository(dir)).toBe(true);
});

it("throws git's invalid gitfile error even when the path says not a git repository", () => {
  create();
  const project = path.join(dir, "not a git repository");
  fs.mkdirSync(project);
  expect(inRepository(project)).toBe(false);
  fs.writeFileSync(path.join(project, ".git"), "garbage\n");
  expect(() => inRepository(project)).toThrow(/fatal: invalid gitfile format:/);
});

it("throws git's dubious ownership error even when the path says not a git repository", () => {
  create();
  const project = path.join(dir, "not a git repository");
  fs.mkdirSync(project);
  expect(spawnSync("git", ["init", "-q", project]).status).toBe(0);
  vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
  // A machine whose git config has safe.directory = * (GitHub's runners) never refuses a folder.
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  expect(() => inRepository(project)).toThrow(/detected dubious ownership/);
});

it("throws git's error for a gitfile pointing to a missing repository", () => {
  create();
  fs.writeFileSync(path.join(dir, ".git"), "gitdir: /gone\n");
  // git 2.43 names the missing repository, git 2.56 the gitfile that points to it.
  expect(() => inRepository(dir)).toThrow(/fatal: (not a git repository: \/gone|gitfile does not point to a valid repository: .*\/kj-hu6396-exports-\w+\/\.git)\n/);
});

it("recognizes a folder without a repository when git tracing precedes the fatal line", () => {
  create();
  const previous = process.env.GIT_TRACE;
  process.env.GIT_TRACE = "1";
  try {
    expect(inRepository(dir)).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = previous;
  }
});

it("projectFirstMessage names only files git would add and reproduces the invocation", () => {
  create();
  fs.writeFileSync(path.join(dir, ".gitignore"), "ignored.txt\n");
  fs.writeFileSync(path.join(dir, "ignored.txt"), "MARKER_IGNORED_HU6396\n");
  fs.writeFileSync(path.join(dir, "person.js"), "MARKER_PERSON_HU6396\n");
  const message = projectFirstMessage({ projectDir: dir, args: ["env", "install", "--no-rag"] });
  expect(message).toMatch(/\b2\b/);
  expect(message).toContain("person.js");
  expect(message).toContain(".gitignore");
  expect(message).not.toContain("ignored.txt");
  expect(message).toMatch(/git init.*git add.*git commit/);
  expect(message).toContain("kj env install --no-rag");
  expect(git("init", "-q").status).toBe(0);
  expect(projectFirstMessage({ projectDir: dir, args: ["harden"] })).not.toContain("git init");
});

it("installInCommittedProject stops before invoking installation and reports pending action", () => {
  create();
  fs.writeFileSync(path.join(dir, "person.js"), "MARKER_PERSON_HU6396\n");
  const moduleUrl = pathToFileURL(path.resolve("src/environment/project-first.js")).href;
  const program = `import { installInCommittedProject } from ${JSON.stringify(moduleUrl)}; await installInCommittedProject(async () => { process.stdout.write('MARKER_INSTALL_CALLED_HU6396'); }, { json: true });`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], { cwd: dir, encoding: "utf8" });
  expect(result.status).toBe(3);
  expect(result.stdout).not.toContain("MARKER_INSTALL_CALLED_HU6396");
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: expect.stringContaining("person.js") });
  expect(result.stderr).toContain("person.js");
  expect(fs.readdirSync(dir)).toEqual(["person.js"]);
});

it("installInCommittedProject invokes installation in an empty folder", () => {
  create();
  const moduleUrl = pathToFileURL(path.resolve("src/environment/project-first.js")).href;
  const program = `import { installInCommittedProject } from ${JSON.stringify(moduleUrl)}; const result = await installInCommittedProject(async () => 'MARKER_RESULT_HU6396'); process.stdout.write(result);`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], { cwd: dir, encoding: "utf8" });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("MARKER_RESULT_HU6396");
});

it("projectFirstMessage throws when its temporary directory cannot be created", () => {
  create();
  fs.writeFileSync(path.join(dir, "person.js"), "MARKER_PERSON_HU6396\n");
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = path.join(dir, "missing-temp-directory");
  try {
    expect(() => projectFirstMessage({ projectDir: dir, args: ["harden"] })).toThrow();
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});
