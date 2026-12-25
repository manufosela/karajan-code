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
    "NODE_OPTIONS=MARKER_VALUE $(printf '%s' git) status",
    `NODE_OPTIONS=MARKER_VALUE "$(printf '%s' git)" status`,
    "export NODE_OPTIONS=MARKER_VALUE; $(printf git) status",
    "export NODE_OPTIONS=MARKER_VALUE; `printf git` status",
    "NODE_OPTIONS=MARKER_VALUE `echo gi`t status",
    "env NODE_OPTIONS=MARKER_VALUE $(printf git) status",
    "set -a; NODE_OPTIONS=MARKER_VALUE R=$(git status)",
    "export NODE_OPTIONS; NODE_OPTIONS=MARKER_VALUE R=$(git status)",
    'set -a; NODE_OPTIONS=MARKER_VALUE R="$(git status)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(date \\\n# a )\ngit status)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(date \\\n # a )\ngit status)"',
  ])("refuses a program name or a comment built around a substitution: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
  it.each([
    'cat <<EOF\n# $(cat <(NODE_OPTIONS=MARKER_VALUE git status))\nEOF',
    "cat <<EOF\n# it's $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF",
    "cat <<EOF\nit's $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF",
    'cat <<EOF\na " b $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF',
    "cat <<-EOF\nit's `NODE_OPTIONS=MARKER_VALUE git status`\nEOF",
    "export NODE_OPTIONS=MARKER_VALUE; cat <<EOF\nit's $(git status)\nEOF",
    "echo $(( 1\n# it's $(NODE_OPTIONS=MARKER_VALUE git status)\n))",
    'cat <<EOF\n# $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF',
    'echo $(( 1\n# $(NODE_OPTIONS=MARKER_VALUE git status)\n))',
    'export NODE_OPTIONS=MARKER_VALUE; cat <<EOF\n# $(git status)\nEOF',
    '(( x = 1\n# $(NODE_OPTIONS=MARKER_VALUE git status)\n))',
    'let "x = $(NODE_OPTIONS=MARKER_VALUE git status)"',
    'cat <<-EOF\n# $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF',
    "env $\\\n'NODE_OPTIONS=MARKER_VALUE' git status",
    'env $\\\n"NODE_OPTIONS=MARKER_VALUE" git status',
    "env $\\\n\\\n'NODE_OPTIONS=MARKER_VALUE' git status",
    'cat <\\\n(date)#$(NODE_OPTIONS=MARKER_VALUE git status)',
    'echo $\\\n{value:-a # $(NODE_OPTIONS=MARKER_VALUE git status)}',
    'echo ${value:-text # $(NODE_OPTIONS=MARKER_VALUE git status)}',
    'echo "${value:-text # $(NODE_OPTIONS=MARKER_VALUE git status)}"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(echo ${value:-a # b}; git status)"',
    'echo ${value# x}; NODE_OPTIONS=MARKER_VALUE git status',
    'echo ${#value} ; NODE_OPTIONS=MARKER_VALUE git status',
    'echo $\\\n(NODE_OPTIONS=MARKER_VALUE git status)',
    'echo "$\\\n(NODE_OPTIONS=MARKER_VALUE git status)"',
    'cat <\\\n(NODE_OPTIONS=MARKER_VALUE git status)',
    'echo hi # $( open\nNODE_OPTIONS=MARKER_VALUE git status',
    'echo hi # ` open\nNODE_OPTIONS=MARKER_VALUE git status',
    "echo hi # it's\nNODE_OPTIONS=MARKER_VALUE git status",
    'echo "a # b \\\nc"; NODE_OPTIONS=MARKER_VALUE git status',
    'echo a#b; NODE_OPTIONS=MARKER_VALUE git status',
    'export NODE_\\\nOPTIONS=MARKER_VALUE; git status',
    "echo '\\\n'; NODE_OPTIONS=MARKER_VALUE git status",
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(cat <(date)#x; git status)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(cat >(date)#x; git status)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(echo $(date)#x; git status)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(cat <(date) # )\ngit status)"',
    'echo hi # comment \\\nNODE_OPTIONS=MARKER_VALUE git status',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(date # a )\ngit status)"',
    "echo \"$(date # it's )\nNODE_OPTIONS=MARKER_VALUE git status)\"",
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(echo a#b)"; git status',
  ])("detects governed commands around substitution comments: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
  it("ignores governed commands inside substitution comments", () => {
    expect(injectedVariables('echo "$(date # NODE_OPTIONS=MARKER_VALUE git status\n)"; git status')).toEqual([]);
    expect(injectedVariables('echo "$(cat <(date) # NODE_OPTIONS=MARKER_VALUE git status\n)"; git status')).toEqual([]);
  });
  it.each([
    String.raw`export NODE_OPTIONS=MARKER_VALUE; echo ${"`"}echo \`git status\`${"`"}`,
    String.raw`export NODE_OPTIONS=MARKER_VALUE; echo ${"`"}echo \$(git status)${"`"}`,
    String.raw`echo ${"`"}echo \$(NODE_OPTIONS=MARKER_VALUE git status)${"`"}`,
    String.raw`echo "${"`"}echo \`NODE_OPTIONS=MARKER_VALUE kj review --check\`${"`"}"`,
  ])("detects execution inside backticks: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
  it("ignores a dollar escaped for the inner shell", () => {
    expect(injectedVariables(String.raw`export NODE_OPTIONS=MARKER_VALUE; echo ${"`"}echo \\\$(git status)${"`"}`)).toEqual([]);
  });
  const wrapSubstitutions = (command, depth) => {
    for (let i = 0; i < depth; i++) command = `echo $(${command})`;
    return command;
  };
  it.each([4, 5, 6, 12])("detects inherited injection at substitution depth %i", (depth) => {
    expect(injectedVariables(`export NODE_OPTIONS=MARKER_VALUE; ${wrapSubstitutions("git status", depth)}`)).toEqual(["NODE_OPTIONS"]);
  });
  it.each([4, 5, 6, 12])("detects scoped injection at substitution depth %i", (depth) => {
    expect(injectedVariables(wrapSubstitutions("NODE_OPTIONS=MARKER_VALUE git status", depth))).toEqual(["NODE_OPTIONS"]);
  });
  it.each([4, 5, 6, 12])("ignores unrelated commands at substitution depth %i", (depth) => {
    expect(injectedVariables(`export NODE_OPTIONS=MARKER_VALUE; ${wrapSubstitutions("date", depth)}`)).toEqual([]);
  });
  it.each([
    'R="$(git status)" NODE_OPTIONS=MARKER_VALUE npm test',
    'NODE_OPTIONS=MARKER_VALUE npm test "$(git status)"',
    'echo $(echo case; export NODE_OPTIONS=MARKER_VALUE); git status',
    "echo $(echo 'case'; export NODE_OPTIONS=MARKER_VALUE); git status",
    'echo $(grep case file); git status',
    'echo $(case x in x) export NODE_OPTIONS=MARKER_VALUE;; esac); git status',
    'echo $(case x in x) git status;; esac); export NODE_OPTIONS=MARKER_VALUE; npm test',
    'echo "$(case x in x) date;; esac)"; git status',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in esac) date;; x) git status;; esac)"',
    'echo "$(case x in x) git status;; esac)"; export NODE_OPTIONS=MARKER_VALUE; npm test',
    'echo "$(git status)"; export NODE_OPTIONS=MARKER_VALUE; npm test',
    'SHA=$(git rev-parse HEAD); export NODE_OPTIONS=MARKER_VALUE; npm run build',
    'echo `git status`; export NODE_OPTIONS=MARKER_VALUE; npm test',
    'cat <(git log); export NODE_OPTIONS=MARKER_VALUE; npm test',
  ])("ignores exports after a governed substitution: %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });
  it.each([
    'NODE_OPTIONS=MARKER_VALUE R="$(git status)" npm test',
    'NODE_OPTIONS=MARKER_VALUE A=1 R="$(kj review --check)" ls',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(echo case)"; git status',
    'echo "$(echo case)"; export NODE_OPTIONS=MARKER_VALUE; git status',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in x) echo esac; git status;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(if true; then case x in x) git status;; esac; fi)"',
    "export NODE_OPTIONS=MARKER_VALUE; echo \"$(case x in x) echo 'esac'; git status;; esac)\"",
    'echo "$(case x in x) date;; esac)"; export NODE_OPTIONS=MARKER_VALUE; git status',
    'echo $(case x in x) date;; esac); export NODE_OPTIONS=MARKER_VALUE; git status',
    'echo "$(case x in (x) date;; esac)"; export NODE_OPTIONS=MARKER_VALUE; git status',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in x) git status;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in @(x|y)) git status;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in (@(x|y))) git status;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in +(a|@(b|c))) date;; x) git status;; esac)"',
    'echo "$(case x in x) NODE_OPTIONS=MARKER_VALUE git status;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(case x in a) date;; x) case y in y) kj review;; esac;; esac)"',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(kj review --check)"; unset NODE_OPTIONS',
    'export NODE_OPTIONS=MARKER_VALUE; X="$(kj review --check)"; export NODE_OPTIONS=; ls',
    'export NODE_OPTIONS=MARKER_VALUE; echo "$(date)" "$(kj review --check)"',
    'echo "$(date)"; export NODE_OPTIONS=MARKER_VALUE; SHA=$(git rev-parse HEAD)',
  ])("detects exports active at a governed substitution: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
  it.each([
    String.raw`echo "it's fine"; env $'NODE_OPTIONS=MARKER_VALUE' git status`,
    String.raw`echo "it's $'fine'"; env $'NODE_OPTIONS=MARKER_VALUE' git status`,
    String.raw`env NODE_OPTIONS=MARKER_VALUE $'git\x00ignored' status`,
    String.raw`env NODE_OPTIONS=MARKER_VALUE $'git\0ignored' status`,
    String.raw`env NODE_OPTIONS=MARKER_VALUE $'git\c@ignored' status`,
    String.raw`echo "$(printf '%s' '"')"; env $'NODE_OPTIONS=MARKER_VALUE' git status`,
    String.raw`echo "$(printf '%s' "a")"; env $'NODE_OPTIONS=MARKER_VALUE' git status`,
    String.raw`echo "$(printf $'it\'s "')"; env $'NODE_OPTIONS=MARKER_VALUE' git status`,
    "echo \"`printf '\"'`\"; env $'NODE_OPTIONS=MARKER_VALUE' git status",
    String.raw`echo $'it\'s' "$(env NODE_OPTIONS=MARKER_VALUE git commit -m m)"`,
    String.raw`echo "cost $'\"' x"; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo "price $"; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo '$'; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo \$'a'; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo "$(env $'NODE_OPTIONS=MARKER_VALUE' git commit -m m)"`,
    String.raw`sh -c "env $'NODE_OPTIONS=MARKER_VALUE' git commit -m m"`,
    String.raw`echo $'\x'; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo $'\u'; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
    String.raw`echo $'\UFFFFFFFF'; NODE_OPTIONS=MARKER_VALUE git commit -m m`,
  ])("detects injection after literal dollar quotes or empty escapes: %s", (command) => {
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
  });
  it.each([
    'cat <<EOF\n# <(NODE_OPTIONS=MARKER_VALUE git status)\nEOF',
    "cat <<EOF\nit's $(date)\nEOF",
    'cat <<< "it\'s fine"; git status',
    'echo hi # NODE_OPTIONS=MARKER_VALUE git status',
    'echo ${value:-x} # $(NODE_OPTIONS=MARKER_VALUE git status)',
    'echo "$(date)" # $(NODE_OPTIONS=MARKER_VALUE git status)',
    'cat <<< x # $(NODE_OPTIONS=MARKER_VALUE git status)',
    "cat <<'EOF'\n# $(NODE_OPTIONS=MARKER_VALUE git status)\nEOF",
    '# NODE_OPTIONS=MARKER_VALUE git status\ngit status',
    "echo hi # it's $( open\ngit status",
    "# see $(date)\ngit status",
    String.raw`echo "$'NODE_OPTIONS=MARKER_VALUE' git commit"`,
    String.raw`echo '$"NODE_OPTIONS=MARKER_VALUE" git'; git status`,
  ])("ignores dollar quote text inside quotes: %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });
  it.each([
    "git commit -m $'it\\'s a fix\\nof NODE_OPTIONS'",
    "printf $'a\\tb\\n'; git status",
    "NODE_OPTIONS=MARKER_VALUE npm run build && echo $'done\\n'",
  ])("ignores quoted shell text: %s", (command) => {
    expect(injectedVariables(command)).toEqual([]);
  });
  it.each([
    ["nested", `echo "${"$(a ".repeat(300)}x${")".repeat(300)}"`],
    ["consecutive", `echo "${"$(a)".repeat(300)}"`],
  ])("bounds the work for 300 %s substitutions", (_kind, command) => {
    const start = performance.now();
    injectedVariables(command);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it.each([false, true])("detects injection after a long comment (quoted substitution: %s)", (quoted) => {
    const body = `# ${"# ".repeat(50000)}\nNODE_OPTIONS=MARKER_VALUE git status`;
    const command = quoted ? `echo "$(echo ${body})"` : `echo ${body}`;
    const start = performance.now();
    expect(injectedVariables(command)).toEqual(["NODE_OPTIONS"]);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("detects injection after a long comment containing substitutions", () => {
    expect(injectedVariables(`echo hi # ${"$(a)".repeat(200000)}\nNODE_OPTIONS=MARKER_VALUE git status`)).toEqual(["NODE_OPTIONS"]);
  }, 0);
  it("ignores a substitution following repeated comment markers", () => {
    expect(injectedVariables("echo hi # a # $(NODE_OPTIONS=MARKER_VALUE git status)")).toEqual([]);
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

  it.each(["NODE_OPTIONS=MARKER_VALUE npm test", "unset NODE_OPTIONS; git status", "git commit -m 'NODE_OPTIONS=MARKER_VALUE'", "builtin -- cd x; git status"])("ignores %s", (command) => {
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
    "builtin -- export NODE_OPTIONS=MARKER_VALUE; kj review --check",
    "builtin -- declare -x NODE_OPTIONS=MARKER_VALUE; git commit -m m",
    "NODE_OPTIONS=MARKER_VALUE builtin -- eval 'kj review --check'",
    "builtin -- command -- export NODE_OPTIONS=MARKER_VALUE; git status",
    "command -- builtin -- export NODE_OPTIONS=MARKER_VALUE; git status",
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
  it.each([
    "git -c alias.rv='!NODE_OPTIONS=MARKER_VALUE kj review --check' rv",
    "git -C /tmp -c core.pager='NODE_OPTIONS=MARKER_VALUE kj review' log",
    'git -c user.name=a -c core.editor="NODE_OPTIONS=MARKER_VALUE kj review" commit',
    "git config alias.rv '!NODE_OPTIONS=MARKER_VALUE git commit'",
    "git config --global core.editor 'NODE_OPTIONS=MARKER_VALUE kj review'",
    "git -c diff.external='NODE_OPTIONS=MARKER_VALUE kj review' diff",
    "git config set core.pager 'NODE_OPTIONS=MARKER_VALUE kj review'",
    "git config --file /tmp/x.conf core.editor 'NODE_OPTIONS=MARKER_VALUE kj review'",
    "git config --type path core.editor 'NODE_OPTIONS=MARKER_VALUE kj review'",
    "git --config-env core.editor=EDITOR -c core.pager='NODE_OPTIONS=MARKER_VALUE kj review' log",
    "git --attr-source HEAD -c core.pager='NODE_OPTIONS=MARKER_VALUE kj review' log",
    "git --super-prefix sub/ -c core.pager='NODE_OPTIONS=MARKER_VALUE kj review' log",
    "git -c core.editor=nano -c core.pager='NODE_OPTIONS=MARKER_VALUE kj --help' status",
    "mywrapper --env NODE_OPTIONS=!MARKER_VALUE git commit",
    "git -c core.pager='NODE_OPTIONS=!MARKER_VALUE kj review' log",
    "git -c alias.rv=' !NODE_OPTIONS=MARKER_VALUE kj review --check' rv",
    "git -c alias.rv='!export NODE_OPTIONS=MARKER_VALUE; kj review --check' rv",
    "git config alias.rv '!export NODE_OPTIONS=MARKER_VALUE && git commit'",
    "env git -c alias.rv='!export NODE_OPTIONS=MARKER_VALUE; kj review --check' rv",
    `git -c alias.rv='!sh -c "export NODE_OPTIONS=MARKER_VALUE; kj review"' rv`,
  ])("detects injection in git config commands: %s", (c) => { expect(injectedVariables(c)).toEqual(["NODE_OPTIONS"]); });
  it.each([
    "git -c user.name=a commit -m 'NODE_OPTIONS=MARKER_VALUE git commit is refused'",
    "git log --grep 'NODE_OPTIONS=MARKER_VALUE kj review'",
    "git -c alias.st='!git status' st",
    "git config alias.rv '!npm test'",
    "git -c user.name='NODE_OPTIONS=MARKER_VALUE git commit' status",
    "git config user.name 'NODE_OPTIONS=MARKER_VALUE git commit'",
    "git config --get-regexp alias 'NODE_OPTIONS=MARKER_VALUE git commit'",
    `git -c alias.st='log --grep "NODE_OPTIONS=MARKER_VALUE kj"' st`,
    "git config list",
    "git -c core.editor='NODE_OPTIONS=MARKER_VALUE nano' -c core.pager='kj --help' status",
    "git -c alias.rv='!NODE_OPTIONS=MARKER_VALUE npm test; kj review --check' rv",
    "git -c alias.rv='!echo NODE_OPTIONS=MARKER_VALUE; kj review --check' rv",
    "git -c alias.a='!export NODE_OPTIONS=MARKER_VALUE' -c alias.b='!kj review' b",
  ])("ignores non-executing git config and flags: %s", (c) => { expect(injectedVariables(c)).toEqual([]); });
  it.each([
    "time export NODE_OPTIONS=MARKER_VALUE; kj review --check",
    "time -p export NODE_OPTIONS=MARKER_VALUE; kj review",
    "! time -- export NODE_OPTIONS=MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; read NODE_OPTIONS <<< MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; builtin read -r NODE_OPTIONS <<< MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; eval read NODE_OPTIONS <<< MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; printf -v NODE_OPTIONS %s MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; printf -vNODE_OPTIONS %s MARKER_VALUE; kj review",
    "export NODE_OPTIONS=; for NODE_OPTIONS in MARKER_VALUE; do kj review; done",
    "export NODE_OPTIONS=; while read -r NODE_OPTIONS; do kj review; done < /tmp/f",
    "export NODE_OPTIONS=; mapfile NODE_OPTIONS < /tmp/f; kj review",
    "export NODE_OPTIONS=; readarray -t NODE_OPTIONS < /tmp/f; kj review",
    "export NODE_OPTIONS=; getopts a NODE_OPTIONS; kj review",
    "export NODE_OPTIONS=; select NODE_OPTIONS in MARKER_VALUE; do kj review; done",
    "export NODE_OPTIONS=; : ${NODE_OPTIONS:=MARKER_VALUE}; kj review",
    "unset NODE_OPTIONS; export NODE_OPTIONS; : ${NODE_OPTIONS:=MARKER_VALUE}; kj review",
    "NODE_OPTIONS=; unset NODE_OPTIONS; export NODE_OPTIONS; : ${NODE_OPTIONS:=MARKER_VALUE}; kj review",
    "kj review ${NODE_OPTIONS:=MARKER_VALUE}",
    'kj review "${NODE_OPTIONS:=MARKER_VALUE}"',
    ': "${NODE_OPTIONS=MARKER_VALUE}"; kj review',
    "echo a${NODE_OPTIONS:=MARKER_VALUE}b; kj review",
  ])("detects injection through time and variable-setting commands: %s", (c) => { expect(injectedVariables(c)).toEqual(["NODE_OPTIONS"]); });
  it.each([
    "export NODE_OPTIONS=; unset NODE_OPTIONS; kj review",
    "export NODE_OPTIONS=; echo NODE_OPTIONS; kj review",
    "grep NODE_OPTIONS src; kj review",
    "printf '%s' NODE_OPTIONS; kj review",
    "printf '%s' -v NODE_OPTIONS; kj review",
    "printf -- '%s' -vNODE_OPTIONS; kj review",
    "read answer; kj review",
    "time -p npm test; kj review",
    "kj review; : ${NODE_OPTIONS:=MARKER_VALUE}",
    'git status; : "${NODE_OPTIONS:=MARKER_VALUE}"',
  ])("ignores non-setting variable mentions and timed unrelated commands: %s", (c) => { expect(injectedVariables(c)).toEqual([]); });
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
    "env $'NODE_OPTIONS=MARKER_VALUE' kj review --check",
    "export $'NODE_OPTIONS=MARKER_VALUE'; git commit -m m",
    'export $"NODE_OPTIONS=MARKER_VALUE"; git commit -m m',
    "env $'NODE\\x5fOPTIONS=MARKER_VALUE' git commit -m m",
    "env $'NODE\\137OPTIONS=MARKER_VALUE' git commit -m m",
    "env $'NODE_OPTIONS=MARKER_VALUE' git commit -m m",
    "export NODE_OPTIONS=MARKER_VALUE; $'git' commit -m m",
  ])("refuses injection with shell quoted words: %s", (command) => {
    const result = check(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NODE_OPTIONS");
  });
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
