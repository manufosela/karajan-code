// HU-5181: a test tool that is not there is a notice in pre-push; a test that fails still refuses it.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenCommand } from "../../src/commands/harden.js";
import { hookTestCommands, tolerantTest } from "../../src/harden/hook-test-commands.js";
import { bareToolsPath } from "./_fake-kj.js";

let repo;
let BARE_PATH;
const write = (rel, text = "") => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const withTools = (tools) => {
  const bin = fs.mkdtempSync(path.join(repo, "bin-"));
  for (const [name, script] of Object.entries(tools)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return `${bin}:${BARE_PATH}`;
};
// As the pre-push runs it: under set -e, followed by its own failure branch.
const push = (snippet, tools = {}) => {
  const script = `set -e\n${snippet} || { echo 'kj harden: tests failed'; exit 1; }\necho after`;
  const res = spawnSync("sh", ["-c", script], { cwd: repo, encoding: "utf8", env: { PATH: withTools(tools) } });
  return { status: res.status, out: `${res.stdout}${res.stderr}` };
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hook-tests-"));
  execFileSync("git", ["init", "-q", "-b", "main", "--template="], { cwd: repo });
  BARE_PATH = bareToolsPath(repo);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("tolerantTest run by a real sh", () => {
  it("a missing tool is a notice and the push goes on", () => {
    const res = push(tolerantTest("pytest"));
    expect(res).toEqual({ status: 0, out: "kj harden: tests skipped: pytest not found\nafter\n" });
  });

  it.each([["pytest", "pytest"], ["go test ./...", "go"], ["uv run pytest", "uv"]])("%s: a failing test refuses, a passing one does not", (cmd, tool) => {
    const red = push(tolerantTest(cmd), { [tool]: "exit 1" });
    expect(red).toEqual({ status: 1, out: "kj harden: tests failed\n" });
    expect(push(tolerantTest(cmd), { [tool]: "exit 0" })).toEqual({ status: 0, out: "after\n" });
  });

  it.each(["pytest", "uv run pytest", "poetry run pytest"])("%s: exit 5 (no tests collected) is a notice", (cmd) => {
    const res = push(tolerantTest(cmd), { [cmd.split(" ")[0]]: "exit 5" });
    expect(res).toEqual({ status: 0, out: "kj harden: tests skipped: pytest collected no tests\nafter\n" });
  });

  it("exit 5 of any other tool refuses the push", () => {
    expect(push(tolerantTest("go test ./..."), { go: "exit 5" }).status).toBe(1);
  });

  it.each([["make test", { docker: true }], ["docker compose exec -T app phpunit", {}]])("%s: with docker down it is skipped with a notice", (cmd, opts) => {
    const tool = cmd.split(" ")[0];
    const res = push(tolerantTest(cmd, opts), { [tool]: "exit 1", docker: "exit 1" });
    expect(res).toEqual({ status: 0, out: "kj harden: tests skipped: docker is not running\nafter\n" });
  });

  it("with docker up the command runs and its failure refuses the push", () => {
    expect(push(tolerantTest("make test", { docker: true }), { make: "exit 2", docker: "exit 0" }).status).toBe(1);
  });

  it("a command with no plain tool name is left as it is", () => {
    expect(tolerantTest("CI=1 pytest")).toBe("CI=1 pytest");
  });
});

describe("hookTestCommands", () => {
  it("wraps docker only for make when a Makefile recipe runs in Docker", () => {
    write("Makefile", "test:\n\tdocker compose exec -T app vendor/bin/phpunit\n");
    expect(hookTestCommands(repo, { test: "make test" }).test).toContain("docker info");
    expect(hookTestCommands(repo, { test: "npm test" }).test).not.toContain("docker info");
  });

  it("wraps each root from its own dir and leaves the input untouched", () => {
    write("api/Makefile", "test:\n\tdocker compose run app pytest\n");
    const cmds = { roots: [{ dir: "api", test: "make test" }, { dir: "web" }] };
    const wrapped = hookTestCommands(repo, cmds);
    expect(wrapped.roots[0].test).toContain("docker info");
    expect(wrapped.roots[1]).toEqual({ dir: "web" });
    expect(cmds.roots[0].test).toBe("make test");
  });

  it("never wraps a pinned test", () => {
    expect(hookTestCommands(repo, { test: "pytest -x" }, { test: "pytest -x" })).toEqual({ test: "pytest -x" });
  });
});

describe("the pre-push kj harden renders", () => {
  const harden = async () => {
    const logger = { info() {}, warn() {}, error() {} };
    await hardenCommand({ projectDir: repo, config: false, ci: false, guidelines: false, json: true, logger });
    return fs.readFileSync(path.join(repo, ".karajan", "hooks", "pre-push"), "utf8");
  };

  it.each([
    ["python", { "pyproject.toml": "" }, "pytest"],
    ["php", { "composer.json": '{"require-dev":{"phpunit/phpunit":"*"}}' }, "vendor/bin/phpunit"],
    ["go", { "go.mod": "module x\n" }, "go"],
    ["npm", { "package.json": '{"scripts":{"test":"node t.js"}}' }, "npm"],
  ])("%s: skips with a notice when the tool is missing", async (_, files, tool) => {
    for (const [file, text] of Object.entries(files)) write(file, text);
    const hook = await harden();
    expect(hook).toContain(`if ! command -v ${tool} >/dev/null 2>&1; then echo 'kj harden: tests skipped: ${tool} not found'; else `);
    expect(hook).toContain("fi || { echo 'kj harden: tests failed'; exit 1; }");
  });

  it("a pinned test goes in as pinned", async () => {
    write("pyproject.toml");
    write(".karajan/kj.config.yml", "harden:\n  commands:\n    test: my-tests\n");
    expect(await harden()).toContain("\nmy-tests || { echo 'kj harden: tests failed'; exit 1; }");
  });
});
