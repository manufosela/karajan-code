// HU-5608: `go test -json` for Go modules: which tests to run, and what each one did. Nothing runs here; HU-6250: the only file read is the Go source
// a trace names, inside the tested module.
import { closeSync, constants, fstatSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { openPlainFile } from "../utils/plain-dir.js";

const TEST_FUNC = /^func\s+(Test\w*)\s*\(\s*(?:\w+\s+)?\*\s*testing\.T\s*\)/gm;
const GO_RUNS = /^Test(?![a-z])/; // `go test` ignores Testfoo
// One left-to-right pass: whichever comment or literal opens first swallows the delimiters inside it. HU-6250: one that never closes takes what is left
// of its line or of the file, so the pass takes linear time on any text.
const NOT_CODE = new RegExp([
  /\/\*[\s\S]*?(?:\*\/|$)/, // block comment
  /\/\/[^\n]*/, // line comment
  /`[^`]*`?/, // raw string
  /"[^"\\\n]*(?:\\.[^"\\\n]*)*"?/, // interpreted string
  /'[^'\\\n]*(?:\\.[^'\\\n]*)*'?/, // rune
].map((part) => part.source).join("|"), "g");
const codeOnly = (code) => code.replaceAll(NOT_CODE, (skipped) => skipped.replaceAll(/[^\n]/g, "")); // newlines stay, for `^`
const testNames = (code) => [...codeOnly(code).matchAll(TEST_FUNC)].map(([, name]) => name).filter((name) => GO_RUNS.test(name));

// go/build's known GOOS and GOARCH: a `_<one>_test.go` name (`_<os>_<arch>` ends the same way) is built only there.
const PLATFORMS = ("aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris wasip1 windows zos " +
  "386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm").split(" ");
const PLATFORM_FILE = new RegExp(String.raw`_(?:${PLATFORMS.join("|")})_test\.go$`);
const BUILD_LINE = /^\s*\/\/(?:go:build|\s*\+build)\s/;

/** Whether the name or the lines before the `package` clause limit when the file is built. */
function isConstrained(file, code) {
  const clause = codeOnly(code).split("\n").findIndex((line) => /^\s*package\s/.test(line));
  const lines = code.split("\n");
  const header = clause < 0 ? lines : lines.slice(0, clause);
  return PLATFORM_FILE.test(file) || header.some((line) => BUILD_LINE.test(line));
}

// The go tool skips a file whose own name starts with "." or "_"; a directory given explicitly still runs its tests.
const isIgnored = (file) => /^[._]/.test(basename(file));

function readTestFile(file, code) {
  return { file, dir: dirname(file), names: testNames(code), constrained: isConstrained(file, code), ignored: isIgnored(file) };
}

/** `go test` filtered to the files' test functions, `tests` giving each file's package and names; else null.
 * Limit: nested modules (another go.mod below the root) are not handled. */
export function goRunner(has, source, files) {
  if (!files.every((f) => f.endsWith("_test.go")) || !has("go.mod")) return null;
  const module = /^module\s+"?([^\s"]+)/m.exec(source("go.mod"))?.[1];
  const found = files.map((file) => readTestFile(file, source(file)));
  if (!module) return null;
  const wanted = [...new Set(found.flatMap((t) => t.names))];
  const run = wanted.length ? `^(${wanted.join("|")})$` : "^$"; // HU-6250: a file with no Test function is named as not run; none has one: a pattern no test matches
  const dirs = [...new Set(found.map((t) => (t.dir === "." ? "." : `./${t.dir}`)))];
  const tests = Object.fromEntries(found.map(({ file, dir, names, constrained, ignored }) => [file, { pkg: dir === "." ? module : `${module}/${dir}`, names, ...(constrained && { constrained }), ...(ignored && { ignored }) }]));
  return { name: "go", command: "go", args: ["test", "-json", "-count=1", "-run", run, ...dirs], tests };
}

function parsed(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null; // compile errors come as plain text among the events
  }
}
const RESULTS = new Set(["pass", "fail", "skip"]);
// HU-6250: a package whose test binary did not build, or whose setup failed (an import that does not resolve): a build that failed,
// never a file go left unrun. go 1.24 tells a setup failure in an event; before, it is a line of text among the events.
const NOT_BUILT = /\[(?:build|setup) failed\]/;
const SETUP_FAILED = /^FAIL\t(\S+) \[setup failed\]\s*$/;
// HU-6250: how the output tells a test binary that died: the Go runtime's words at the start of a line (a panic, a fatal error, or the `PC=` line it
// prints for a signal it dies of, as an abort or a crash in C code, which for a Windows exception holds the address alone), or the whole line go test
// prints for one a signal killed. Inside a line, the words of a panic or a fatal error may follow what a TestMain left open or be its own ("... without
// panic: ..."): there only a crash's trace after them tells, however many lines come between, as a panic's message may have many (before go 1.23 the
// runtime does not indent them). A test's own death is told on the test, so one told outside every test is a TestMain's (before or after m.Run) or an init's.
const DIED = /^(?:panic: |fatal error: |PC=0x[\da-f]+(?: m=\d+ sigcode=|\n?$))/;
// os.ProcessState's words for a process a signal ended, as go test prints them: the name Go gives the signal on Linux or macOS (`signal <n>` for one
// with no name), then ` (core dumped)` when the system dumped its core. Nothing else: a TestMain that prints "signal: cleanup complete" is no signal.
// Limit: after a line the TestMain left open they read as its own words about a child it stopped ("server stopped: signal: killed"), and nothing in the
// events tells one from the other, so they count only on a line of their own.
const SIGNALS = ["hangup", "interrupt", "quit", "illegal instruction", "trace/breakpoint trap", "trace/BPT trap", "aborted", "abort trap", "EMT trap",
  "bus error", "floating point exception", "killed", "user defined signal 1", "user defined signal 2", "segmentation fault", "broken pipe",
  "alarm clock", "terminated", "stack fault", "CPU time limit exceeded", "cputime limit exceeded", "file size limit exceeded",
  "filesize limit exceeded", "virtual timer expired", "profiling timer expired", "I/O possible", "power failure", "bad system call", String.raw`signal \d+`];
const KILLED = new RegExp(String.raw`^signal: (?:${SIGNALS.join("|")})(?: \(core dumped\))?\n?$`);
const RUNTIME_WORDS = /(?:panic|fatal error): /;
const DEADLOCK = "fatal error: all goroutines are asleep - deadlock!";
const BROKE = /^(?:goroutine \d+ (?:\w+=\S+ )*\[running\b|runtime stack:)/;
const BLANK = /^\s*$/;
const STACK_PRINTER = /^runtime\/(?:debug\.Stack|pprof\.writeGoroutineStacks)\(/;
// The panics the runtime raises itself (as of go 1.25), at a line of any kind: every other is a call to `panic`, which Go lets no file rename.
const RAISED = /panic: (?:runtime error: |interface conversion: |runtime: |makechan: |assignment to entry in nil map|close of (?:nil|closed) channel|send on closed channel)/;
const CHAINED = /(?:^\tpanic: |\[recovered\b)/; // the runtime's words for a panic that broke while another one was being handled: it prints both
const STACK_CALL = /\bStack\((?:\w+(?:\[:\])?, \w+\)|\s*$)/; // runtime.Stack under any import, with arguments on that line that raise nothing themselves
const FRAME_LINE = /^\t(.+\.go):(\d+)/;
const SOURCE_LIMIT = 1024 * 1024; // bytes
/** A regular file's text, read up to the size it has once opened; throws for anything else (a FIFO, a device) and over SOURCE_LIMIT. */
function sourceText(file) {
  const fd = openPlainFile(file, constants.O_RDONLY);
  try {
    const { size } = fstatSync(fd);
    if (size > SOURCE_LIMIT) throw new RangeError(`${file} has ${size} bytes, over the ${SOURCE_LIMIT} kj reads of a source`);
    const bytes = Buffer.alloc(size);
    return bytes.toString("utf8", 0, readSync(fd, bytes));
  } finally { closeSync(fd); }
}
/** The code of the line a trace's frame names, its comments and literals out; "" when kj cannot tell it: no Go file, one that is missing (-trimpath names
 * no path of the disk) or that leads out of the tested module once its links are resolved, or one sourceText does not read. */
function codeAt(place, root) {
  const [, path, number] = FRAME_LINE.exec(place) ?? [];
  if (!path) return "";
  try {
    const file = realpathSync(resolve(root, path));
    const inside = relative(realpathSync(root), file);
    if (isAbsolute(inside) || inside.split(sep)[0] === "..") return "";
    return codeOnly(sourceText(file)).split("\n")[Number(number) - 1] ?? "";
  } catch { return ""; }
}
/** Whether a deferred handler asked for the trace: the panic it handles is among the frames after its own, and the runtime chains no panic to the words. */
const byHandler = (before, frames) => frames.some((frame) => frame.startsWith("panic(")) && !before.some((line) => CHAINED.test(line));
/** Whether the program asked for the trace of these frames, printed after the lines `before`. The first frame is then who asked: one of Go's own printers, or
 * the function that called runtime.Stack. A crash's trace has the same shape. A handler's shows the panic it handles (byHandler); for any other, the source
 * line its first frame names tells: a crash breaks there at a call to `panic`, any other call asked for the stack, whatever name the file gives
 * runtime.Stack. Words that may come from any line (a fatal error, which no handler gets, or an error the runtime raises itself) need a STACK_CALL there.
 * In doubt the trace is a crash's, and deliberately so when its source is unavailable and codeAt gives no line (a -trimpath build, a file that is missing,
 * out of the module or not read): with no line to tell them apart, a real teardown panic whose message has many lines, taken for a stack its TestMain asked
 * for, would hide behind a verified red. The price is a red left unverified when the stack was asked for, which hides nothing. */
function askedFor(before, [caller = "", place = "", ...callers], root) {
  if (STACK_PRINTER.test(caller)) return true;
  const words = before.findLast((line) => RUNTIME_WORDS.test(line));
  const fatal = words.includes("fatal error: ");
  if (!fatal && byHandler(before, callers)) return true;
  const code = codeAt(place, root);
  return (fatal || RAISED.test(words) ? STACK_CALL : /\(/).test(code) && !/\bpanic\b/.test(code);
}
/** Whether the trace of what broke may start at `i`: right after the blank line the runtime prints before it, of a goroutine that was running (in a deadlock
 * all wait) or of the runtime's own stack. A trace's other goroutines wait, so none starts one. */
function traceAt(lines, i) {
  const running = BROKE.test(lines[i]) || (lines[i].startsWith("goroutine ") && lines[i - 2]?.includes(DEADLOCK));
  return running && BLANK.test(lines[i - 1] ?? "");
}
/** Whether a package's output, in its order, tells a test binary that died. What broke ends the process, so its trace is the last one. */
function dies(lines, root) {
  if (lines.some((line) => DIED.test(line) || KILLED.test(line))) return true;
  const trace = lines.findLastIndex((_, i) => traceAt(lines, i));
  const before = lines.slice(0, Math.max(trace, 0));
  if (!before.some((line) => RUNTIME_WORDS.test(line))) return false;
  const after = lines.slice(trace + 1);
  const end = after.findIndex((line) => BLANK.test(line));
  return !askedFor(before, end < 0 ? after : after.slice(0, end), root);
}
/** HU-6250: the packages whose test binary died outside its tests, told package by package from the output no test owns, in its order. */
function diedPackages(outside, root) {
  const byPackage = Map.groupBy(outside, (e) => e.Package);
  return new Set([...byPackage].filter(([, own]) => dies(own.map((e) => String(e.Output)), root)).map(([pkg]) => pkg));
}

/** The run's tests as { pkg, test, result, output (its subtests' included) }, the packages that did not build, the ones it reported on, the ones that failed
 * and the ones whose test binary died outside its tests. `root` is the tested module's directory. */
export function readGoTests(report, root) {
  const lines = report.split("\n");
  const events = lines.map(parsed).filter(Boolean);
  const printed = events.filter((e) => e.Action === "output");
  const unbuilt = new Set([...printed.filter((e) => !e.Test && NOT_BUILT.test(String(e.Output))).map((e) => e.Package), ...lines.map((line) => SETUP_FAILED.exec(line)?.[1]).filter(Boolean)]);
  const reported = new Set(events.map((e) => e.Package).filter(Boolean)); // HU-6250: go test stopped before a package it never reports on (a file does not load)
  // HU-6250: a package whose test binary failed, by a test or by what ran before or between its tests (a TestMain or an init that panics or exits)
  const failedPackages = new Set(events.filter((e) => !e.Test && e.Action === "fail").map((e) => e.Package));
  const died = diedPackages(printed.filter((e) => !e.Test), root); // HU-6250: even after its tests gave their results
  const outputOf = ({ Package, Test }) => printed.filter((e) => e.Package === Package && (e.Test === Test || e.Test?.startsWith(`${Test}/`))).map((e) => String(e.Output));
  const tests = events.filter((e) => e.Test && RESULTS.has(e.Action)).map((e) => ({ pkg: e.Package, test: e.Test, result: e.Action, output: outputOf(e) }));
  return { tests, unbuilt, reported, failedPackages, died };
}
