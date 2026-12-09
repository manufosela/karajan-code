// HU-5608: the reader of `go test -json` events.
import { describe, expect, it } from "vitest";
import { goRunner, readGoTests } from "../../src/test/go-report.js";
import { GO } from "./_go-events.js";

describe("goRunner", () => {
  const namesIn = (code) => {
    const source = (file) => (file === "go.mod" ? "module example.com/go1\n" : code);
    return goRunner(() => true, source, ["a_test.go"])?.tests["a_test.go"].names;
  };
  it("lists test functions however the declaration is spaced, named parameter or not", () => {
    const code = "func\tTestA(t *testing.T) {}\nfunc  TestB (*testing.T) {}\nfunc TestC(t *testing.T) {}\n";
    expect(namesIn(code)).toEqual(["TestA", "TestB", "TestC"]);
  });
  it("ignores declarations inside comments and raw strings", () => {
    const decl = (name) => `func ${name}(t *testing.T) {}`;
    const code = [
      `/*\n${decl("TestOld")}\n*/`,
      `// ${decl("TestNote")}`,
      `var src = \`\n${decl("TestRaw")}\n\``,
      'func TestA(t *testing.T) { t.Error("red") }',
    ].join("\n");
    expect(namesIn(code)).toEqual(["TestA"]);
  });
  it("lists only the real tests when literals and comments hold each other's delimiters", () => {
    const decl = (name) => `func ${name}(t *testing.T) {}`;
    const code = [
      `/*\n${decl("TestBlock")}\n*/`,
      `// ${decl("TestLine")}`,
      `var raw = \`\n${decl("TestRaw")}\n\``,
      's := "http://x"',
      decl("TestB"),
      'u := "/*"',
      decl("TestC"),
      '// a " and a ` in a comment',
      `r, q := '"', "\\""`,
      decl("TestD"),
      'v := "`"',
      decl("TestE"),
      'w := "*/ `"', // closes nothing: both openers above were inside strings
    ].join("\n");
    expect(namesIn(code)).toEqual(["TestB", "TestC", "TestD", "TestE"]);
  });
  it("lists only the names Go runs: no lowercase letter right after Test", () => {
    const code = ["Test", "TestX", "Test_x", "Test1", "Testfoo"].map((n) => `func ${n}(t *testing.T) {}`).join("\n");
    expect(namesIn(code)).toEqual(["Test", "TestX", "Test_x", "Test1"]);
  });
});

describe("readGoTests", () => {
  it("gives each test its result and output, skipping lines that are not JSON objects", () => {
    const { tests, unbuilt } = readGoTests(`# a compile error\nnull\n[1]\n7\n${GO.assertion}\n${GO.passes}\n${GO.skipped}\n`);
    expect(tests).toEqual([
      { pkg: "example.com/go1/calc", test: "TestAssertion", result: "fail", output: ["    red_test.go:7: Add(1, 1) = 2, want 3\n"] },
      { pkg: "example.com/go1/calc", test: "TestPasses", result: "pass", output: [] },
      { pkg: "example.com/go1/calc", test: "TestSkipped", result: "skip", output: [] },
    ]);
    expect([...unbuilt]).toEqual([]);
  });
  it("reads package-level events as the package's, not as a test", () => {
    const { tests, unbuilt } = readGoTests(GO.buildFailed);
    expect(tests).toEqual([]);
    expect([...unbuilt]).toEqual(["example.com/go1/other"]);
  });
  it("attaches a subtest's output to its parent too", () => {
    const { tests } = readGoTests(GO.subPanics);
    expect(tests.find((t) => t.test === "TestSub").output).toEqual(["panic: boom [recovered]\n"]);
  });
});
