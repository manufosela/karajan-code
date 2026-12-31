import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hardenCommand, resolveCmds, resolveHookCmds } from "../../src/commands/harden.js";
import { detectStackRoots } from "../../src/harden/stack-roots.js";
import { calledScripts, withoutPrinted } from "../../src/harden/called-scripts.js";
import { approveTrust } from "../../src/trust/store.js";

let repo;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const write = (file, value) => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), value);
};
const pkg = (scripts, dir = ".") => write(join(dir, "package.json"), JSON.stringify({ scripts }));
const hook = () => readFileSync(join(repo, ".karajan/hooks/pre-commit"), "utf8");
const harden = async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await hardenCommand({ projectDir: repo, profile: "standard", config: false, ci: false, guidelines: false, logger });
  return Object.values(logger).flatMap((fn) => fn.mock.calls.flat()).flatMap((line) => String(line).split("\n"));
};
const notes = (lines) => lines.filter((line) => line.includes("lint:check"));

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-lint-hu6341-"));
  git("init", "-q", "-b", "main", "--template=");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("HU-6341: lint hooks do not run fixing scripts", () => {
  it("identifies called scripts while ignoring printed text", () => { const scripts = { "lint:js": "eslint --fix ." }; expect(calledScripts("pnpm --filter web lint:js", scripts)).toEqual(["lint:js"]); expect(calledScripts(withoutPrinted("echo 'npm run lint:js' && eslint ."), scripts)).toEqual([]); });
  it.each([
    [null, "npm run -s lint:check"], ["pnpm-lock.yaml", "pnpm run -s lint:check"],
    ["yarn.lock", "yarn run lint:check"], ["bun.lock", "bun run lint:check"],
  ])("prefers lint:check with lockfile %s", async (lock, command) => {
    pkg({ lint: "anything --fix", "lint:check": "eslint ." });
    if (lock) write(lock, "");
    expect((await resolveCmds(repo)).lint).toBe(command);
    const lines = await harden();
    expect(hook()).toContain(command);
    expect(hook()).not.toContain(command.replace("lint:check", "lint") + " ||");
    expect(notes(lines)).toEqual([]);
  });

  it.each([
    [null, "eslint --fix .", "npx eslint ."],
    [null, 'stylelint --fix "src/**/*.css"', 'npx stylelint "src/**/*.css"'],
    [null, "biome check --write src", "npx biome check src"],
    [null, "oxlint --fix", "npx oxlint"],
    [null, "ruff check --fix .", "ruff check ."],
    ["pnpm-lock.yaml", "eslint --fix .", "pnpm exec eslint ."],
    ["yarn.lock", "eslint --fix .", "yarn eslint ."],
    ["bun.lock", "eslint --fix .", "bunx eslint ."],
  ])("removes a fixing flag with lockfile %s from %s", async (lock, script, command) => {
    pkg({ lint: script });
    if (lock) write(lock, "");
    expect((await resolveCmds(repo)).lint).toBe(command);
    const lines = await harden();
    expect(hook()).toContain(command);
    expect(notes(lines)).toEqual([]);
  });

  it.each([
    [{ lint: "eslint --fix --fix-type problem ." }], [{ lint: "xo --fix" }],
    [{ lint: "eslint --fix .", prelint: "node prepare.mjs" }],
    [{ lint: "eslint --fix .", postlint: "node finish.mjs" }],
    [{ lint: "tsc --noEmit && eslint --fix ." }],
    [{ lint: "echo fixing && eslint --fix ." }],
    [{ lint: "prettier --write . && eslint ." }],
    [{ lint: "turbo run lint -- --fix" }], [{ lint: "npx eslint --fix ." }],
    [{ lint: "npm run lint:js", "lint:js": "eslint --fix ." }],
    [{ lint: "npm run lint:all", "lint:all": "npm run lint:js", "lint:js": "eslint --fix ." }],
    [{ lint: "npm run lint:all", "lint:all": "npm run lint:js", "lint:js": "eslint .", "prelint:js": "eslint --fix ." }],
    [{ lint: "npm run lint:all", "lint:all": "npm run lint:js", "lint:js": "eslint .", "postlint:js": "eslint --fix ." }],
    [{ lint: "pnpm lint:js", "lint:js": "eslint --fix ." }],
    ...["pnpm --filter web lint:js", "pnpm -F web run lint:js", "pnpm -C packages/web lint:js", "npm run lint:js -w web", "npm -w web run lint:js", "npm --prefix web run lint:js", "yarn --cwd web lint:js", "bun --cwd web run lint:js"].map((lint) => [{ lint, "lint:js": "eslint --fix ." }]),
    [{ lint: "yarn lint:js", "lint:js": "eslint --fix ." }],
    [{ lint: "bun run lint:js", "lint:js": "eslint --fix ." }],
    [{ lint: "run-s lint:js", "lint:js": "eslint --fix ." }],
    [{ lint: "run-s lint:**", "lint:js:fix": "eslint --fix ." }],
    [{ lint: "npm run lint:js -- --fix", "lint:js": "eslint ." }],
    [{ lint: "run-s lint:*", "lint:js": "eslint --fix ." }],
    [{ lint: 'run-p "lint:*"', "lint:js": "eslint --fix ." }],
    [{ lint: "npm-run-all lint:**", "lint:js": "eslint --fix ." }],
    [{ lint: "prettier --write ." }],
    [{ lint: "eslint .", prelint: "eslint --fix ." }],
    [{ lint: "eslint .", postlint: "eslint --fix ." }],
  ])("omits unsafe lint scripts %j and reports them once", async (scripts) => {
    pkg(scripts);
    expect((await resolveCmds(repo)).lint).toBeUndefined();
    const lines = await harden();
    expect(hook()).not.toContain("npm run -s lint");
    expect(notes(lines)).toHaveLength(1);
    expect(notes(lines)[0]).toMatch(/fix/i);
    expect(notes(lines)[0]).toMatch(/package\.json/i);
  });

  it("keeps cyclic scripts without fixing flags and terminates", async () => {
    pkg({ lint: "npm run lint:all", "lint:all": "npm run lint" });
    expect((await resolveCmds(repo)).lint).toBe("npm run -s lint");
    const lines = await harden();
    expect(hook()).toContain("npm run -s lint");
    expect(notes(lines)).toEqual([]);
  });

  it.each([
    "eslint .", "tsc --noEmit && eslint .", "astro check", "turbo run lint", "node scripts/lint.mjs",
    "pnpm -w run lint:all", "npm run lint:all -w packages/a", "turbo run lint -w",
    "eslint --fix-dry-run .", "ruff check --no-fix .",
    "echo 'Run eslint --fix . to repair errors' && eslint .", "eslint . || printf 'try eslint --fix\\n'",
    "run-s lint:*", 'run-p "lint:*"', "npm-run-all lint:**",
  ])("keeps non-fixing lint script %s", async (script) => {
    pkg({ lint: script, "lint:all": "eslint .", "lint:js": "eslint ." });
    expect((await resolveCmds(repo)).lint).toBe("npm run -s lint");
    const lines = await harden();
    expect(hook()).toContain("npm run -s lint");
    expect(notes(lines)).toEqual([]);
  });

  it.each([
    [{ lint: "run-s lint:*:check", "lint:js:check": "eslint .", "lint:js:fix": "eslint --fix ." }],
    [{ lint: "run-s lint:*", "lint:js:fix": "eslint --fix ." }],
    [{ lint: "echo 'use npm run lint:fix' && eslint .", "lint:fix": "eslint --fix ." }],
  ])("keeps safe script references %j", async (scripts) => { pkg(scripts); expect((await resolveCmds(repo)).lint).toBe("npm run -s lint"); const lines = await harden(); expect(hook()).toContain("npm run -s lint"); expect(notes(lines)).toEqual([]); });

  it("reports an omitted nested lint step with its directory", async () => {
    write("pyproject.toml", "[project]\nname = 'MARKER_project'\n");
    pkg({ lint: "xo --fix" }, "MARKER_web");
    const cmds = await resolveHookCmds(repo, detectStackRoots(repo));
    expect(cmds.roots.find((root) => root.dir === "MARKER_web")?.lint).toBeUndefined();
    expect(cmds.roots.map((root) => root.dir)).toContain("MARKER_web");
    const lines = await harden();
    expect(hook()).not.toContain("npm run -s lint");
    expect(notes(lines)).toHaveLength(1);
    expect(notes(lines)[0]).toContain("MARKER_web");
  });

  it("reports both omitted format and lint steps", async () => {
    pkg({ format: "biome format --write .", lint: "xo --fix" });
    const lines = await harden();
    expect(lines.filter((line) => line.includes("format:check"))).toHaveLength(1);
    expect(notes(lines)).toHaveLength(1);
    expect(hook()).not.toContain("npm run -s format");
    expect(hook()).not.toContain("npm run -s lint");
  });

  it.each(["pin", "make"])("uses a %s override without a lint warning", async (kind) => {
    pkg({ lint: "xo --fix" });
    if (kind === "make") write("Makefile", "lint:\n\t@true\n");
    else {
      write(".karajan/kj.config.yml", "harden:\n  commands:\n    lint: MARKER_lint\n");
      await approveTrust({ projectDir: repo, projectConfig: { harden: { commands: { lint: "MARKER_lint" } } } });
    }
    const command = kind === "make" ? "make lint" : "MARKER_lint";
    expect((await resolveHookCmds(repo, detectStackRoots(repo))).lint).toBe(command);
    const lines = await harden();
    expect(hook()).toContain(command);
    expect(notes(lines)).toEqual([]);
  });

  it("omits yarn conversion when an eslint script shadows the executable", async () => {
    write("yarn.lock", "");
    pkg({ lint: "eslint --fix .", eslint: "node scripts/eslint.mjs" });
    expect((await resolveCmds(repo)).lint).toBeUndefined();
    const lines = await harden();
    expect(hook()).not.toContain("yarn eslint .");
    expect(notes(lines)).toHaveLength(1);
  });

  it("commits without changing a different tracked file", async () => {
    pkg({ lint: "eslint --fix ." });
    write("untouched.txt", "MARKER_original\n");
    git("add", ".");
    git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "chore: initial");
    git("checkout", "-qb", "fix/check");
    await harden();
    write("bin/eslint", '#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--fix" ] && printf "MARKER_changed\\n" > untouched.txt; done\nexit 0\n');
    write("bin/npx", '#!/bin/sh\nexec "$@"\n');
    execFileSync("chmod", ["+x", join(repo, "bin/npx"), join(repo, "bin/eslint")]);
    write("change.txt", "MARKER_staged\n");
    git("add", "change.txt");
    const before = readFileSync(join(repo, "untouched.txt"));
    const commit = spawnSync("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "chore: check"], {
      cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${join(repo, "bin")}:${process.env.PATH}`, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    expect(commit.status, `${commit.stdout}\n${commit.stderr}`).toBe(0);
    expect(readFileSync(join(repo, "untouched.txt"))).toEqual(before);
  });
});
