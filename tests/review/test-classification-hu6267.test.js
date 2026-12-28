import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { budgetedNet } from "../../src/review/loc-budget.js";
import { testFiles } from "../../src/test/contract.js";

const cases = [
  ["cart/cart_test.go", true],
  ["spec/cart_spec.rb", true],
  ["Tests/ShopTests/CartTests.swift", true],
  ["Shop.Tests/CartTests.cs", true],
  ["lib/cart_test.dart", true],
  ["src/test_cart.py", true],
  ["src/test/red-check.js", false],
  ["contest.go", false],
  ["latest_testing.rb", false],
  ["lib/test_utils/helper.js", false],
  ["my_test.config.go", false],
  ["foo.test.js", true],
  ["foo.spec.ts", true],
  ["__tests__/a.js", true],
  ["tests/FooTest.php", true],
  ["src/test/java/CartTest.java", true],
  ["src/test/kotlin/CartTest.kt", true],
  ["packages/shop/spec/cart.rb", true],
  ["packages/shop/spec/cart_spec.rb", true],
  ["app/androidTestDebug/Cart.kt", true],
  ["src/test/helper.test.js", true],
];

describe("HU-6267 test classification", () => {
  it.each(cases)("budgets %s on the correct side", (path, isTest) => {
    expect(budgetedNet(`12\t2\t${path}`)).toEqual({
      net: 10, codeNet: isTest ? 0 : 10, testNet: isTest ? 10 : 0, exempt: 0,
    });
  });

  it("agrees with the coder contract on the same conventionally named tests", () => {
    const paths = cases.filter(([, isTest]) => isTest).map(([path]) => path);
    expect(testFiles(paths)).toEqual(paths);
    expect(paths.map((path) => budgetedNet(`1\t0\t${path}`).testNet)).toEqual(paths.map(() => 1));
  });

  it("uses one imported classifier in the tester guard, coder contract and budget", () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
    const modules = ["src/commands/test-author.js", "src/test/contract.js", "src/review/loc-budget.js"];
    const imports = modules.map((file) => {
      const source = readFileSync(resolve(root, file), "utf8");
      return [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["'](\.[^"']+)["']/g)].flatMap((match) =>
        match[1].split(",").map((name) => ({ name: name.trim(), module: resolve(root, dirname(file), match[2]) })));
    });
    const shared = imports[0].filter((candidate) => imports.slice(1).every((list) =>
      list.some((item) => item.module === candidate.module && item.name === candidate.name)));
    expect(shared.length).toBeGreaterThan(0);
  });
});
