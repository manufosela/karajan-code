import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { removeFolder } from "../_helpers/remove-folder.js";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
const commands = [["init", ...flags], ["bootstrap"], ["go"], ["env", "install", "--no-rag"], ["harden"]];
let p;
const run = (command, args, cwd = p.dir) => {
  const r = spawnSync(command, args, { cwd, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const git = (...args) => run("git", args);
const write = (file, contents) => {
  const target = path.join(p.dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
};
const snapshot = (dir = p.dir, prefix = "") => Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const name = path.join(prefix, entry.name);
  const target = path.join(dir, entry.name);
  if (entry.isDirectory()) return Object.entries(snapshot(target, name));
  if (entry.isSymbolicLink()) return [[name, `link:${fs.readlinkSync(target)}`]];
  return [[name, fs.readFileSync(target).toString("base64")]];
}));
const setup = ({ repo = true, person = true, personal = false } = {}) => {
  p = makeScenarioProject({ prefix: "kj-hu6396-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  delete p.env.LINEAR_API_KEY;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), `rag:\n  exclude: ['**']\nroles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n${personal ? "harden:\n  personal: true\n" : ""}`);
  fs.writeFileSync(path.join(p.root, "bin", "codex"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'codex 1.0'; exit 0; fi\necho '{"approved":true,"blocking_issues":[],"non_blocking_suggestions":[],"summary":"MARKER_APPROVED_HU6396"}'\n`, { mode: 0o755 });
  for (const name of ["qmd", "claude"]) fs.writeFileSync(path.join(p.root, "bin", name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  p.git("update-ref", "-d", "HEAD");
  p.git("read-tree", "--empty");
  fs.rmSync(path.join(p.dir, "package.json"));
  if (!repo) removeFolder(path.join(p.dir, ".git"));
  if (person) {
    write("src/person.js", "export const MARKER_PERSON_HU6396 = 1;\n");
    write(".gitignore", "node_modules\nsecret.txt\n");
    write("secret.txt", "MARKER_IGNORED_HU6396\n");
  }
};
const printedCommit = (output) => output.split("\n").map((line) => line.trim().replace(/^`|`$/g, "")).find((line) => /^(?:git init\b.*(?:&&|;)\s*)?git add\b.*(?:&&|;)\s*git commit\b/.test(line)) ?? "";
const identity = () => kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
afterEach(() => { p?.cleanup(); p = null; });

describe("HU-6396 project before installation", () => {
  it.each(commands)("stops without writing for kj %s", (...args) => {
    setup();
    const before = snapshot();
    const result = kj(...args);
    expect(result.status, result.output).toBe(3);
    expect(snapshot()).toEqual(before);
    expect(result.output).toMatch(/(?:project|proyecto)[\s\S]*git|git[\s\S]*(?:project|proyecto)/i);
    expect(result.output).toMatch(/\b2\b/);
    expect(result.output).toContain("src/person.js");
    expect(result.output).toContain(".gitignore");
    expect(result.output).not.toContain("secret.txt");
    expect(result.output).toMatch(/(?:keys?|claves?)[\s\S]*(?:password|contraseña)|(?:password|contraseña)[\s\S]*(?:keys?|claves?)/i);
    expect(printedCommit(result.output)).toMatch(/^git add\b.*git commit\b/);
    expect(result.output).toContain(`kj ${args.join(" ")}`);
  }, 300000);

  it.each(commands)("prints git init for kj %s outside a repository", (...args) => {
    setup({ repo: false });
    const before = snapshot();
    const result = kj(...args);
    expect(result.status, result.output).toBe(3);
    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(path.join(p.dir, ".git"))).toBe(false);
    expect(printedCommit(result.output)).toMatch(/^git init\b.*git add\b.*git commit\b/);
    expect(result.output).toContain(`kj ${args.join(" ")}`);
  }, 300000);

  it.each(commands)("checks the whole repository when kj %s runs in a subfolder", (...args) => {
    setup();
    const subfolder = path.join(p.dir, "packages/app");
    fs.mkdirSync(subfolder, { recursive: true });
    const before = snapshot();
    const result = run("kj", args, subfolder);
    expect(result.status, result.output).toBe(3);
    expect(snapshot()).toEqual(before);
    expect(result.output).toContain("src/person.js");
  }, 300000);

  it("recognizes files left by installs in a subfolder when retried there and at the root", () => {
    setup({ person: false });
    const subfolder = path.join(p.dir, "packages/app");
    fs.mkdirSync(subfolder, { recursive: true });
    const args = ["env", "install", "--no-rag"];
    const first = run("kj", args, subfolder);
    const second = run("kj", args, subfolder);
    const root = run("kj", args);
    expect(first.output).not.toMatch(/project has to be in git before kj is installed/i);
    expect(second.output).not.toMatch(/project has to be in git before kj is installed/i);
    expect(root.output).not.toMatch(/project has to be in git before kj is installed/i);
  }, 300000);

  it("the printed commands preserve the project in its first commit and lane", () => {
    setup({ repo: false });
    p.env.GIT_AUTHOR_NAME = p.env.GIT_COMMITTER_NAME = "scenario";
    p.env.GIT_AUTHOR_EMAIL = p.env.GIT_COMMITTER_EMAIL = "scenario@test.local";
    const args = ["env", "install", "--no-rag"];
    const first = kj(...args);
    const commit = printedCommit(first.output);
    expect(commit, first.output).toMatch(/^git init\b/);
    const committed = run("sh", ["-c", commit]);
    expect(committed.status, committed.output).toBe(0);
    const rerun = first.output.split("\n").map((line) => line.trim().replace(/^`|`$/g, "")).find((line) => line === `kj ${args.join(" ")}`) ?? "";
    expect(rerun).toBe("kj env install --no-rag");
    const installed = run("sh", ["-c", rerun]);
    expect(fs.existsSync(path.join(p.dir, ".karajan/hooks/pre-commit")), installed.output).toBe(true);
    const firstCommit = git("rev-list", "--max-parents=0", "HEAD").output.trim();
    expect(git("show", "--format=", "--name-only", firstCommit).output).toContain("src/person.js");
    expect(git("show", "--format=", "--name-only", firstCommit).output).not.toContain("secret.txt");
    expect(git("log", "--reverse", "--format=", "--name-only").output).not.toContain("secret.txt");
    expect(identity().status).toBe(0);
    const add = kj("hu", "add", "MARKER_LANE_HU6396", "--id", "HU-0001", "--ac", "Given MARKER_AC_HU6396", "--tier", "trivial");
    expect(add.status, add.output).toBe(0);
    const start = kj("hu", "start", "HU-0001");
    expect(start.status, start.output).toBe(0);
    const lane = (git("worktree", "list", "--porcelain").output.match(/^worktree (.+)$/gm) ?? []).map((line) => line.slice(9)).find((dir) => dir !== p.dir);
    expect(lane, start.output).toBeTruthy();
    expect(fs.existsSync(path.join(lane ?? p.dir, "src/person.js"))).toBe(true);
  }, 300000);

  it.each([false, true])("recognizes files left by a stopped install (person added: %s)", (addPerson) => {
    setup({ person: false });
    const first = kj("env", "install", "--no-rag");
    expect(first.status, first.output).toBe(3);
    expect(identity().status).toBe(0);
    if (addPerson) write("src/person.js", "export const MARKER_PERSON_HU6396 = 1;\n");
    const before = snapshot();
    const retry = kj("env", "install", "--no-rag");
    expect(retry.status, retry.output).toBe(addPerson ? 3 : 0);
    if (addPerson) {
      expect(snapshot()).toEqual(before);
      expect(retry.output).toMatch(/\b1\b/);
      expect(retry.output).toContain("src/person.js");
      expect(retry.output).not.toContain("AGENTS.md");
    } else expect(git("rev-parse", "--verify", "HEAD").status).toBe(0);
  }, 300000);

  it("init stops before asking questions in a terminal", () => {
    setup();
    const before = snapshot();
    const result = run("timeout", ["10s", "script", "-q", "-e", "-c", "kj init", "/dev/null"]);
    expect(result.status, result.output).toBe(3);
    expect(snapshot()).toEqual(before);
    expect(result.output).toContain("src/person.js");
    expect(result.output).not.toMatch(/\?\s*$/m);
  }, 300000);

  it.each(commands)("also stops without writing in personal mode for kj %s", (...args) => {
    setup({ personal: true });
    const before = snapshot();
    const result = kj(...args);
    expect(result.status, result.output).toBe(3);
    expect(snapshot()).toEqual(before);
    expect(result.output).toContain("src/person.js");
    expect(result.output).toMatch(/\b2\b/);
  }, 300000);

  it.each(["empty", "ignored", "history", "staged then deleted"])("harden continues with %s files", (kind) => {
    setup({ person: false });
    if (kind === "ignored") { write(".git/info/exclude", "*\n"); write("src/person.js", "MARKER_IGNORED_HU6396\n"); }
    if (kind === "history") { write("src/person.js", "MARKER_FIRST_HU6396\n"); p.git("add", "."); p.git("commit", "-qm", "chore: project"); write("src/person.js", "MARKER_CHANGED_HU6396\n"); }
    if (kind === "staged then deleted") { write("src/person.js", "MARKER_PERSON_HU6396\n"); expect(git("add", "src/person.js").status).toBe(0); fs.unlinkSync(path.join(p.dir, "src/person.js")); }
    const result = kj("harden");
    expect(result.status, result.output).toBe(0);
  }, 300000);
});
