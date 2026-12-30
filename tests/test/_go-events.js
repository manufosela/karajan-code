// Events of real `go test -json` runs (go 1.22.2), Time dropped.
const event = (Action, pkg, Test, Output) => JSON.stringify({ Action, Package: `example.com/go1/${pkg}`, Test, Output, ...(Output ? {} : { Elapsed: 0 }) });
const join = (...lines) => lines.join("\n");

export const GO = {
  assertion: join(event("output", "calc", "TestAssertion", "    red_test.go:7: Add(1, 1) = 2, want 3\n"), event("fail", "calc", "TestAssertion"), event("fail", "calc")),
  fatal: join(event("fail", "calc", "TestFatal"), event("fail", "calc")),
  passes: event("pass", "calc", "TestPasses"),
  skipped: event("skip", "calc", "TestSkipped"),
  subtest: join(event("fail", "calc", "TestSub/case_one"), event("fail", "calc", "TestSub"), event("fail", "calc")),
  panics: join(event("output", "calc", "TestPanics", "panic: boom [recovered]\n"), event("fail", "calc", "TestPanics"), event("fail", "calc")),
  subPanics: join(event("output", "calc", "TestSub/case_one", "panic: boom [recovered]\n"), event("fail", "calc", "TestSub/case_one"), event("fail", "calc", "TestSub"), event("fail", "calc")),
  // `package dup` and `package dup_test` both declaring TestSame
  twice: join(event("fail", "dup", "TestSame"), event("pass", "dup", "TestSame")),
  buildFailed: join("# example.com/go1/other", "other/other_test.go:5:2: undefined: Sub",
    event("output", "other", undefined, "FAIL\texample.com/go1/other [build failed]\n"), event("fail", "other")),
};
