import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand, resolveCmds, resolveHookCmds } from "../../src/commands/harden.js";
import { detectStackRoots } from "../../src/harden/stack-roots.js";
import { installHooks } from "../../src/harden/harden-engine.js";
import { checkSteps, judgeScript, leftOutNote } from "../../src/harden/check-only-script.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { verifiedSupervisorFiles } from "../../src/policy/supervisor-verify.js";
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
  const result = await hardenCommand({ projectDir: repo, profile: "standard", config: false, ci: false, guidelines: false, logger });
  return { result, lines: Object.values(logger).flatMap((fn) => fn.mock.calls.flat()).flatMap((line) => String(line).split("\n")) };
};
const sha = (text) => createHash("sha256").update(text).digest("hex");

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-format-hu6335-"));
  git("init", "-q", "-b", "main", "--template=");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("HU-6335: pre-commit checks without rewriting files", () => {
  it.each([
    [null, "npm run -s format:check"], ["pnpm-lock.yaml", "pnpm run -s format:check"],
    ["yarn.lock", "yarn run format:check"], ["bun.lock", "bun run format:check"],
  ])("prefers format:check with lockfile %s", async (lock, command) => {
    pkg({ format: "eslint --fix .", "format:check": "prettier --check ." });
    if (lock) write(lock, "");
    expect((await resolveCmds(repo)).format).toBe(command);
    await harden();
    expect(hook()).toContain(command);
    expect(hook()).not.toContain(`${command.replace("format:check", "format")} ||`);
  });

  it.each(["prettier --check .", "prettier -c src", "biome format .", "biome check src", "dprint check"])("runs the check-only format script %s", async (script) => {
    pkg({ format: script });
    expect((await resolveCmds(repo)).format).toBe("npm run -s format");
    await harden();
    expect(hook()).toContain("npm run -s format");
  });

  it.each([
    [null, "prettier --write .", "npx prettier --check ."],
    [null, 'prettier --write "src/**/*.{ts,astro}" public', 'npx prettier --check "src/**/*.{ts,astro}" public'],
    [null, "prettier . -w", "npx prettier . --check"],
    ["pnpm-lock.yaml", "prettier --write .", "pnpm exec prettier --check ."],
    ["yarn.lock", "prettier --write .", "yarn prettier --check ."],
    ["bun.lock", "prettier --write .", "bunx prettier --check ."],
  ])("converts only the prettier write flag (%s, %s)", async (lock, script, command) => {
    pkg({ format: script });
    if (lock) write(lock, "");
    expect((await resolveCmds(repo)).format).toBe(command);
    await harden();
    expect(hook()).toContain(command);
    expect(hook()).not.toContain("run -s format");
  });

  it.each([
    "eslint --fix .", "biome format --write .", "biome check --apply",
    "prettier --write . && eslint --fix .", "prettier --write $(git ls-files)",
    "node scripts/format.mjs", "npm run format:all",
  ])("omits unproven format script %s and recommends a check script once", async (script) => {
    pkg({ format: script });
    expect((await resolveCmds(repo)).format).toBeUndefined();
    const { lines } = await harden();
    expect(hook()).not.toContain("npm run -s format");
    const notes = lines.filter((line) => line.includes("format:check"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/prettier\s+--check/);
  });

  it("omits yarn prettier conversion when a script shadows the executable", async () => {
    write("yarn.lock", "");
    pkg({ format: "prettier --write .", prettier: "node scripts/prettier.mjs" });
    expect((await resolveCmds(repo)).format).toBeUndefined();
    const { lines } = await harden();
    expect(hook()).not.toContain("yarn prettier --check .");
    expect(lines.filter((line) => line.includes("format:check"))).toHaveLength(1);
  });

  it("omits a check-only format when preformat may write", async () => {
    pkg({ format: "prettier --check .", preformat: "node prepare.mjs" });
    expect((await resolveCmds(repo)).format).toBeUndefined();
    const { lines } = await harden();
    expect(hook()).not.toContain("npm run -s format");
    expect(lines.filter((line) => line.includes("format:check"))).toHaveLength(1);
  });

  it("leaves missing scripts silent", async () => {
    pkg({});
    const { lines } = await harden();
    expect(lines.filter((line) => line.includes("format:check"))).toEqual([]);
    expect((await resolveCmds(repo)).format).toBeUndefined();
  });

  it("honours a pinned format without a warning", async () => {
    pkg({ format: "node scripts/format.mjs" });
    write(".karajan/kj.config.yml", "harden:\n  commands:\n    format: custom-format\n");
    await approveTrust({ projectDir: repo, projectConfig: { harden: { commands: { format: "custom-format" } } } });
    expect((await resolveHookCmds(repo, detectStackRoots(repo))).format).toBe("custom-format");
    const { lines } = await harden();
    expect(hook()).toContain("custom-format");
    expect(lines.filter((line) => line.includes("format:check"))).toEqual([]);
  });

  it("uses the safe command from a nested monorepo stack root", async () => {
    write("pyproject.toml", "[project]\nname = 'MARKER_project'\n");
    pkg({ format: "prettier --write ." }, "web");
    const cmds = await resolveHookCmds(repo, detectStackRoots(repo));
    expect(cmds.roots).toContainEqual(expect.objectContaining({ dir: "web", format: "npx prettier --check ." }));
    await harden();
    expect(hook()).toContain("cd 'web'");
    expect(hook()).toContain("npx prettier --check .");
  });

  it("commits through the generated hook without changing another tracked file", async () => {
    pkg({ format: "prettier --write ." });
    write("untouched.txt", "MARKER_original\n");
    git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "add", ".");
    git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "chore: initial");
    git("checkout", "-qb", "fix/check");
    await harden();
    write("bin/prettier", '#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--write" ] && printf "MARKER_changed\\n" > untouched.txt; done\nexit 0\n');
    write("bin/npx", '#!/bin/sh\nexec "$@"\n');
    execFileSync("chmod", ["+x", join(repo, "bin/npx"), join(repo, "bin/prettier")]);
    write("change.txt", "MARKER_staged\n");
    git("add", "change.txt");
    const before = readFileSync(join(repo, "untouched.txt"));
    const commit = spawnSync("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "chore: check"], {
      cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${join(repo, "bin")}:${process.env.PATH}`, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    expect(commit.status, `${commit.stdout}\n${commit.stderr}`).toBe(0);
    expect(readFileSync(join(repo, "untouched.txt"))).toEqual(before);
  });

  it("regenerates a previously sealed writing hook and verifies the new seal", async () => {
    pkg({ format: "prettier --write ." });
    const old = await installHooks({ projectDir: repo, cmds: { format: "npm run -s format" } });
    const oldHook = hook();
    write(PROVENANCE_FILE, JSON.stringify({ kj_version: "5.62.1", generation: old.generation, files: [{ file: ".karajan/hooks/pre-commit", sha256: sha(oldHook) }] }));
    expect(verifiedSupervisorFiles({ projectDir: repo }).files.has(".karajan/hooks/pre-commit")).toBe(true);
    const { result } = await harden();
    const updated = hook();
    expect(updated).not.toBe(oldHook);
    expect(updated).toContain("npx prettier --check .");
    write(PROVENANCE_FILE, JSON.stringify({ kj_version: "9.9.9", generation: result.generation, files: [{ file: ".karajan/hooks/pre-commit", sha256: sha(updated) }] }));
    expect(verifiedSupervisorFiles({ projectDir: repo }).files.has(".karajan/hooks/pre-commit")).toBe(true);
  });
});

const markerPm = { run: (script) => `npm run -s ${script}`, exec: "npx" };

describe("HU-6335 check-only script interface", () => {
  it.each([
    ["prettier --check .", "checks"],
    ["biome format .", "checks"],
    ["prettier --write .", "prettier-write"],
    ["prettier --write . && eslint .", "unknown"],
    ["biome check --write .", "unknown"],
    ["MARKER_unknown .", "unknown"],
  ])("judges %s as %s", (script, verdict) => {
    expect(judgeScript(script)).toBe(verdict);
  });

  it("selects the safe format step", () => {
    expect(checkSteps({ format: "prettier --write ." }, markerPm)).toMatchObject({
      format: "npx prettier --check .",
    });
  });

  it("describes the omitted step and the check script to add", () => {
    expect(leftOutNote("format", "MARKER_web")).toContain('"format:check": "prettier --check ."');
    expect(leftOutNote("format", "MARKER_web")).toContain("MARKER_web");
  });
});
