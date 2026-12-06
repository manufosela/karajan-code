// HU-5430: an interpreter fed a writing script through stdin (heredoc, here-string or pipe,
// with `-` or no script arg) is blocked like `-c`/`-e`; read-only open() calls pass; shell
// heredocs keep judging each line as a shell command.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { declareTestIdentity } from "./_test-identity.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";

pinSentinelLanguage("en");

let dir, pre, idEnv;
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const bash = (command) => spawnSync("node", [pre], {
  input: JSON.stringify({ session_id: "s1", tool_name: "Bash", tool_input: { command } }),
  encoding: "utf8", cwd: dir, env: { ...process.env, ...idEnv },
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-bw-stdin-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "errors.py"), "x = 1\n");
  execSync("git init -q -b main && git add -A && git commit -q -m init", { cwd: dir, env: { ...process.env, ...gitEnv } });
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), ".karajan/harness/\n.claude/\n");
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  pre = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("bash-write guard: interpreter stdin scripts and open() modes (HU-5430)", () => {
  it("denies every interpreter fed a writing script via heredoc (with `-` or no script arg)", () => {
    const cmds = [
      "python3 - <<'EOF'\nfrom pathlib import Path\np = Path('src/errors.py')\np.write_text(p.read_text().replace('1', '2'))\nEOF",
      "python <<EOF\nopen('src/errors.py', 'w').write('x = 2')\nEOF", "python3 - <<-EOF\n\topen('src/errors.py', 'a').write('y = 2')\n\tEOF",
      "node <<'EOF'\nrequire('node:fs').writeFileSync('src/a.js', 'MARKER_HU5430')\nEOF", "node - <<\"EOF\"\nrequire('node:fs').appendFileSync('src/a.js', 'MARKER_HU5430')\nEOF",
      "deno <<'EOF'\nDeno.writeFileSync('src/a.ts', new Uint8Array())\nEOF", "deno - <<'EOF'\nDeno.mkdirSync('src/dir')\nEOF",
      "bun <<'EOF'\nrequire('node:fs').writeFileSync('src/a.ts', 'MARKER_HU5430')\nEOF", "bun - <<'EOF'\nrequire('node:fs').unlinkSync('src/errors.py')\nEOF",
      "ruby <<'EOF'\nFile.open('src/errors.py', 'w') {}\nEOF", "ruby - <<'EOF'\nFile.rename('src/errors.py', 'src/b.py')\nEOF",
      "perl <<'EOF'\nunlink('src/errors.py');\nEOF", "perl - <<'EOF'\ntruncate('src/errors.py', 0);\nEOF",
      "php <<'EOF'\n<?php copy('/tmp/a', 'src/errors.py');\nEOF", "php - <<'EOF'\n<?php unlink('src/errors.py');\nEOF",
    ];
    for (const cmd of cmds) { const r = bash(cmd); expect(r.status, cmd).toBe(2); expect(r.stderr, cmd).toContain("Edit/Write"); }
  });

  it("denies interpreters fed a writing script via here-string or pipe, unless a script arg is given", () => {
    const denied = [
      "python3 <<< \"open('src/errors.py', 'w').write('x')\"", "python3 - <<< \"from pathlib import Path; Path('src/errors.py').write_text('x')\"",
      "node <<< \"require('node:fs').writeFileSync('src/a.js', 'x')\"", "node - <<< \"require('node:fs').appendFileSync('src/a.js', 'x')\"",
      "deno <<< \"Deno.writeFileSync('src/a.ts', new Uint8Array())\"", "bun - <<< \"require('node:fs').writeFileSync('src/a.ts', 'x')\"",
      "ruby <<< \"File.open('src/errors.py', 'w') {}\"", "perl - <<< \"unlink('src/errors.py')\"", "php <<< \"<?php unlink('src/errors.py');\"",
      "echo \"open('src/errors.py', 'w').write('x')\" | python3", "printf '%s\\n' \"from pathlib import Path; Path('src/errors.py').write_text('x')\" | python3 -",
      "echo \"require('node:fs').writeFileSync('src/a.js', 'x')\" | node", "printf '%s\\n' \"require('node:fs').appendFileSync('src/a.js', 'x')\" | node -",
      "echo \"Deno.writeFileSync('src/a.ts', new Uint8Array())\" | deno", "echo \"require('node:fs').writeFileSync('src/a.ts', 'x')\" | bun -",
      "echo \"File.open('src/errors.py', 'w') {}\" | ruby", "echo \"unlink('src/errors.py')\" | perl -", "echo \"<?php unlink('src/errors.py');\" | php",
    ];
    for (const cmd of denied) { const r = bash(cmd); expect(r.status, cmd).toBe(2); expect(r.stderr, cmd).toContain("Edit/Write"); }
    const allowed = [
      "python3 script.py <<'EOF'\nopen('src/errors.py', 'w')\nEOF", "python3 script.py <<< \"open('src/errors.py', 'w')\"",
      "echo \"open('src/errors.py', 'w')\" | python3 script.py", "echo \"write_text\" | python3 -c \"import sys; print(len(sys.stdin.read()))\"",
    ];
    for (const cmd of allowed) expect(bash(cmd).status, cmd).toBe(0);
  });

  it("counts open() with write/append modes and every write API for both inline and stdin scripts", () => {
    const cmds = [
      "python3 -c \"open('src/errors.py', 'w')\"", "python3 -c \"open('src/errors.py', 'wb')\"", "python3 -c \"open('src/errors.py', 'a')\"",
      "python3 -c \"open('src/errors.py', 'x')\"", "python3 -c \"open('src/errors.py', 'r+')\"", "python3 -c \"open('src/errors.py', mode='w')\"",
      "node -e \"require('node:fs').openSync('src/errors.py', 'a')\"", "python3 - <<'EOF'\nopen('src/errors.py', 'w')\nEOF",
      "python3 - <<'EOF'\nopen('src/errors.py', 'a')\nEOF", "python3 - <<'EOF'\nopen('src/errors.py', 'x')\nEOF", "python3 - <<'EOF'\nopen('src/errors.py', 'r+')\nEOF",
      "python3 -c \"from pathlib import Path; Path('src/errors.py').write_text('x')\"", "node -e \"require('node:fs').writeFile('src/a.js', 'x', function () {})\"",
      "node -e \"require('node:fs').appendFile('src/a.js', 'x', function () {})\"", "python3 -c \"import shutil; shutil.copy('src/errors.py', 'src/b.py')\"",
      "python3 -c \"import os; os.rename('src/errors.py', 'src/b.py')\"", "python3 -c \"import os; os.unlink('src/errors.py')\"",
      "python3 -c \"import os; os.mkdir('src/sub')\"", "python3 -c \"import os; os.truncate('src/errors.py', 0)\"", "python3 -c \"import os; os.symlink('/tmp/a', 'src/link')\"",
      "python3 <<'EOF'\nimport shutil\nshutil.copy('src/errors.py', 'src/b.py')\nEOF", "python3 <<'EOF'\nimport os\nos.symlink('/tmp/a', 'src/link')\nEOF",
    ];
    for (const cmd of cmds) { const r = bash(cmd); expect(r.status, cmd).toBe(2); expect(r.stderr, cmd).toContain("Edit/Write"); }
  });

  it("allows inline and stdin scripts that only read files, including read-only open()", () => {
    const cmds = [
      "python3 -c \"import json; print(json.load(open('src/data.json')))\"", "python3 -c \"print(open('src/raw.txt', 'r').read())\"",
      "python3 -c \"print(open('src/raw.txt', 'rb').read())\"", "python3 -c \"print(open('src/raw.txt', mode='r').read())\"",
      "node -e \"require('node:fs').openSync('src/raw.txt', 'r')\"", "node -e \"console.log(require('node:fs').readFileSync('src/raw.txt', 'utf8'))\"",
      "ruby -e \"puts File.open('src/raw.txt', 'r').read\"", "python3 <<'EOF'\nimport json\nprint(json.load(open('src/data.json')))\nEOF",
      "python3 - <<'EOF'\nwith open('src/raw.txt', 'r') as f:\n    print(f.read())\nEOF", "python3 <<< \"import json; print(json.load(open('src/data.json')))\"",
      "echo \"import json; print(json.load(open('src/data.json')))\" | python3 -", "node <<'EOF'\nconsole.log(require('node:fs').readFileSync('src/raw.txt', 'utf8'))\nEOF",
      "node <<< \"require('node:fs').openSync('src/raw.txt', 'r')\"", "echo \"console.log(require('node:fs').readFileSync('src/raw.txt', 'utf8'))\" | node",
    ];
    for (const cmd of cmds) expect(bash(cmd).status, cmd).toBe(0);
  });

  it("keeps judging each line of a sh/bash/zsh/dash heredoc as a shell command", () => {
    const denied = ["sh <<'EOF'\necho x > src/a.py\nEOF", "bash <<'EOF'\ntouch src/a.py\nEOF", "zsh <<'EOF'\ncp /tmp/x src/errors.py\nEOF", "dash <<'EOF'\nsed -i 's/1/2/' src/errors.py\nEOF"];
    for (const cmd of denied) { const r = bash(cmd); expect(r.status, cmd).toBe(2); expect(r.stderr, cmd).toContain("Edit/Write"); }
    const allowed = ["sh <<'EOF'\ncat src/errors.py\nEOF", "bash <<'EOF'\necho write_text > /tmp/ok.txt\nEOF", "zsh <<'EOF'\ngrep x src/errors.py\nEOF", "dash <<'EOF'\necho unlink\nEOF"];
    for (const cmd of allowed) expect(bash(cmd).status, cmd).toBe(0);
  });
});
