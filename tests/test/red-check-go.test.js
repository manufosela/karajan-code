// HU-5608: kj test picks `go test -json` for a Go module and judges each tester file from its events.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chooseRunner, classify, classifyRound } from "../../src/test/red-check.js";
import { GO } from "./_go-events.js";

const func = (name) => `func ${name}(t *testing.T) {}\n`;

describe("chooseRunner go", () => {
  const sources = {
    "go.mod": "module example.com/go1\n\ngo 1.22\n",
    "calc/red_test.go": `package calc\n${func("TestAssertion")}func TestMain(m *testing.M) {}\nfunc helper(t *testing.T) {}\n${func("TestFatal")}`,
    "root_test.go": func("TestRoot"),
    "a/b/deep_test.go": func("TestDeep"),
    "calc/more_test.go": func("TestMore"),
    "calc/empty_test.go": "package calc\n",
  };
  const chosen = (files, over = {}) => chooseRunner({ pkg: { devDependencies: { vitest: "^4" } }, has: (n) => n === "go.mod", source: (p) => sources[p] ?? "", ...over }, files);

  it("runs the files' test functions in their packages, before vitest", () => {
    expect(chosen(["calc/red_test.go", "root_test.go", "a/b/deep_test.go", "calc/more_test.go"])).toEqual({ name: "go", command: "go",
      args: ["test", "-json", "-count=1", "-run", "^(TestAssertion|TestFatal|TestRoot|TestDeep|TestMore)$", "./calc", ".", "./a/b"],
      tests: {
        "calc/red_test.go": { pkg: "example.com/go1/calc", names: ["TestAssertion", "TestFatal"] },
        "root_test.go": { pkg: "example.com/go1", names: ["TestRoot"] },
        "a/b/deep_test.go": { pkg: "example.com/go1/a/b", names: ["TestDeep"] },
        "calc/more_test.go": { pkg: "example.com/go1/calc", names: ["TestMore"] },
      } });
  });
  it("gives -run ^$ for a file with no Test function, and no go runner for another file or no go.mod", () => {
    expect(chosen(["calc/empty_test.go"], { pkg: null })).toEqual({ name: "go", command: "go",
      args: ["test", "-json", "-count=1", "-run", "^$", "./calc"],
      tests: { "calc/empty_test.go": { pkg: "example.com/go1/calc", names: [] } } });
    expect(chosen(["calc/red_test.go", "calc/red.go"], { pkg: null })).toBeNull();
    expect(chosen(["calc/red_test.go"], { pkg: null, has: () => false })).toBeNull();
  });
});

describe("go build constraints", () => {
  const body = `package calc\n${func("TestAssertion")}`;
  const judged = (file, source) => {
    const { tests } = chooseRunner({ pkg: null, has: () => true, source: (p) => (p === "go.mod" ? "module example.com/go1\n" : source) }, [file]);
    return classify({ runner: "go", exitCode: 1, report: GO.assertion, files: [file], tests });
  };
  const constrained = (file) => ({ verdict: "unverified", reason: `go: ${file} has build constraints, so kj cannot tell whether it was built` });

  it.each([
    ["calc/red_test.go", `//go:build neverenabled\n\n${body}`],
    ["calc/red_test.go", `// Copyright\n// +build neverenabled\n\n${body}`],
    ["calc/foo_windows_test.go", body],
    ["calc/foo_arm64_test.go", body],
    ["calc/foo_linux_amd64_test.go", body],
  ])("leaves %s unverified even with a failing same-named event", (file, source) => {
    expect(judged(file, source)).toEqual(constrained(file));
  });
  it.each([
    ["calc/foo_test.go", body],
    ["calc/windows_test.go", body],
    ["calc/windows_helper_test.go", body],
    ["calc/red_test.go", `/*\npackage doc\n*/\n${body}//go:build neverenabled\n`],
  ])("still judges %s", (file, source) => {
    expect(judged(file, source)).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  const lent = (file) => {
    const tests = { [file]: chooseRunner({ pkg: null, has: () => true, source: (p) => (p === "go.mod" ? "module example.com/go1\n" : body) }, [file]).tests[file] };
    tests[file].pkg = "example.com/go1/calc"; // lend it the event's package
    return classify({ runner: "go", exitCode: 1, report: GO.assertion, files: [file], tests });
  };
  it.each(["_new_test.go", ".new_test.go", "calc/_old_test.go"])(
    "leaves %s, which the go tool ignores, unverified even with a failing same-named event", (file) => {
      expect(lent(file)).toEqual({ verdict: "unverified", reason: `go: ${file} is ignored by the go tool (its name starts with . or _)` });
    });
  it.each(["calc/_old/a_test.go", "calc/testdata/a_test.go"])("judges %s from its events: its directory does not ignore it", (file) => {
    expect(lent(file)).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it("still judges calc/a_test.go", () => {
    expect(judged("calc/a_test.go", body)).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
});

describe("classify go", () => {
  const file = "calc/red_test.go";
  const of = (...names) => ({ pkg: "example.com/go1/calc", names });
  const judged = (names, report, exitCode = 1) => classify({ runner: "go", exitCode, report, files: [file], tests: { [file]: of(...names) } });
  const red = (n = 1) => ({ verdict: "red", reason: `${n} test(s) failed` });
  const untold = { verdict: "unverified", reason: `${file}: the report could not tell an assertion from a hook error` };
  const absent = (f) => ({ verdict: "unverified", reason: `go's report has no test for ${f}` });

  it.each([
    ["t.Errorf", ["TestAssertion"], GO.assertion, red()],
    ["t.Fatal", ["TestFatal"], GO.fatal, red()],
    ["a failing subtest, counted once as its parent", ["TestSub"], GO.subtest, red()],
    ["a panic", ["TestPanics"], GO.panics, untold],
    ["a panic in a subtest", ["TestSub"], GO.subPanics, untold],
    ["a panic beside an assertion", ["TestAssertion", "TestPanics"], `${GO.assertion}\n${GO.panics}`, untold],
    ["a test with no event", ["TestLater"], GO.passes, absent(file)],
    ["only skipped", ["TestSkipped"], GO.skipped, { verdict: "error", reason: `${file}: no test ran` }],
  ])("%s", (_, names, report, expected) => expect(judged(names, report)).toEqual(expected));

  it("is green, naming it, for a passing-only file, and 'the run passed' on exit 0", () => {
    expect(judged(["TestPasses"], GO.passes)).toEqual({ verdict: "green", reason: `${file} has no failing test` });
    expect(judged(["TestPasses"], GO.passes, 0)).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("is unverified, naming it, when one of the file's tests has no result", () => {
    expect(judged(["TestAssertion", "TestB"], GO.assertion))
      .toEqual({ verdict: "unverified", reason: `go's report has no result for TestB in ${file} (did the test binary die?)` });
  });
  it("is unverified, naming it, when a test has two results in its package", () => {
    const dup = "dup/dup_test.go";
    const tests = { [dup]: { pkg: "example.com/go1/dup", names: ["TestSame"] } };
    expect(classify({ runner: "go", exitCode: 1, report: GO.twice, files: [dup], tests })).toEqual({ verdict: "unverified",
      reason: "go: TestSame runs twice in example.com/go1/dup (an internal and an external test package both declare it), so its result cannot be told apart" });
  });
  it("judges two packages apart: one that does not build stays unverified", () => {
    const other = "other/other_test.go";
    const tests = { [file]: of("TestAssertion"), [other]: { pkg: "example.com/go1/other", names: ["TestAssertion"] } };
    const both = (report) => classify({ runner: "go", exitCode: 1, report, files: [file, other], tests });
    expect(both(`${GO.assertion}\n${GO.buildFailed}`)).toEqual({ verdict: "unverified", reason: `go: ${other} does not build (does it use code the card has not written yet?)` });
    expect(both(GO.assertion)).toEqual(absent(other));
  });
  it.each([
    ["TestMain panics", [{ Action: "output", Output: "panic: boom\n" }, { Action: "fail" }]],
    ["TestMain exits", [{ Action: "output", Output: "exit status 1\n" }, { Action: "fail" }]],
    ["a test exits", [{ Action: "run", Test: "TestOther" }, { Action: "output", Test: "TestOther", Output: "exit status 1\n" }, { Action: "fail" }]],
  ])("refuses a round when %s beside an assertion failure", (_, events) => {
    const other = "other/other_test.go";
    const pkg = "example.com/go1/other";
    const tests = { [file]: of("TestAssertion"), [other]: { pkg, names: ["TestOther"] } };
    const report = [GO.assertion, ...events.map((event) => JSON.stringify({ ...event, Package: pkg }))].join("\n");
    const run = { runner: "go", exitCode: 1, report, files: [file, other], tests };
    const result = classify(run);
    const round = classifyRound(run);
    expect(result.verdict).toBe("unverified");
    expect(round.verdict).toBe("unverified");
    expect(round.noneRan).not.toBe(true);
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: other })]));
  });
});

it.each([[false, "panic: broken teardown"], [true, "panic: broken teardown"], [false, "fatal error: stack overflow"], [true, "fatal error: stack overflow"]])("refuses a package teardown failure after test results (shared file: %s, output: %s)", (shared, failure) => {
  const red = "calc/red_test.go", main = shared ? red : "calc/main_test.go", pkg = "example.com/go1/calc";
  const sources = { "go.mod": "module example.com/go1\n", [red]: `package calc\n${func("TestAssertion")}${shared ? "func TestMain(m *testing.M) { m.Run(); panic(\"broken teardown\") }\n" : ""}`, ...(shared ? {} : { [main]: "package calc\nfunc TestMain(m *testing.M) { m.Run(); panic(\"broken teardown\") }\n" }) };
  const files = [...new Set([red, main])];
  const { tests } = chooseRunner({ pkg: null, has: () => true, source: (p) => sources[p] ?? "" }, files);
  const report = [GO.assertion, JSON.stringify({ Action: "output", Package: pkg, Output: "FAIL\n" }), JSON.stringify({ Action: "output", Package: pkg, Output: `${failure}\n` }), JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
  for (const selected of [files, ...files.map((f) => [f])]) {
    const run = { runner: "go", exitCode: 1, report, files: selected, tests };
    expect(classify(run).verdict).toBe("unverified");
    const round = classifyRound(run);
    expect(round.verdict).toBe("unverified");
    expect(round.unrun ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: main })]));
  }
});

it.each([
  ["panic after an open output line", ["cleaning up... panic: runtime error: invalid memory address or nil pointer dereference\n", "[signal SIGSEGV: segmentation violation]\n", "\n", "goroutine 1 [running]:\n"]],
  ["panic with goroutine fields", ["cleaning up... panic: runtime error: invalid memory address or nil pointer dereference\n", "[signal SIGSEGV: segmentation violation]\n", "\n", "goroutine 1 gp=0xc0 m=0 mp=0xa0 [running]:\n"]],
  ["runtime abort", ["FAIL\n", "SIGABRT: abort\n", "PC=0x46a2c1 m=0 sigcode=18446744073709551610\n", "\n", "goroutine 1 gp=0xc0000061c0 m=0 mp=0x5a1e60 [running]:\n"]],
  ["runtime abort after an open output line", ["FAIL\n", "cleaning up... SIGABRT: abort\n", "PC=0x46a2c1 m=0 sigcode=18446744073709551610\n", "\n", "goroutine 1 gp=0xc0000061c0 m=0 mp=0x5a1e60 [running]:\n"]],
  ["windows exception", ["FAIL\n", "Exception 0xc0000005 0x0 0x0 0x7ffb1c2d3e4f\n", "PC=0x7ffb1c2d3e4f\n", "signal arrived during external code execution\n", "\n"]],
  ["windows exception after an open output line", ["FAIL\n", "cleaning up... Exception 0xc0000005 0x0 0x0 0x7ffb1c2d3e4f\n", "PC=0x7ffb1c2d3e4f\n", "\n"]],
  ["multiline panic after an open output line", ["cleaning up... panic: first line\n", "second line\n", "\n", "goroutine 1 [running]:\n"]],
  ["killed binary", ["signal: killed\n"]],
])("rejects TestMain %s after results, with a normal failure control", (_label, output) => {
  const red = "calc/red_test.go", main = "calc/main_test.go", pkg = "example.com/go1/calc";
  const tests = { [red]: { pkg, names: ["TestAssertion"] }, [main]: { pkg, names: [] } };
  const events = (lines) => [GO.assertion, ...lines.map((Output) => JSON.stringify({ Action: "output", Package: pkg, Output })), JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
  const run = { runner: "go", exitCode: 1, files: [red, main], tests };
  for (const files of [[red, main], [red], [main]]) {
    const broken = { ...run, files, report: events(output) };
    expect(classify(broken).verdict).toBe("unverified");
    expect(classifyRound(broken).verdict).toBe("unverified");
    expect(classifyRound(broken).unrun ?? []).toEqual([]);
  }
  const control = classifyRound({ ...run, report: events(["FAIL\n"]) });
  expect(control.verdict).toBe("red");
  expect(control.unrun).toEqual([expect.objectContaining({ file: main, reason: expect.any(String) })]);
});

it.each(["signal: killed", "signal: killed (core dumped)", "signal: segmentation fault", "signal: signal 34"])("distinguishes Go's %s from a TestMain diagnostic", (signal) => {
  const red = "calc/red_test.go", main = "calc/main_test.go", pkg = "example.com/go1/calc";
  const tests = { [red]: { pkg, names: ["TestAssertion"] }, [main]: { pkg, names: [] } };
  const report = (line) => [GO.assertion, JSON.stringify({ Action: "output", Package: pkg, Output: `${line}\n` }), JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
  const run = { runner: "go", exitCode: 1, files: [red, main], tests };
  const control = { ...run, report: report("signal: cleanup complete") };
  expect(classify({ ...control, files: [red] }).verdict).toBe("red");
  expect(classifyRound(control).verdict).toBe("red");
  expect(classifyRound(control).unrun).toEqual([expect.objectContaining({ file: main, reason: expect.any(String) })]);
  const broken = { ...run, report: report(signal) };
  expect(classify(broken).verdict).toBe("unverified");
  expect(classifyRound(broken).verdict).toBe("unverified");
  expect(classifyRound(broken).unrun ?? []).toEqual([]);
});

const words = "cleanup finished without panic: releasing resources";
const logs = [words, "printing worker stacks", ""];
const stack = ["goroutine 1 [running]:", "runtime/debug.Stack()", "\t/usr/local/go/src/runtime/debug/stack.go:26 +0x5e", "example.com/go1/calc.TestMain(0xc0)", "\t/p/calc/main_test.go:8 +0x25"];
const crash = ["goroutine 1 [running]:", "example.com/go1/calc.TestMain(0xc0)", "\t/p/calc/main_test.go:8 +0x25"];
const at = (path) => ["goroutine 1 [running]:", "example.com/go1/calc.dumpStacks(0x1)", `\t${path}:2 +0x45`];

it.each([
  ["signal text in a diagnostic", "red", () => ["server stopped: signal: killed"]],
  ["program counter text in a diagnostic", "red", () => ["PC=0x10 is where the emulator stopped"]],
  ["bare debug stack", "red", () => stack],
  ["debug stack after diagnostics", "red", (path) => [...logs, ...stack]],
  ["pprof stack after diagnostics", "red", (path) => [...logs, "goroutine 1 [running]:", "runtime/pprof.writeGoroutineStacks({0x573ac0, 0xc000106018})", "\t/usr/local/go/src/runtime/pprof/pprof.go:743 +0x6a"]],
  ["waiting goroutine after diagnostics", "red", (path) => [...logs, "goroutine 19 [chan receive]:", "example.com/go1/calc.worker(...)", "\t/p/calc/main_test.go:17"]],
  ["requested runtime stack", "red", (path) => [...logs, ...at(path)], "n := runtime.Stack(buf, true)"],
  ...["n := rt.Stack(buf, true)", "n := Stack(buf, true)", "n := capture(buf, true)"].map((code) => [code, "red", (path) => [...logs, ...at(path)], code]),
  ...["recovered without panic: runtime error: index out of range [1] with length 0", "stopped by a fatal error: connection lost"].map((line) => [line, "red", (path) => [line, "", ...at(path)], "n := rt.Stack(buf, true)"]),
  ["recovered panic diagnostic with panic frame", "red", (path) => ["recovered panic: runtime error: index out of range [1] with length 0", "", ...at(path), "panic({0x4b8d5f?, 0xc000012345?})"], "n := capture(buf, false)"],
  ...[
    ["boom", ["cleaning up... panic: boom"], "panic(err)"],
    ["index panic", ["cleaning up... panic: runtime error: index out of range [1] with length 0"], "fmt.Println(list[1])"],
    ["slice panic", ["cleaning up... panic: runtime error: slice bounds out of range [:200] with capacity 8"], "n := runtime.Stack(buf[:200], false)"],
    ["map fatal", ["cleaning up... fatal error: concurrent map writes"], "m[1] = next()"],
    ["map fatal with panic frame", ["cleaning up... fatal error: concurrent map writes"], "m[1] = next()", true],
    ["nested panic", ["cleaning up... panic: boom", "\tpanic: close of closed channel"], "close(done)", true],
    ["repanicked multiline", ["cleaning up... panic: first line", "second line [recovered, repanicked]"], "panic(r)", true],
  ].map(([label, output, code, frame]) => [label, "unverified", (path) => [...output, "", ...at(path).slice(0, 1), ...(frame ? ["panic({0x4b8d5f?, 0xc000012345?})"] : []), ...at(path).slice(1)], code]),
  ["trace without preceding blank", "red", (path) => [words, ...crash]],
  ["diagnostic words after trace", "red", (path) => ["stacks:", "", ...crash, words]],
  ["panic with a runtime stack", "unverified", (path) => ["cleaning up... panic: boom", "", ...at(path)], "panic(string(buf[:runtime.Stack(buf, false)]))"],
  ["panic followed by diagnostic and crash stacks", "unverified", (path) => ["cleaning up... panic: boom", "", ...stack, "", ...crash]],
  ["deadlock with waiting goroutine", "unverified", (path) => ["waiting... fatal error: all goroutines are asleep - deadlock!", "", "goroutine 1 [semacquire]:", ...crash.slice(1)]],
  ["multiline panic after a prior trace", "unverified", (path) => ["stacks:", "", ...crash, "cleaning up... panic: first line", "second line", "", ...crash]],
  ["fatal runtime stack", "unverified", (path) => ["cleaning up... fatal error: stack overflow", "", "runtime stack:", "runtime.throw({0x4b8d5f?, 0x0?})", "\t/usr/local/go/src/runtime/panic.go:1023 +0x5c"]],
])("classifies package output: %s", (_label, verdict, lines, code = "") => {
  const dir = mkdtempSync(join(tmpdir(), "kj-go-report-"));
  try {
    const path = join(dir, "trace.go");
    writeFileSync(path, `package calc\n${code}\n`);
    const red = "calc/red_test.go", main = "calc/main_test.go", pkg = "example.com/go1/calc";
    const tests = { [red]: { pkg, names: ["TestAssertion"] }, [main]: { pkg, names: [] } };
    const events = lines(path).map((line) => JSON.stringify({ Action: "output", Package: pkg, Output: `${line}\n` }));
    const report = [GO.assertion, ...events, JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
    const run = { runner: "go", exitCode: 1, report, files: [red, main], tests };
    expect(classify({ ...run, files: [red] }).verdict).toBe(verdict);
    expect(classifyRound({ ...run, files: [red] }).verdict).toBe(verdict);
    const round = classifyRound(run);
    expect(round.verdict).toBe(verdict);
    expect(round.unrun ?? []).toEqual(verdict === "red" ? [expect.objectContaining({ file: main, reason: expect.any(String) })] : []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


it.each(["inside", "outside", "symlink", "oversized", "directory", "missing", "trimpath", ...(process.platform === "win32" ? [] : ["fifo"])])(
  "only trusts a bounded regular trace source inside root: %s", (kind) => {
    const dir = mkdtempSync(join(tmpdir(), "kj-go-root-"));
    try {
      const root = join(dir, "module");
      mkdirSync(root);
      const inside = join(root, "trace.go"), outside = join(dir, "trace.go");
      const source = "package calc\nn := runtime.Stack(buf, true)\n";
      if (kind === "directory") mkdirSync(inside);
      else if (kind === "fifo") execFileSync("mkfifo", [inside]);
      else if (kind === "symlink") { writeFileSync(outside, source); symlinkSync(outside, inside); }
      else if (kind === "outside") writeFileSync(outside, source);
      else if (kind !== "missing" && kind !== "trimpath") writeFileSync(inside, kind === "oversized" ? source + "x".repeat(1024 * 1024) : source);
      const path = kind === "outside" ? outside : kind === "trimpath" ? "example.com/go1/calc/trace.go" : inside;
      const red = "calc/red_test.go", pkg = "example.com/go1/calc";
      const report = [GO.assertion, ...[...logs, ...at(path)].map((line) => JSON.stringify({ Action: "output", Package: pkg, Output: `${line}\n` })), JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
      const run = { root, runner: "go", exitCode: 1, report, files: [red], tests: { [red]: { pkg, names: ["TestAssertion"] } } };
      const script = `import { classify, classifyRound } from ${JSON.stringify(new URL("../../src/test/red-check.js", import.meta.url).href)}; const run = JSON.parse(process.argv[1]); console.log(JSON.stringify([classify(run).verdict, classifyRound(run).verdict]));`;
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(run)], { encoding: "utf8", timeout: 5000 });
      expect(child.error?.code).not.toBe("ETIMEDOUT");
      expect(child.status).toBe(0);
      expect(JSON.parse(child.stdout)).toEqual(Array(2).fill(kind === "inside" ? "red" : "unverified"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 10000,
);

it("classifies a one MiB source with unclosed comment openings in under five seconds", () => {
  const dir = mkdtempSync(join(tmpdir(), "kj-go-long-"));
  try {
    const path = join(dir, "trace.go");
    const prefix = "package calc\nn := runtime.Stack(buf, true)\n";
    writeFileSync(path, prefix + "/*".repeat(Math.floor((1024 * 1024 - prefix.length) / 2)) + " ".repeat((1024 * 1024 - prefix.length) % 2));
    const red = "calc/red_test.go", pkg = "example.com/go1/calc";
    const report = [GO.assertion, ...[...logs, ...at(path)].map((line) => JSON.stringify({ Action: "output", Package: pkg, Output: `${line}\n` })), JSON.stringify({ Action: "fail", Package: pkg })].join("\n");
    const run = { root: dir, runner: "go", exitCode: 1, report, files: [red], tests: { [red]: { pkg, names: ["TestAssertion"] } } };
    const script = `import { classify, classifyRound } from ${JSON.stringify(new URL("../../src/test/red-check.js", import.meta.url).href)}; const run = JSON.parse(process.argv[1]); console.log(JSON.stringify([classify(run).verdict, classifyRound(run).verdict]));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(run)], { encoding: "utf8", timeout: 5000 });
    expect(child.error?.code).not.toBe("ETIMEDOUT");
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(["red", "red"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 10000);
