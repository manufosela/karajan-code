// HU-5608: `go test -json` for Go modules: which tests to run, and what each one did. Pure: nothing runs here.
import { basename, dirname } from "node:path";

const TEST_FUNC = /^func\s+(Test\w*)\s*\(\s*(?:\w+\s+)?\*\s*testing\.T\s*\)/gm;
const GO_RUNS = /^Test(?![a-z])/; // `go test` ignores Testfoo
// One left-to-right pass: whichever comment or literal opens first swallows the delimiters inside it.
const NOT_CODE = new RegExp([
  /\/\*[\s\S]*?\*\//, // block comment
  /\/\/[^\n]*/, // line comment
  /`[^`]*`/, // raw string
  /"[^"\\\n]*(?:\\.[^"\\\n]*)*"/, // interpreted string
  /'[^'\\\n]*(?:\\.[^'\\\n]*)*'/, // rune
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
// HU-6250: the Go runtime's words for a test binary that died, a panic or a fatal error. A test's own is told on the test, so one told
// outside every test is a TestMain's (before or after m.Run) or an init's.
const DIED = /^(?:panic|fatal error): /;

/** The run's tests as { pkg, test, result, output (its subtests' included) }, the packages that did not build, the ones it reported on, the ones that failed
 * and the ones whose test binary died outside its tests. */
export function readGoTests(report) {
  const lines = report.split("\n");
  const events = lines.map(parsed).filter(Boolean);
  const printed = events.filter((e) => e.Action === "output");
  const unbuilt = new Set([...printed.filter((e) => !e.Test && NOT_BUILT.test(String(e.Output))).map((e) => e.Package), ...lines.map((line) => SETUP_FAILED.exec(line)?.[1]).filter(Boolean)]);
  const reported = new Set(events.map((e) => e.Package).filter(Boolean)); // HU-6250: go test stopped before a package it never reports on (a file does not load)
  // HU-6250: a package whose test binary failed, by a test or by what ran before or between its tests (a TestMain or an init that panics or exits)
  const failedPackages = new Set(events.filter((e) => !e.Test && e.Action === "fail").map((e) => e.Package));
  const died = new Set(printed.filter((e) => !e.Test && DIED.test(String(e.Output))).map((e) => e.Package)); // HU-6250: even after its tests gave their results
  const outputOf = ({ Package, Test }) => printed.filter((e) => e.Package === Package && (e.Test === Test || e.Test?.startsWith(`${Test}/`))).map((e) => String(e.Output));
  const tests = events.filter((e) => e.Test && RESULTS.has(e.Action)).map((e) => ({ pkg: e.Package, test: e.Test, result: e.Action, output: outputOf(e) }));
  return { tests, unbuilt, reported, failedPackages, died };
}
