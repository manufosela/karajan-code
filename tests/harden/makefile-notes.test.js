// HU-5083 (#5068): kj harden reports a docker call in a hook's make target that needs a TTY, and
// names the target a PHP step needs when the Makefile runs its tools in Docker.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand } from "../../src/commands/harden.js";
import { makefileNotes } from "../../src/harden/makefile-targets.js";

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-notes-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (file, text = "") => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const DOCKER = "lint:\n\tdocker compose exec app composer lint\n\nanalyse:\n\tdocker compose exec -T app composer analyse\n";

describe("a git hook has no TTY", () => {
  const warnings = (recipe) => {
    put("Makefile", `lint:\n${recipe}\nother:\n\tdocker compose exec app sh\n`);
    return makefileNotes(dir, { lint: "make lint" }, "go");
  };

  it.each([
    ["\tdocker compose exec app composer lint", "add -T to `docker compose exec`"],
    ["\t@docker-compose exec -u www app composer lint -T", "add -T to `docker-compose exec`"],
    ["\tdocker compose exec -T app a && docker compose exec app b", "add -T to `docker compose exec`"],
    ["\tdocker compose exec \\\n\t  app composer lint", "add -T to `docker compose exec`"],
    ["# note\n\n\tdocker exec -it app composer lint", "remove -t from `docker exec`"],
    ["\tdocker exec -iu root --tty app composer lint", "remove -t from `docker exec`"],
  ])("warns for %j", (recipe, fix) => {
    expect(warnings(recipe)).toEqual([`a git hook has no TTY: ${fix} in the lint target`]);
  });

  it.each([
    "\tdocker compose exec -T app composer lint",
    "\tdocker compose exec -u www --no-TTY app composer lint",
    "\tdocker compose exec -iu www -T app composer lint",
    "\tdocker exec -i -uTom app grep -t x",
    "\t# docker compose exec app composer lint",
    "\t@echo run docker compose exec app composer lint",
  ])("says nothing for %j", (recipe) => {
    expect(warnings(recipe)).toEqual([]);
  });

  it("sees the TTY call behind Make variables (HU-5141)", () => {
    put("Makefile", "DC = docker compose\nDCE = ${DC} exec app\n\nlint:\n\t${DCE} composer run lint\n");
    expect(makefileNotes(dir, { lint: "make lint" }, "go")).toEqual(["a git hook has no TTY: add -T to `docker compose exec` in the lint target"]);
    put("Makefile", "DC = docker compose\nDCE = ${DC} exec -T app\n\nlint:\n\t${DCE} composer run lint\n");
    expect(makefileNotes(dir, { lint: "make lint" }, "go")).toEqual([]);
  });

  it("reads a pinned command from the top Makefile and a root's own from its dir", () => {
    put("Makefile", "lint:\n\tdocker compose exec app a\n");
    put("api/Makefile", "test:\n\tdocker exec -t app b\n");
    const cmds = { lint: "make lint", roots: [{ dir: "api", language: "go", test: "make test" }] };
    expect(makefileNotes(dir, cmds)).toEqual([
      "a git hook has no TTY: add -T to `docker compose exec` in the lint target",
      "a git hook has no TTY: remove -t from `docker exec` in the test target",
    ]);
  });
});

describe("a PHP project whose Makefile runs its tools in Docker", () => {
  const missing = (cmds, language = "php") => makefileNotes(dir, cmds, language).filter((n) => n.includes("does not run on the host"));

  it("names the target to add for each step with no command", () => {
    put("Makefile", "shell:\n\tdocker compose run app sh\n");
    expect(missing({}).map((n) => /the (\w+) step .*add a `([\w-]+)` target/.exec(n).slice(1))).toEqual([
      ["lint", "lint"], ["format", "format-check"], ["test", "test"],
    ]);
  });

  it("a suite CI runs per PR is not a missing step, and other languages get no note", () => {
    put("Makefile", DOCKER);
    expect(missing({ lint: "make lint", testSkippedByCi: true })).toEqual([expect.stringContaining("`format-check`")]);
    expect(missing({}, "go")).toEqual([]);
  });

  it("says it per stack root, naming the root", () => {
    put("api/Makefile", DOCKER);
    const notes = missing({ test: "make test", roots: [{ dir: "api", language: "php", lint: "make lint" }] }, null);
    expect(notes).toEqual([expect.stringMatching(/^api: .*`format-check`/)]);
  });

  it("kj harden says both", async () => {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    put("composer.json", "{}");
    put("Makefile", DOCKER);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await hardenCommand({ projectDir: dir, ci: false, config: false, guidelines: false, dryRun: true, logger });
    const said = logger.warn.mock.calls.flat().join("\n");
    expect(said).toContain("add -T to `docker compose exec` in the lint target");
    expect(said).not.toContain("in the analyse target");
    expect(said).toContain("add a `format-check` target");
  });
});
