import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { INJECTED_VARIABLES, injectedVariables } from "../../src/harden/sentinel/sentinel-shell.mjs";
import { placeGuardCopies } from "./_guard-copies.js";

const variables = ["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV"];
const splitAndOptionCommands = [
  "env -S '-i NODE_OPTIONS=--require=/tmp/preload.cjs' kj review",
  "env --split-string='-i NODE_OPTIONS=MARKER_VALUE' kj",
  "env -S 'NODE_OPTIONS=MARKER_VALUE\\_kj'",
  "env -u -S 'FOO=1 git' NODE_OPTIONS=MARKER_VALUE kj",
  "env -C git NODE_OPTIONS=MARKER_VALUE kj",
];

describe("Sentinel injection detection exports", () => {
  it.each([
    ["nested", `echo "${"$(a ".repeat(300)}x${")".repeat(300)}"`],
    ["consecutive", `echo "${"$(a)".repeat(300)}"`],
  ])("bounds the work for 300 %s substitutions", (_kind, command) => {
    const start = performance.now();
    injectedVariables(command);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("exports the variables that can load code before the commit check", () => {
    expect(INJECTED_VARIABLES).toEqual(new Set(variables));
  });

  it.each(variables)("identifies %s in a governed command", (variable) => {
    expect(injectedVariables(`env ${variable}=MARKER_VALUE git commit`)).toEqual([variable]);
  });

  it.each(splitAndOptionCommands)("detects injection in env arguments: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });

  it("returns each injected name once in encounter order", () => {
    expect(injectedVariables("export NODE_OPTIONS=MARKER_ONE NODE_PATH=MARKER_TWO; NODE_OPTIONS=MARKER_THREE kj review --check"))
      .toEqual(["NODE_OPTIONS", "NODE_PATH"]);
  });

  it("does not carry a child shell's exports into the parent shell", () => {
    expect(injectedVariables("bash -c 'export NODE_OPTIONS=--trace-warnings'; git status")).toEqual([]);
  });

  it("detects an exported variable used by git in the same child shell", () => {
    expect(injectedVariables("bash -c 'export NODE_OPTIONS=MARKER_VALUE; git commit'")).toEqual(["NODE_OPTIONS"]);
  });

  it("carries exports from eval into the caller's shell", () => {
    expect(injectedVariables("eval 'export NODE_OPTIONS=MARKER_VALUE'; git commit")).toEqual(["NODE_OPTIONS"]);
  });

  it.each(["NODE_OPTIONS=MARKER_VALUE npm test", "unset NODE_OPTIONS; git status", "git commit -m 'NODE_OPTIONS=MARKER_VALUE'"])("ignores %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });

  it.each([
    "NODE_OPTIONS=--max-old-space-size=4096 npm run build && git commit -m fix",
    "NODE_OPTIONS=MARKER_VALUE command -v git",
  ])("does not treat a scoped assignment as injection: %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });

  it.each([
    "exec -a NODE_OPTIONS=MARKER_VALUE git status",
    "exec -ca NODE_OPTIONS=MARKER_VALUE git status",
    "docker run -e NODE_OPTIONS=MARKER_VALUE img npm test",
    "mywrapper 'NODE_OPTIONS=MARKER_VALUE npm run build; git status'",
    "git commit -m 'fix: NODE_OPTIONS=MARKER_VALUE git commit is refused'",
    "echo 'NODE_OPTIONS=MARKER_VALUE git commit'",
    `sh -c 'echo "NODE_OPTIONS=MARKER_VALUE git commit"'`,
    "grep -r 'NODE_OPTIONS=MARKER_VALUE git' docs",
    "gh pr comment 1 --body 'NODE_OPTIONS=MARKER_VALUE git commit'",
  ])("ignores assignment text outside governed execution: %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });

  it.each([
    "NODE_OPTIONS=MARKER_VALUE command git commit",
    "NODE_OPTIONS=MARKER_VALUE command -p git commit",
    "sh -c 'NODE_OPTIONS=MARKER_VALUE git commit'",
    "bash -c 'NODE_OPTIONS=MARKER_VALUE git commit'",
    "eval 'NODE_OPTIONS=MARKER_VALUE git commit'",
    "NODE_OPTIONS=MARKER_VALUE exec git commit",
    "NODE_OPTIONS=MARKER_VALUE sudo git commit",
    "NODE_OPTIONS=MARKER_VALUE nohup git commit",
    "NODE_OPTIONS=MARKER_VALUE time git commit",
    "NODE_OPTIONS=MARKER_VALUE xargs git commit",
    "NODE_OPTIONS=MARKER_VALUE timeout 5 git commit",
    "commit_it() { git commit; }; NODE_OPTIONS=MARKER_VALUE commit_it",
    "if true; then NODE_OPTIONS=MARKER_VALUE git commit; fi",
    "for x in one; do NODE_OPTIONS=MARKER_VALUE git commit; done",
    "! NODE_OPTIONS=MARKER_VALUE git commit",
    "NODE_OPTIONS+=MARKER_VALUE git commit",
    "NODE_OPTIONS=MARKER_VALUE \\\ngit commit",
    "NODE_OPTIONS=MARKER_VALUE $(which git) commit",
  ])("detects injection through shell execution: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
});
let dir, pre;
const check = (command, lang = "en") => spawnSync(process.execPath, [pre], {
  cwd: dir, encoding: "utf8", env: { ...process.env, LANG: `${lang}_US.UTF-8`, LANGUAGE: lang },
  input: JSON.stringify({ session_id: "s1", tool_name: "Bash", tool_input: { command }, cwd: dir }),
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-clean-env-sentinel-"));
  execFileSync("git", ["init", "-q", "-b", "fix/HU-5943-test"], { cwd: dir });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  pre = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("Sentinel rejects environment injection into git and kj", () => {
  it.each([
    "printf '%s\\n' '$(NODE_OPTIONS=MARKER_VALUE git status)'",
    'echo "\\$(NODE_OPTIONS=MARKER_VALUE git status)"',
    "git log --grep '$(NODE_OPTIONS=MARKER_VALUE kj review)'",
    "cat notes.md --label 'use $(NODE_OPTIONS=MARKER_VALUE git commit)'",
  ])("allows literal substitution text: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it.each([
    `sh -c 'echo "$(NODE_OPTIONS=MARKER_VALUE git commit -m m)"'`,
    `echo "it's $(NODE_OPTIONS=MARKER_VALUE git commit -m m)"`,
    `echo "$(printf ')'; NODE_OPTIONS=MARKER_VALUE kj review --check)"`,
    `echo '$(date)' "$(NODE_OPTIONS=MARKER_VALUE git commit -m m)"`,
  ])("refuses executable substitution: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });
  it.each([
    "export NODE_OPTIONS=MARKER_VALUE; bash <<< 'git commit -m m'",
    "NODE_OPTIONS=MARKER_VALUE bash <<'EOF'\ngit commit -m m\nEOF",
    "export NODE_OPTIONS=MARKER_VALUE; echo 'git commit -m m' | sh",
    "export NODE_OPTIONS=MARKER_VALUE; printf 'kj review --check' | bash -s",
    "read NODE_OPTIONS <<< x; export NODE_OPTIONS; git commit -m m",
    "NODE_OPTIONS=; read NODE_OPTIONS <<< x; export NODE_OPTIONS; git commit -m m",
    "printf -v NODE_OPTIONS x; export NODE_OPTIONS; git commit -m m",
    "for NODE_OPTIONS in x; do export NODE_OPTIONS; git commit -m m; done",
    "declare -x NODE_OPTIONS; git commit -m m",
  ])("refuses injection through shell input or exported names: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it.each([
    "NODE_OPTIONS=MARKER_VALUE bash scripts/build.sh",
    "NODE_OPTIONS=MARKER_VALUE bash scripts/build.sh && git status",
    "export NODE_OPTIONS=MARKER_VALUE; echo hello | sh",
    "export PATH; git status",
    "export -n NODE_OPTIONS; git status",
    "NODE_OPTIONS=; export NODE_OPTIONS; git status",
    "echo 'git status' | sh",
  ])("allows unrelated shell input or exports: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it.each([
    "eval -- 'NODE_OPTIONS=MARKER_VALUE kj review --check'",
    "eval -- 'export NODE_OPTIONS=MARKER_VALUE'; git commit -m m",
    "exec -a git env NODE_OPTIONS=MARKER_VALUE kj review --check",
    "exec -a kj env NODE_OPTIONS=MARKER_VALUE git commit -m m",
    "mywrapper --env NODE_OPTIONS=MARKER_VALUE git commit -m m",
    "docker run -e NODE_OPTIONS=MARKER_VALUE img kj review --check",
    "busybox sh -c 'NODE_OPTIONS=MARKER_VALUE git commit -m m'",
    "find . -exec sh -c 'NODE_OPTIONS=MARKER_VALUE kj review' \\;",
    "mywrapper 'cd x && NODE_OPTIONS=MARKER_VALUE git commit -m m'",
    "NODE_OPTIONS=MARKER_VALUE builtin eval 'kj review --check'",
    "NODE_OPTIONS=MARKER_VALUE builtin command git commit -m m",
    "builtin export NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "builtin declare -x NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "NODE_OPTIONS=MARKER_VALUE setpriv --reset-env git commit -m m",
    "NODE_OPTIONS=MARKER_VALUE busybox sh -c 'git commit -m m'",
    'NODE_OPTIONS=MARKER_VALUE script -qc "git commit -m m" /dev/null',
    "NODE_OPTIONS=MARKER_VALUE find . -maxdepth 0 -exec /usr/bin/git commit -m m \\;",
    "NODE_OPTIONS=MARKER_VALUE mywrapper ./node_modules/.bin/kj review --check",
    'echo() { "$@"; }; NODE_OPTIONS=MARKER_VALUE echo git commit -m m',
  ])("refuses injection through an unknown program: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    if (command.includes("NODE_OPTIONS")) expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it.each([
    "docker run -e NODE_OPTIONS=MARKER_VALUE img npm test",
    "mywrapper 'NODE_OPTIONS=MARKER_VALUE npm run build; git status'",
    "echo 'NODE_OPTIONS=MARKER_VALUE git commit'",
    "grep -r 'NODE_OPTIONS=MARKER_VALUE git' docs",
    'echo "$(NODE_OPTIONS=MARKER_VALUE npm run build)"; git status',
    'echo "$(export NODE_OPTIONS=MARKER_VALUE; npm run build)"; git status',
    "command -v export; git status",
    "NODE_OPTIONS=MARKER_VALUE npm run build",
    "NODE_OPTIONS=MARKER_VALUE npx vitest run tests/git",
    "NODE_OPTIONS=MARKER_VALUE node scripts/kj-report.mjs",
    "NODE_OPTIONS=MARKER_VALUE npm run git-hooks",
    "NODE_OPTIONS=MARKER_VALUE npm run build -- --message=git",
    "NODE_OPTIONS=MARKER_VALUE npm run build && git status",
    "NODE_OPTIONS=MARKER_VALUE printf '%s\\n' git",
    "NODE_OPTIONS=MARKER_VALUE echo git status",
    "NODE_OPTIONS=MARKER_VALUE grep git package.json",
    "export NODE_OPTIONS=MARKER_VALUE; echo kj",
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(date) git"',
    'echo "$(git status)"',
  ])("allows unrelated commands with a scoped assignment: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it.each([
    'echo "$(NODE_OPTIONS=MARKER_VALUE kj review --check)"',
    'echo "`NODE_OPTIONS=MARKER_VALUE kj review --check`"',
    'X="$(export NODE_OPTIONS=MARKER_VALUE; git commit -m m)"',
    "cat <(NODE_OPTIONS=MARKER_VALUE git commit -m m)",
    'echo "$(echo "$(NODE_OPTIONS=MARKER_VALUE git commit -m m)")"',
    'npm test "$(env NODE_OPTIONS=MARKER_VALUE git commit -m m)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(kj review --check)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(printf \')\'; kj review --check)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "`kj review --check`"',
    'export NODE_OPTIONS=MARKER_VALUE; X="$(git commit -m m)"',
    'export NODE_OPTIONS=MARKER_VALUE; X="$(git commit -m m)" npm test',
    "export NODE_OPTIONS=MARKER_VALUE; cat <(git commit -m m)",
    'export NODE_OPTIONS=MARKER_VALUE; echo x > "$(kj review --check)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "a $(cat "$(git commit -m m)")"',
  ])("refuses injection in command substitutions: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it.each([
    ["NODE_OPTIONS=MARKER_VALUE > /dev/null kj review --check", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE >/dev/null git commit -m m", "NODE_OPTIONS"],
    ["> /dev/null NODE_OPTIONS=MARKER_VALUE git commit -m m", "NODE_OPTIONS"],
    ["2>/dev/null NODE_OPTIONS=MARKER_VALUE git commit -m m", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE 2>&1 git commit -m m", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE &>/dev/null git commit -m m", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE < /dev/null git commit -m m", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE <<< y git commit -m m", "NODE_OPTIONS"],
    ["NODE_OPTIONS=MARKER_VALUE >| /tmp/o git commit -m m", "NODE_OPTIONS"],
    ["env NODE_OPTIONS=MARKER_VALUE 2>/dev/null git commit -m m", "NODE_OPTIONS"],
    ["env 2>/dev/null LD_PRELOAD=MARKER_VALUE git commit -m m", "LD_PRELOAD"],
    ["sh 2>/dev/null -c 'NODE_OPTIONS=MARKER_VALUE git commit -m m'", "NODE_OPTIONS"],
  ])("refuses injection with redirection: %s", (command, variable) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(variable);
  });

  it.each([
    "NODE_OPTIONS=MARKER_VALUE >> /tmp/log npm test",
    "NODE_OPTIONS=MARKER_VALUE npm test > /tmp/git",
    "NODE_OPTIONS=MARKER_VALUE npm test > /dev/null; git status",
    'echo "NODE_OPTIONS=MARKER_VALUE > git"',
  ])("allows unrelated redirection: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it.each([
    "export NODE_OPTIONS=MARKER_VALUE; NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=; git commit -m 'fix: x'",
    "NODE_OPTIONS= && git commit -m 'fix: x'",
  ])("allows opening assignments that leave the variable empty: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it.each([
    "export NODE_OPTIONS=MARKER_VALUE && NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE || NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE | NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE & NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; (NODE_OPTIONS=); git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; clear_it() { NODE_OPTIONS=; }; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; 'NODE_OPTIONS='; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; readonly NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; true; NODE_OPTIONS=; git commit -m 'fix: x'",
    "export NODE_OPTIONS=MARKER_VALUE; NODE_OPTIONS+=; git commit -m 'fix: x'",
  ])("refuses an emptying outside the opening plain assignments: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it.each(splitAndOptionCommands)("refuses injection in env arguments: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it("refuses an injected standalone staged review and names the variable", () => {
    const result = check("NODE_OPTIONS=MARKER_VALUE kj review --staged");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it.each([
    "command export NODE_OPTIONS=MARKER_VALUE; kj review --check",
    "command -p export NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "builtin command export NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "command declare -x NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "NODE_OPTIONS=MARKER_VALUE command git commit",
    "NODE_OPTIONS=MARKER_VALUE command -p git commit",
  ])("refuses an injected command builtin: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });

  it("allows a scoped build assignment before a commit", () => {
    expect(check("NODE_OPTIONS=--max-old-space-size=4096 npm run build && git commit -m fix").status).toBe(0);
  });
  it.each(variables)("refuses %s for both commands and names it", (variable) => {
    for (const command of [`${variable}=MARKER_VALUE git commit -m 'fix: x'`, `env ${variable}=MARKER_VALUE kj review --check`]) {
      const result = check(command);
      expect(result.status, command).toBe(2);
      expect(result.stderr, command).toContain(variable);
    }
  });

  it.each([
    ["export NODE_OPTIONS=MARKER_VALUE; git commit -m 'fix: x'", "NODE_OPTIONS"],
    ["declare -x NODE_PATH='MARKER_VALUE'; kj review --check", "NODE_PATH"],
    ["cd . && LD_PRELOAD=MARKER_VALUE git push", "LD_PRELOAD"],
    ["env -S 'NODE_OPTIONS=MARKER_VALUE kj review --check'", "NODE_OPTIONS"],
    ["env 'NODE_OPTIONS=MARKER_VALUE' git commit -m 'fix: x'", "NODE_OPTIONS"],
    ["NODE_OPTIONS='MARKER_VALUE with spaces' git commit -m 'fix: x'", "NODE_OPTIONS"],
  ])("refuses %s", (command, variable) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(variable);
  });

  it.each(["en", "es"])("names the variable in %s without an escape", (lang) => {
    const result = check("NODE_OPTIONS=MARKER_VALUE git commit -m 'fix: x'", lang);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
    expect(result.stderr).not.toMatch(/--no-verify/);
  });

  it.each([
    "NODE_OPTIONS=--max-old-space-size=4096 npm run build",
    "grep NODE_OPTIONS file.txt",
    "git commit -m 'docs: mention NODE_OPTIONS'",
    "unset NODE_OPTIONS; git commit -m 'fix: x'",
    "NODE_OPTIONS= git commit -m 'fix: x'",
  ])("allows ordinary use: %s", (command) => {
    expect(check(command).status).toBe(0);
  });

  it("does not add a refusal when a PR body names the variable", () => {
    const baseline = check("gh pr create --title 'fix: x' --body 'ordinary text'");
    const result = check("gh pr create --title 'fix: x' --body 'NODE_OPTIONS=MARKER_VALUE git commit'");
    expect(result.status).toBe(baseline.status);
    expect(result.stderr).toBe(baseline.stderr);
  });
});
