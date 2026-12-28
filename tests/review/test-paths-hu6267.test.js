import { describe, expect, it } from "vitest";
import { isTestName, prefixesOf, testDirsAbove, isConventionalTest } from "../../src/test/test-paths.js";

describe("HU-6267 shared test path conventions", () => {
  it.each([
    ["cart_test.go", true], ["cart_spec.rb", true], ["cart_test.dart", true],
    ["test_cart.py", true], ["foo.test.js", true], ["foo.spec.ts", true],
    ["contest.go", false], ["latest_testing.rb", false], ["my_test.config.go", false],
    ["red-check.js", false],
  ])("recognizes the test name %s", (name, expected) => {
    expect(isTestName(name)).toBe(expected);
  });

  it("returns only directory prefixes, from outermost to innermost", () => {
    expect(prefixesOf("src/tests/fixtures/cart.json")).toEqual(["src", "src/tests", "src/tests/fixtures"]);
    expect(prefixesOf("cart_test.go")).toEqual([]);
  });

  it("finds complete test directory names above a file", () => {
    expect(testDirsAbove("packages/shop/spec/tests/cart.rb")).toEqual(["packages/shop/spec", "packages/shop/spec/tests"]);
    expect(testDirsAbove("src/test_utils/helper.js")).toEqual([]);
    expect(testDirsAbove("src/test/red-check.js")).toEqual(["src/test"]);
  });

  it.each([
    ["cart/cart_test.go", true], ["spec/cart_spec.rb", true],
    ["Tests/ShopTests/CartTests.swift", true], ["Shop.Tests/CartTests.cs", true],
    ["lib/cart_test.dart", true], ["src/test_cart.py", true],
    ["src/test/java/CartTest.java", true], ["src/test/kotlin/CartTest.kt", true],
    ["__tests__/a.js", true], ["tests/FooTest.php", true], ["foo.test.js", true],
    ["src/test/red-check.js", false], ["contest.go", false],
    ["latest_testing.rb", false], ["lib/test_utils/helper.js", false],
  ])("classifies %s by its conventions", (path, expected) => {
    expect(isConventionalTest(path)).toBe(expected);
  });
});
