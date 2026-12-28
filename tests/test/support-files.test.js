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
    ["shop/tests/tests.py", "def test_total():\n    assert False\n"],
    ["tests/cart.py", "class TestCart:\n    pass\n"],
    ["src/test/java/shop/TestCart.java", "class TestCart { @Test void total() {} }"],
    ["src/test/java/shop/CartIT.java", "class CartIT { @Test void total() {} }"],
    ...["TestFactory", "TestTemplate", "Theory"].flatMap((annotation) => [
      [`src/test/java/shop/${annotation}Check.java`, `class Check { @${annotation} void total() {} }`],
      [`src/test/java/shop/Qualified${annotation}Check.java`, `class Check { @org.junit.${annotation} void total() {} }`],
    ]),
    ["Shop.Tests/CartShould.cs", "class CartShould { [Fact] void Total() {} }"],
    ["Shop.Tests/CartTheory.cs", "class CartTheory { [Theory] void Total() {} }"],
    ["Shop.Tests/CartNunit.cs", "class CartNunit { [Test] void Total() {} }"],
    ["Shop.Tests/CartCases.cs", "class CartCases { [TestCase(1)] void Total(int x) {} }"],
    ["Shop.Tests/CartMs.cs", "class CartMs { [TestMethod] void Total() {} }"],
    ["Tests/ShopTests/CartChecks.swift", "@Test func total() {}"],
    ["Tests/ShopTests/CartChecksX.swift", "class CartChecksX: XCTestCase { func testTotal() {} }"],
    ["tests/Cart.php", "<?php class Cart { public function testTotal() {} }"],
    ["tests/CartAttribute.php", "<?php class CartAttribute { #[Test] public function total() {} }"],
    ["tests/CartQualified.php", "<?php class CartQualified { #[\\PHPUnit\\Framework\\Attributes\\Test] public function total() {} }"],
    ["tests/CartProvider.php", "<?php class CartProvider { #[DataProvider('cases'), Test] public function total() {} }"],
    ["tests/CartChecks.php", "<?php class CartChecks { /** @test */ public function total() {} }"],
    ["tests/CartDocblock.php", "<?php class CartDocblock { /**\n * Checks the total.\n * @test\n */ public function total() {} }"],
    ["spec/cart.rb", "RSpec.describe Cart do\n it 'total' do\n end\nend"],
    ["spec/order.rb", "describe Order do\n it 'total' do\n end\nend"],
    ["spec/cart_context.rb", "RSpec.context 'Cart' do\n it('total') {}\nend"],
    ["spec/cart_group.rb", "RSpec.example_group 'Cart' do\n it('total') {}\nend"],
    ["spec/cart_top_context.rb", "context 'Cart' do\n it('total') {}\nend"],
    ["Tests/ShopTests/RegexChecks.swift", "let slashOrStar = /[/*]/\n@Test func total() {}"],
    ["test/alias.js", "import fs from 'node:fs';\nimport { test as check } from 'node:test';\ncheck('total', () => {});"],
    ["test/namespace.js", "import * as t from 'node:test';\nt.test('total', () => {});"],
    ["test/default.js", "import t from 'node:test';\nt('total', () => {});"],
    ["test/required.cjs", "const { it: check } = require('node:test');\ncheck.skip('total', () => {});"],
    ["test/module.cjs", "const t = require('node:test');\nt.test('total', () => {});"],
    ["test/awaited.mjs", "const { test: check } = await import('node:test');\ncheck('total', () => {});"],
    ["test/group.ts", "import { describe as group } from 'vitest';\ngroup('cart', () => {});"],
    ["test/regex.mjs", "const slashOrStar = /[/*]/;\nit('total', () => {});"],
    ["test/quote-regex.js", "const quote = /[\"'`]/;\nit('total', () => {});"],
    ["test/specify.js", "specify('total', function () {});"],
    ["test/context.js", "context('cart', function () { specify('total', function () {}); });"],
    ["test/imported-specify.mjs", "import { specify as check } from 'mocha';\ncheck('total', () => {});"],
    ["test/typed.ts", "const identity = <T>(value: T): T => value;\nit('total', () => { identity<number>(1); });"],
    ["test/view.jsx", "const view = <div>cart</div>;\nit('total', () => {});"],
    ["Shop.Tests/CartTrait.cs", "class CartTrait { [Trait(\"Category\", \"Unit\"), Fact] void Total() {} }"],
    ["Shop.Tests/CartQualified.cs", "class CartQualified { [Xunit.Fact] void Total() {} }"],
    ["Shop.Tests/CartSuffix.cs", "class CartSuffix { [NUnit.Framework.TestAttribute] void Total() {} }"],
  ])("recognizes a test declared in %s", (path, body) => {
    put(path, body);
    expect(isRunnableTest(dir, path)).toBe(true);
  });

  it.each([
    ["tests/conftest.py", "def test_cart():\n    assert False\n"],
    ["tests/__init__.py", "def test_cart():\n    assert False\n"],
    ["tests/helpers.py", "import pytest\n@pytest.fixture\ndef test_client():\n    return 1\n"],
    ["tests/TestHelper.java", "class TestHelper { /* @Test */ String text = \"@Test\"; }"],
    ["tests/Helper.php", "<?php class Helper { /* #[Test] */ public function help() {} }"],
    ["tests/Notes.php", "<?php class Notes { /** See @test in the PHPUnit manual. */ public function help() {} }"],
    ["spec/shared_context.rb", "RSpec.shared_context 'cart' do\n let(:cart) { 1 }\nend"],
    ["Tests/ShopTests/Helper.swift", "/* @Test func total() {} */\nfunc helper() {}"],
    ["tests/helpers.rb", "# describe 'cart' do\nvalue = \"it 'cart' do\""],
    ["spec/spec_helper.rb", "RSpec.configure do |config|\nend"],
    ["tests/TestCase.php", "<?php class TestCase { public function setUp() {} }"],
    ["pkg/helpers.go", "package pkg\nfunc TestCart(t *testing.T) {}"],
    ["spec/shared.rb", "RSpec.shared_examples 'cart' do\nend"],
    ["tests/fixtures/cart.py", "def test_cart():\n    assert False\n"],
    ["tests/__snapshots__/CartIT.java", "class CartIT { @Test void total() {} }"],
    ["tests/__mocks__/cart.rb", "describe Cart do\nend"],
    ["tests/testdata/Cart.php", "<?php #[Test] function total() {}"],
    ["tests/mocks.js", "import { mock } from 'node:test';\nexport const fake = () => mock.fn();"],
    ["tests/other-module.js", "import * as t from './cart.js';\nt.test('total');"],
    ["tests/commented-import.js", "// import { test as check } from 'node:test'\nimport { check } from './check.js';\ncheck('total');"],
    ["tests/extended.js", "import { test as base } from 'vitest';\nexport const cartTest = base.extend({});"],
    ["tests/context-helper.js", "export const context = { value: 1 };"],
    ["tests/method.js", "export const cart = { it(value) { return value; }, test() { return 1; } };"],
    ["Shop.Tests/CartSetup.cs", "[TestFixtureSource] class CartSetup { [SetUp] void Up() {} }"],
  ])("keeps %s as support despite its contents", (path, body) => {
    put(path, body);
    expect(isRunnableTest(dir, path)).toBe(false);
  });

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
