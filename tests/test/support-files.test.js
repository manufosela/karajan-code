// HU-6249: support files (fixtures, data, helpers, conftest) are split from runnable test files.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isRunnableTest, splitSupport } from "../../src/test/support-files.js";

let dir;
const put = (rel, body) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-support-files-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("isRunnableTest", () => {
  it.each([
    "tests/cart.test.js",
    "tests/cart.spec.ts",
    "pkg/cart_test.go",
    "spec/cart_spec.rb",
    "tests/test_cart.py",
    "tests/cart_test.py",
  ])("accepts test-named path %s", (path) => {
    expect(isRunnableTest(dir, path)).toBe(true);
  });

  it.each([
    ["test/cart.js", "it('MARKER_IT', () => {});\n", true],
    ["test/suite.mts", "describe.only('MARKER_SUITE', () => { test.skip('x', () => {}); });\n", true],
    ["tests/helpers.js", "export const MARKER_HELPER = () => 1;\n", false],
    ["tests/missing-script.ts", null, false],
    ["tests/fixtures/cart.test.js", "it('MARKER_FIXTURE', () => {});", false],
    ["tests/line-comment.js", "// Call test('example')", false],
    ["tests/block-comment.js", "/* describe('x', () => {}) */", false],
    ["tests/string.js", "const s = \"it('x')\";", false],
    ["tests/regex.js", "export const ok = (s) => /x/.test(s);", false],
    ["tests/function.js", "function test(x) {}", false],
    ["tests/extend.js", "test.extend({});", false],
    ["tests/unclosed.js", "/* it('x')", false],
    ["tests/escaped.js", "const s = 'it\\'s test(\"x\")';", false],
  ])("judges script %s by whether it declares a test", (path, body, expected) => {
    if (body !== null) put(path, body);
    expect(isRunnableTest(dir, path)).toBe(expected);
  });

  it.each([
    "tests/conftest.py",
    "tests/helpers.py",
    "tests/__init__.py",
    "tests/test/fixtures/report.xml",
    "tests/fixtures/REPORT.XML",
    "tests/data.json",
    "tests/README.md",
    "tests/matrix.csv",
    "tests/fixtures/cart.test.json",
    "tests/__snapshots__/cart.test.js.snap",
    "tests/setup.sh",
    "tests/helpers.rb",
    "spec/spec_helper.rb",
    "pkg/helpers.go",
    "tests/Helper.php",
    "tests/TestHelper.java",
    "tests/data.jsonl",
    "tests/Makefile",
    "tests/TestCase.php",
  ])("treats %s as a non-runnable support file", (path) => {
    expect(isRunnableTest(dir, path)).toBe(false);
  });

  it.each([
    "tests/CartTest.php",
    "src/test/java/CartTest.java",
    "Tests/CartTests.swift",
    "Cart.Tests/CartTests.cs",
    "tests/CartTestCase.php",
  ])("keeps %s as runnable when its runner selects tests by file", (path) => {
    expect(isRunnableTest(dir, path)).toBe(true);
  });
});

describe("splitSupport", () => {
  it("separates runnable tests from support files while preserving order", () => {
    put("test/cart.js", "test('MARKER_CART', () => {});\n");
    put("tests/helpers.js", "export const MARKER_UTIL = 1;\n");
    put("tests/conftest.py", "import pytest\n");
    put("tests/test/fixtures/report.xml", "<report>MARKER_XML</report>\n");

    const result = splitSupport(dir, [
      "tests/cart.test.js",
      "tests/test/fixtures/report.xml",
      "test/cart.js",
      "tests/helpers.js",
      "tests/test_cart.py",
      "tests/conftest.py",
    ]);

    expect(result).toEqual({
      tests: ["tests/cart.test.js", "test/cart.js", "tests/test_cart.py"],
      support: ["tests/test/fixtures/report.xml", "tests/helpers.js", "tests/conftest.py"],
    });
  });

  it("puts test-named data and snapshot fixtures under support next to a real test", () => {
    expect(
      splitSupport(dir, [
        "tests/cart.test.js",
        "tests/fixtures/cart.test.json",
        "tests/__snapshots__/cart.test.js.snap",
      ]),
    ).toEqual({
      tests: ["tests/cart.test.js"],
      support: ["tests/fixtures/cart.test.json", "tests/__snapshots__/cart.test.js.snap"],
    });
  });

  it("returns empty arrays when given no paths or only support files", () => {
    put("tests/helpers.js", "export const MARKER_ONLY_HELPER = 1;\n");
    expect(splitSupport(dir, [])).toEqual({ tests: [], support: [] });
    expect(splitSupport(dir, ["tests/helpers.js", "tests/data.json"])).toEqual({
      tests: [],
      support: ["tests/helpers.js", "tests/data.json"],
    });
  });
});
