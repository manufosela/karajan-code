// HU-5241 (#5235): onlyReads says yes only when it can prove every part reads.
import { describe, it, expect } from "vitest";
import { onlyReads } from "../../src/harden/sentinel/sentinel-shell.mjs";

const YES = [
  'for f in a b; do grep -n x "$f"; done', 'for f in src/*.js; do\n  echo "== $f"\n  head -3 "$f"\ndone',
  "sed -n '$p' f", "sed -n 1,20p f", "cd /tmp/x && ls", 'grep "$f" f',"grep 'x$' f", 'cat ${f} "${1}" $2',
  "echo $(wc -l < f)", 'echo "n: $(cat f | wc -l)"', "for a in x y\ndo for b in z; do echo $a$b; done\ndone | wc -l",
  "cat a | tr a-z A-Z | cut -d: -f1", "dirname a/b && basename a/b && pwd", "grep x f 2>/dev/null || true",
  "grep x f &>/dev/null; ls 1>&2", "grep x f >/dev/null 2>&1", 'cat "a;b|c.txt" a#b',
];

// A write, or simply not on the list (ADR 0014): not listed is no.
const NO = [
  "", "printf %n", "printf '%s' a", "printf -v PATH .; ls", "test -f a", "test -v 'a[$(touch x)]'", "[ -f a ]", '[ "$o" "$v" ]', "realpath a", "readlink a", "date", "false",
  "sort f", "sort -o out in", "sort {-o,out} in", "uniq f", "uniq a b", "pushd /tmp", "popd", "cd", "cd && ls", "cd -", "cd a b", "cd $L", "cd $(pwd)", "cd -P /tmp",
  "sed -i s/a/b/ f", "sed -n 'w out' f", "sed -n 1p -i f", "sed 1p f", 'sed -n "$S" f', "sed -n 1p $f", "$CMD x", '"$CMD" x',
  "grep x > $OUT", "grep x f > out", "grep x f >> out", "grep x f &> out", "grep x f >& out", "grep x f >| out", "cat < $IN", "cat {PATH}>/dev/null; ls",
  // git runs what its config names (diff.external, textconv, fsmonitor): no form of it is proven.
  "git status", "git log --oneline -3 | head -2", "git show HEAD", "git diff", "git blame f", "cd /tmp/x && git status",
  "echo $(git status)", "for f in a; do git log $f; done", "git diff --output=x", "git checkout -- f", "git -c core.pager=sh log",
  "for f in a; do rm $f; done", "for f in a; do cat $f; done; rm a", "for f in $(rm x); do cat f; done", "for f in $(ls); do ls; done", "for f in $x; do ls; done",
  "for $x in a; do ls; done", "for F in a; do ls; done", '"for" f in a; do ls; done', "for PATH in .; do ls; done", "for RANDOM in 'a[$(touch x)]'; do ls; done", "for f in a; do ls",
  "while true; do pwd; done", "until true; do pwd; done", "if true; then ls; fi", "{ cat a; }", "(ls)", "(ls", "ls() { rm a; }; ls", "function ls { rm a; }",
  "echo $(touch x)", 'echo "$(touch x)"', "echo `touch x`", "echo `basename /a/b`", 'echo "`pwd`"', "echo ${x:-$(touch x)}", "cat <<E\nx\nE", "cat <<< x",
  "echo $@", 'echo "$*"', "echo $#", "echo $?", "echo ${#x}", "cat ${f%.js}", "echo ${x[0]}", "echo ${x:-y}", "echo ${x:=y}", 'grep "x$" f',
  "echo $((1))", "((x=1))", "echo $[x=1]", "cat <(touch x)", "cat >(tee x)", "x=1", "n=$(wc -l < f); echo $n", "PATH=. ls", "PATH=.; ls", "X=1 rm a", '"X=1" a',
  'r""m f', "r\\m f", "eval ls", "exec ls", "env ls", "builtin cd x", "time ls", "command cat a", "find . -delete", "awk 1 f", "ls | xargs rm", "ls | tee out",
  "node -e 1", "npm test", "ls & rm a", "ls\nrm a", "# nothing\nls", "ls # x", "echo 'a' # '\nrm b", "ls \\\n-la", "cat a \\\n; rm b", 'cat "unclosed', "./cat f", "! rm a",
  "sort -ro out in", "sort --output=out in", "sort --compress-program=sh in", 'sort "$O" in', "uniq - out", "uniq $X", "printf -v x %s y",
  "printf '%n' 'a[$(touch x)]'", "SECONDS='a[$(touch x)]'", "X=$(touch y)", "if rm a; then ls; fi", "time rm a", "command -p rm a", "date -s x",
];

describe("onlyReads", () => {
  it.each(YES)("proven to only read: %j", (cmd) => expect(onlyReads(cmd)).toBe(true));
  it.each(NO)("not proven: %j", (cmd) => expect(onlyReads(cmd)).toBe(false));
});
