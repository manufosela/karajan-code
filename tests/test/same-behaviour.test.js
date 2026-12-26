// HU-6127: unit tests pinning strictness of isRename and lostLines in src/test/same-behaviour.js.
import { describe, expect, it } from "vitest";
import { isRename, lostLines } from "../../src/test/same-behaviour.js";

describe("isRename", () => {
  it.each([
    ["another matcher (toBe to toBeTruthy)", 'expect(fn()).toBe("MARKER_A");', 'expect(fn()).toBeTruthy("MARKER_A");'],
    ["it to it.skip", 'it("works", () => { expect(fn()).toBe("MARKER_A"); });', 'it.skip("works", () => { expect(fn()).toBe("MARKER_A"); });'],
    ["not. removed", 'expect(fn()).not.toBe("MARKER_A");', 'expect(fn()).toBe("MARKER_A");'],
    ["renamed identifier", 'expect(oldFn()).toBe("MARKER_A");', 'expect(newFn()).toBe("MARKER_A");'],
    ["changed regex literal", "expect(val).toMatch(/abc/);", "expect(val).toMatch(/./);"],
    ["changed regex literal with a quote", "expect(val).toMatch(/a'b/);", "expect(val).toMatch(/c'd/);"],
    ["changed regex literal with a slash inside a class", "expect(val).toMatch(/[a/b]/);", "expect(val).toMatch(/[c/d]/);"],
    ["regex after return", "function f() { return /1/; }", "function f() { return /2/; }"],
    ["regex after closing paren of if", "if (ok) /1/.test(val);", "if (ok) /2/.test(val);"],
    ["regex with quotes after typeof", 'const f = () => typeof /"a"/;', 'const f = () => typeof /"b"/;'],
    [
      "regex with one backtick after return and changed matcher before another backtick",
      'function f() { return /`/; }\nconst x = 1;\nexpect(val).toBe("MARKER_A");\nexpect(other).toBe("`");',
      'function f() { return /`/; }\nconst x = 1;\nexpect(val).toEqual("MARKER_A");\nexpect(other).toBe("`");',
    ],
    [
      "# comment with one backtick and changed check before another backtick",
      '# note with ` backtick\nassert first == "MARKER_A"\nassert second == "MARKER_B"\n# closing ` backtick',
      '# note with ` backtick\nassert first == "MARKER_A"\nassert second != "MARKER_B"\n# closing ` backtick',
    ],
    ["changed # comment", '# "MARKER_COMMENT_OLD"\nassert val == "MARKER_A"', '# "MARKER_COMMENT_NEW"\nassert val == "MARKER_A"'],
    ["changed comment", "// MARKER_COMMENT_OLD\nexpect(val).toBe(1);", "// MARKER_COMMENT_NEW\nexpect(val).toBe(1);"],
    ["comment with apostrophe followed by changed matcher", "// don't\nexpect(val).toBe(1);", "// don't\nexpect(val).toEqual(1);"],
    ["check commented out", 'expect(val).toBe("MARKER_A");', '// expect(val).toBe("MARKER_A");'],
    ["template literal with interpolation whose text changes", "expect(val).toBe(`pre ${v} MARKER_OLD`);", "expect(val).toBe(`pre ${v} MARKER_NEW`);"],
    ["value emptied", 'expect(val).toBe("MARKER_ABC");', 'expect(val).toBe("");'],
    ["value filled from empty", 'expect(val).toBe("");', 'expect(val).toBe("MARKER_ABC");'],
    [
      "one old value becomes two new ones",
      'expect(a).toBe("MARKER_OLD");\nexpect(b).toBe("MARKER_OLD");',
      'expect(a).toBe("MARKER_NEW_1");\nexpect(b).toBe("MARKER_NEW_2");',
    ],
    [
      "two old values become the same one",
      'expect(a).toBe("MARKER_OLD_1");\nexpect(b).toBe("MARKER_OLD_2");',
      'expect(a).toBe("MARKER_SAME");\nexpect(b).toBe("MARKER_SAME");',
    ],
    ["quote style change", 'expect(val).toBe("MARKER_A");', "expect(val).toBe('MARKER_A');"],
    ["identical texts", 'expect(val).toBe("MARKER_A");', 'expect(val).toBe("MARKER_A");'],
    ["line added", 'expect(val).toBe("MARKER_A");', 'expect(val).toBe("MARKER_A");\nexpect(other).toBe("MARKER_B");'],
    ["line removed", 'expect(val).toBe("MARKER_A");\nexpect(other).toBe("MARKER_B");', 'expect(val).toBe("MARKER_A");'],
    ["nested template", 'const x = `a ${`foo`} old`;', 'const x = `a ${`foo`} new`;'],
    ["code in nested template", 'const x = `${a ? `x` : "y"}`;', 'const x = `${a ? `x` : fallback()}`;'],
    ["digit of Unicode name", "const α1 = 0;", "const α2 = 0;"],
    [
      "Python docstring over several lines with backtick and changed check before another backtick",
      '"""\ndoc ` tick\n"""\nassert a == "MARKER_A"\nassert b == "`"',
      '"""\ndoc ` tick\n"""\nassert a != "MARKER_A"\nassert b == "`"',
    ],
    ["multiline plain template literal", "const s = `a\nMARKER_OLD`;", "const s = `a\nMARKER_NEW`;"],
    ["Ruby string interpolation", '"#{one}"', '"#{two}"'],
    ["Kotlin string interpolation", '"$one"', '"$two"'],
    ["Swift string interpolation", '"\\(one)"', '"\\(two)"'],
    ["Python f-string interpolation", 'f"{one}"', 'f"{two}"'],
    ["interpolated string with inner quotes", '"${f("x") + g("y")}"', '"${f("x") + h("y")}"'],
    ["computed method name", 'it["concurrent"]("works", run);', 'it["skip"]("works", run);'],
    ["computed method name after a call", 'expect(val)["toBe"](1);', 'expect(val)["toBeTruthy"](1);'],
    ["computed method name after an optional chain", 'it?.["concurrent"]("works", run);', 'it?.["skip"]("works", run);'],
    ["computed name built in parts", 'it["sk" + "ip"]', 'it["on" + "ly"]'],
    ["changed index", 'expect(calls[0]).toBe("MARKER_A");', 'expect(calls[1]).toBe("MARKER_A");'],
    ["Swift extended regex over several lines whose number changes", "#/\n123\n/#", "#/\n456\n/#"],
    ["quoted option name", 'it("case", { "concurrent": true }, fn);', 'it("case", { "skip": true }, fn);'],
    ["quoted option name with spaces before colon", 'it("case", { "concurrent" : true }, fn);', 'it("case", { "skip" : true }, fn);'],
    ["quoted option name with single quotes", "it(\"case\", { 'concurrent': true }, fn);", "it(\"case\", { 'skip': true }, fn);"],
    [
      "quoted option name with single quotes and spaces before colon",
      "it(\"case\", { 'concurrent' : true }, fn);",
      "it(\"case\", { 'skip' : true }, fn);",
    ],
    ["PHP key", 'run(["one" => 1]);', 'run(["two" => 1]);'],
    ['value becoming "skip"', 'const mode = "concurrent";', 'const mode = "skip";'],
    ['value becoming "only"', 'const mode = "concurrent";', 'const mode = "only";'],
    ['value becoming "todo"', 'const mode = "concurrent";', 'const mode = "todo";'],
    ['value becoming "fails"', 'const mode = "concurrent";', 'const mode = "fails";'],
    ['value becoming "skipIf"', 'const mode = "concurrent";', 'const mode = "skipIf";'],
    ['value becoming "runIf"', 'const mode = "concurrent";', 'const mode = "runIf";'],
  ])("returns false for %s", (_label, oldText, newText) => {
    expect(isRename(oldText, newText)).toBe(false);
  });

  it.each([
    [
      "a string renamed in every place",
      'expect(a).toBe("MARKER_OLD");\nexpect(b).toBe("MARKER_OLD");',
      'expect(a).toBe("MARKER_NEW");\nexpect(b).toBe("MARKER_NEW");',
    ],
    ["a number changed", "expect(val).toBe(1);", "expect(val).toBe(42);"],
    ["a plain template literal", "expect(val).toBe(`MARKER_OLD`);", "expect(val).toBe(`MARKER_NEW`);"],
    ["an escaped quote inside a string", 'expect(val).toBe("say \\"MARKER_OLD\\"");', 'expect(val).toBe("say \\"MARKER_NEW\\"");'],
    [
      "two values renamed at once one to one",
      'expect(a).toBe("MARKER_A_OLD");\nexpect(b).toBe("MARKER_B_OLD");',
      'expect(a).toBe("MARKER_A_NEW");\nexpect(b).toBe("MARKER_B_NEW");',
    ],
    [
      "a string renamed after a division",
      'const half = total / 2;\nexpect(half).toBe("MARKER_OLD");',
      'const half = total / 2;\nexpect(half).toBe("MARKER_NEW");',
    ],
    [
      "a string renamed after a # comment with a pair of backticks",
      '# checks `one` and `two`\nassert actual == "MARKER_OLD"',
      '# checks `one` and `two`\nassert actual == "MARKER_NEW"',
    ],
    [
      "a string renamed after a line with a simple interpolated template",
      'const n = `a ${b}`;\nexpect(n).toBe("MARKER_OLD");',
      'const n = `a ${b}`;\nexpect(n).toBe("MARKER_NEW");',
    ],
    ["a string renamed inside an array literal", 'run(["MARKER_OLD", "b"]);', 'run(["MARKER_NEW", "b"]);'],
    [
      "a string renamed on a line with an unchanged index",
      'expect(calls[0]).toBe("MARKER_OLD");',
      'expect(calls[0]).toBe("MARKER_NEW");',
    ],
    [
      "the value of an unchanged quoted property",
      'run({ "name": "MARKER_OLD" });',
      'run({ "name": "MARKER_NEW" });',
    ],
    [
      "a text that only contains one of those words",
      'it("MARKER_OLD skips blanks", fn);',
      'it("MARKER_NEW skips blanks", fn);',
    ],
  ])("returns true for %s", (_label, oldText, newText) => {
    expect(isRename(oldText, newText)).toBe(true);
  });

  it("returns false for a plain string rename in a Ruby file", () => {
    expect(isRename('expect(val).toBe("MARKER_OLD");', 'expect(val).toBe("MARKER_NEW");', "spec/a_spec.rb")).toBe(false);
  });

  it("returns true for the same plain string rename without a path", () => {
    expect(isRename('expect(val).toBe("MARKER_OLD");', 'expect(val).toBe("MARKER_NEW");')).toBe(true);
  });

  it("returns true for the same plain string rename with a JS test path", () => {
    expect(isRename('expect(val).toBe("MARKER_OLD");', 'expect(val).toBe("MARKER_NEW");', "tests/a.test.js")).toBe(true);
  });

  it.each([
    "src/test/kotlin/AppTest.kt",
    "src/test/java/AppTest.java",
    "tests/AppTest.php",
    "app_test.go",
    "Tests/AppTests.swift",
    "test/app_test.dart",
    "AppTests.cs",
    "tests/unknown",
    "src/test/scala/AppSpec.scala",
  ])("returns false for a plain string rename in %s", (path) => {
    expect(isRename('expect(val).toBe("MARKER_OLD");', 'expect(val).toBe("MARKER_NEW");', path)).toBe(false);
  });

  it.each([
    "tests/a.test.js",
    "tests/a.test.mjs",
    "tests/a.test.cjs",
    "tests/a.test.jsx",
    "tests/a.test.ts",
    "tests/a.test.mts",
    "tests/a.test.cts",
    "tests/a.test.tsx",
    "tests/test_a.py",
    "tests/a.test.JS",
    "tests/a.test.TS",
    "tests/test_a.PY",
  ])("returns true for a plain string rename in %s", (path) => {
    expect(isRename('expect(val).toBe("MARKER_OLD");', 'expect(val).toBe("MARKER_NEW");', path)).toBe(true);
  });

  it("returns false when a Kotlin name between backticks changes in a .kt file", () => {
    expect(
      isRename("fun `MARKER_OLD`() { assertEquals(1, 1) }", "fun `MARKER_NEW`() { assertEquals(1, 1) }", "src/test/kotlin/AppTest.kt"),
    ).toBe(false);
  });

  it.each([
    ['value becoming "\\x73kip" from "concurrent"', 'const mode = "concurrent";', 'const mode = "\\x73kip";', "tests/a.test.js"],
    ['value becoming "\\x73kip" from "skip"', 'const mode = "skip";', 'const mode = "\\x73kip";', "tests/a.test.js"],
    ["import from module", 'import { f } from "../src/real.js";', 'import { f } from "../src/stub.js";', "tests/a.test.js"],
    ["side-effect import", 'import "real";', 'import "stub";', "tests/a.test.js"],
    ["dynamic import", 'await import("real")', 'await import("stub")', "tests/a.test.js"],
    ["require call", 'require("real")', 'require("stub")', "tests/a.test.js"],
    ["vi.mock call", 'vi.mock("real", make)', 'vi.mock("stub", make)', "tests/a.test.js"],
    ["vi.importActual call", 'vi.importActual("real")', 'vi.importActual("stub")', "tests/a.test.js"],
    [
      "multiline import before from",
      'import {\n  first,\n  second,\n} from "real";',
      'import {\n  first,\n  second,\n} from "stub";',
      "tests/a.test.js",
    ],
    ["relative path anywhere", 'load("./real.json")', 'load("./stub.json")', "tests/a.test.js"],
    ["Python patch target", 'patch("app.real")', 'patch("app.stub")', "tests/test_a.py"],
    ["Python importlib.import_module", 'importlib.import_module("real")', 'importlib.import_module("stub")', "tests/test_a.py"],
    ["vi.mock call with spaces before module", `vi.mock(${" ".repeat(300)}"real", make)`, `vi.mock(${" ".repeat(300)}"stub", make)`, "tests/a.test.js"],
    ["from with spaces before module", `from${" ".repeat(300)}"real";`, `from${" ".repeat(300)}"stub";`, "tests/a.test.js"],
    ["require call with block comment before module", 'require(/* module */ "real")', 'require(/* module */ "stub")', "tests/a.test.js"],
    ["dynamic import with block and line comments before module", 'import(/* one */ // two\n"real")', 'import(/* one */ // two\n"stub")', "tests/a.test.js"],
    ["import from with block comment before module", 'import { f } from /* here */ "real";', 'import { f } from /* here */ "stub";', "tests/a.test.js"],
    ["vi.mock call with block comment before parens", 'vi.mock /* here */ ("real", make)', 'vi.mock /* here */ ("stub", make)', "tests/a.test.js"],
    ["computed method name with block comment before bracket", 'it/* here */["concurrent"]("works", run);', 'it/* here */["MARKER_NEW"]("works", run);', "tests/a.test.js"],
    ["quoted option name with block comment before colon", 'it("case", { "concurrent" /* here */ : true }, fn);', 'it("case", { "MARKER_NEW" /* here */ : true }, fn);', "tests/a.test.js"],
    ["quoted object method", 'const obj = { "run"() {} };', 'const obj = { "go"() {} };', "tests/a.test.js"],
    ["quoted class method", 'class C { "onClose"() {} }', 'class C { "onOpen"() {} }', "tests/a.test.js"],
    ["quoted class method with block comment before parens", 'class C { "onClose" /* here */ () {} }', 'class C { "onOpen" /* here */ () {} }', "tests/a.test.js"],
    ["quoted class field", 'class C { "one" = 1; }', 'class C { "two" = 1; }', "tests/a.test.js"],
    ["Python patch target with line comment before module", 'patch(  # here\n"app.real")', 'patch(  # here\n"app.stub")', "tests/test_a.py"],
    ["Python __import__", '__import__("real")', '__import__("stub")', "tests/test_a.py"],
    ["Python getattr", 'getattr(obj, "real")', 'getattr(obj, "stub")', "tests/test_a.py"],
    ["Python setattr", 'setattr(obj, "real", fake)', 'setattr(obj, "stub", fake)', "tests/test_a.py"],
    ["Python patch.object", 'patch.object(obj, "real")', 'patch.object(obj, "stub")', "tests/test_a.py"],
    ["Python monkeypatch.setattr", 'monkeypatch.setattr("app.real", fake)', 'monkeypatch.setattr("app.stub", fake)', "tests/test_a.py"],
    ["Python pytest.importorskip", 'pytest.importorskip("real")', 'pytest.importorskip("stub")', "tests/test_a.py"],
    ["JS vi.spyOn", 'vi.spyOn(obj, "real")', 'vi.spyOn(obj, "stub")', "tests/a.test.js"],
    ["JS vi.stubGlobal", 'vi.stubGlobal("real", fake)', 'vi.stubGlobal("stub", fake)', "tests/a.test.js"],
    ["JS vi.stubEnv", 'vi.stubEnv("real", "1")', 'vi.stubEnv("stub", "1")', "tests/a.test.js"],
    ["JS require.resolve", 'require.resolve("real")', 'require.resolve("stub")', "tests/a.test.js"],
    ["JS jest.createMockFromModule", 'jest.createMockFromModule("real")', 'jest.createMockFromModule("stub")', "tests/a.test.js"],
    ["JS Reflect.get", 'Reflect.get(obj, "real")', 'Reflect.get(obj, "stub")', "tests/a.test.js"],
    ["JS Object.defineProperty", 'Object.defineProperty(obj, "real", d)', 'Object.defineProperty(obj, "stub", d)', "tests/a.test.js"],
    ["TS optional quoted class method", 'class C { "run"?() {} }', 'class C { "go"?() {} }', "tests/a.test.ts"],
    ["TS generic quoted class method", 'class C { "run"<T>() {} }', 'class C { "go"<T>() {} }', "tests/a.test.ts"],
    ["TS definite assignment quoted class field", 'class C { "run"!: string }', 'class C { "go"!: string }', "tests/a.test.ts"],
    ["Python getattr across newline after floor division", 'x = 10 // getattr(\nobj, "real")', 'x = 10 // getattr(\nobj, "stub")', "tests/test_a.py"],
    ["Python subscript across newline after floor division", 'x = 10 // obj[\n"real"]', 'x = 10 // obj[\n"stub"]', "tests/test_a.py"],
    ["JS require opened after division and closed below", 'const x = 10 / require(\n"real");', 'const x = 10 / require(\n"stub");', "tests/a.test.js"],
    ["JS vi.mock with grouped division closed below", 'vi.mock(a / (b\n), "real");', 'vi.mock(a / (b\n), "stub");', "tests/a.test.js"],
    ["Python pytest.mark.skipif", '@pytest.mark.skipif("False", reason="x")', '@pytest.mark.skipif("True", reason="x")', "tests/test_a.py"],
    ["Python pytest.mark.xfail", '@pytest.mark.xfail("False")', '@pytest.mark.xfail("True")', "tests/test_a.py"],
    ["Python exec", 'exec("real")', 'exec("stub")', "tests/test_a.py"],
    ["Python eval", 'eval("real")', 'eval("stub")', "tests/test_a.py"],
    ["JS eval", 'eval("real")', 'eval("stub")', "tests/a.test.js"],
    ["JS new Function", 'new Function("real")', 'new Function("stub")', "tests/a.test.js"],
    ["JS it.skipIf", 'it.skipIf("real")', 'it.skipIf("stub")', "tests/a.test.js"],
    ["JS it.runIf", 'it.runIf("real")', 'it.runIf("stub")', "tests/a.test.js"],
  ])("returns false for %s", (_label, oldText, newText, path) => {
    expect(isRename(oldText, newText, path)).toBe(false);
  });

  it.each([
    [
      "a string with an escaped quote renamed",
      'expect(val).toBe("say \\"MARKER_OLD\\"");',
      'expect(val).toBe("say \\"MARKER_NEW\\"");',
      "tests/a.test.js",
    ],
    [
      "a value renamed in a file whose imports do not change",
      'import { f } from "../src/real.js";\nexpect(f("MARKER_OLD")).toBe("MARKER_OLD");',
      'import { f } from "../src/real.js";\nexpect(f("MARKER_NEW")).toBe("MARKER_NEW");',
      "tests/a.test.js",
    ],
    [
      "a text that holds a slash and is not a relative path",
      'expect(val).toBe("MARKER_OLD/one");',
      'expect(val).toBe("MARKER_NEW/one");',
      "tests/a.test.js",
    ],
    [
      "a string renamed after a block comment inside a call",
      'expect(/* here */ "MARKER_OLD").toBe(value);',
      'expect(/* here */ "MARKER_NEW").toBe(value);',
      "tests/a.test.js",
    ],
    [
      "a value compared from the left in Python",
      'assert "MARKER_OLD" == value',
      'assert "MARKER_NEW" == value',
      "tests/test_a.py",
    ],
    [
      "a value compared from the left in JS",
      'ok("MARKER_OLD" === value);',
      'ok("MARKER_NEW" === value);',
      "tests/a.test.js",
    ],
    ["a value in a call beside an unchanged vi.spyOn", 'vi.spyOn(obj, "real"); expect(run("MARKER_OLD")).toBe(1);', 'vi.spyOn(obj, "real"); expect(run("MARKER_NEW")).toBe(1);', "tests/a.test.js"],
    ["a number changed after Python floor division", "assert 10 // 2 == 5", "assert 10 // 3 == 5", "tests/test_a.py"],
    [
      "a value renamed after Python floor division",
      'x = 10 // 2; assert value == "MARKER_OLD"',
      'x = 10 // 2; assert value == "MARKER_NEW"',
      "tests/test_a.py",
    ],
    ["a value compared with < from the left in Python", 'assert "MARKER_OLD" < value', 'assert "MARKER_NEW" < value', "tests/test_a.py"],
    ["a value compared with < from the left in JS", 'ok("MARKER_OLD" < value);', 'ok("MARKER_NEW" < value);', "tests/a.test.js"],
  ])("returns true for %s", (_label, oldText, newText, path) => {
    expect(isRename(oldText, newText, path)).toBe(true);
  });
});

describe("lostLines", () => {
  it.each([
    [
      "a dropped check beside a rename names only that line",
      'expect(a).toBe("MARKER_OLD");\nexpect(b).toBe("MARKER_DROP");',
      'expect(a).toBe("MARKER_NEW");',
      ['expect(b).toBe("MARKER_DROP");'],
    ],
    [
      "a renamed value with nothing dropped gives []",
      'expect(a).toBe("MARKER_OLD");\nexpect(b).toBe("MARKER_KEEP");',
      'expect(a).toBe("MARKER_NEW");\nexpect(b).toBe("MARKER_KEEP");',
      [],
    ],
    [
      "two equal checks with one dropped names one",
      'expect(a).toBe("MARKER_DUP");\nexpect(a).toBe("MARKER_DUP");',
      'expect(a).toBe("MARKER_DUP");',
      ['expect(a).toBe("MARKER_DUP");'],
    ],
  ])("%s", (_label, oldText, newText, expected) => {
    expect(lostLines(oldText, newText)).toEqual(expected);
  });
});
