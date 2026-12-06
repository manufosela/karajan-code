// HU-5430: an interpreter's stdin script by unit, read as the hook reads a command: each segment with what the line feeds it.
import { describe, it, expect } from "vitest";
import { shellWrites, stdinScripts } from "../../src/harden/sentinel/sentinel-bash-write.mjs";
import { shellSegments } from "../../src/harden/sentinel/sentinel-shell.mjs";

const writes = (cmd) => shellSegments(cmd).flatMap((words) => shellWrites(words, stdinScripts(cmd)));

describe("an interpreter's stdin script (stdinScripts, shellWrites)", () => {
  it("reads what each command is fed: its own heredoc body and delimiter, a glued here-string, a pipe from a literal producer only", () => {
    expect(writes("cat <<A; python3 <<B\nopen('f', 'w')\nA\nopen('f', 'w')\nB")).toEqual(["$(python3)"]);
    expect(writes("python3 <<A; cat <<B\nprint(1)\nA\nopen('f', 'w')\nB")).toEqual([]);
    expect([writes("python3 << 'EOF'\nimport os; os.unlink('f')\nEOF"), writes("ruby <<<\"File.open('f', 'a')\"")]).toEqual([["$(python3)"], ["$(ruby)"]]);
    expect([writes("cat <<'EOF' | python3\nopen('f', 'w')\nEOF"), writes("cat <<< \"open('f', 'w')\" | node -")]).toEqual([["$(python3)"], ["$(node)"]]);
    for (const cmd of ["cat src/rewrite.py | python3", "sed -n 1p src/open_files.py | python3 -", "jq --arg mode append . d.json | node"]) expect(writes(cmd), cmd).toEqual([]);
  });

  it("counts an open() not surely read-only, inline or on stdin, and every Perl open (open(FH) takes its mode from $FH)", () => {
    for (const script of ["open(p, m)", "open(p, 'w' if a else 'r')", "Path(p).open(m)", "Path(p).open(m, encoding='utf-8')", "os.open(p, 577)", "open(str(p), 'w')", "open('f'"]) {
      expect([...writes(`python3 <<< "${script}"`), ...shellWrites(["python3", "-c", script])], script).toEqual(["$(python3)", "$(python3)"]);
    }
    for (const script of ["open(FH, '>', 'f')", "open(FH, '<', 'f')", "open(FH)"]) expect(writes(`perl <<<"${script}"`), script).toEqual(["$(perl)"]);
    expect([...writes("python3 <<< 'json.load(open(p))'"), ...shellWrites(["node", "-e", "fs.openSync(p, 'r')"])]).toEqual([]);
  });

  it("counts an open that runs a command (os.popen, any xopen, Ruby open('|cmd')) and still passes a whole-name read open()", () => {
    expect([shellWrites(["python3", "-c", "import os; os.popen('touch src/new.py').read()"]), writes("python3 <<< \"fopen('f')\"")]).toEqual([["$(python3)"], ["$(python3)"]]);
    expect([writes("ruby <<<\"open('|touch src/new.py')\""), shellWrites(["ruby", "-e", "open(\"|touch src/new.py\").read"])]).toEqual([["$(ruby)"], ["$(ruby)"]]);
    expect([writes("python3 <<< \"json.load(open('x.json'))\""), shellWrites(["python3", "-c", "json.load(io.open('x.json'))"])]).toEqual([[], []]);
  });

  it("judges the stdin script unless the first argument is the script (a script file, the inline flag): an option or subcommand never hides it", () => {
    expect(writes("node --require ./x.js <<'EOF'\nrequire('node:fs').writeFileSync('src/a.js', 'x')\nEOF")).toEqual(["$(node)"]);
    const fed = (c) => writes(`${c} <<'EOF'\nopen('src/errors.py', 'w')\nEOF`);
    expect(["python3 -W x a.py", "node -r ./x.js", "node --require=./x.js", "deno run -", "php -c php.ini", "python3 a.py", "node -e 1", "php -r 1"].map(fed))
      .toEqual([["$(python3)"], ["$(node)"], ["$(node)"], ["$(deno)"], ["$(php)"], [], [], []]);
  });
});
