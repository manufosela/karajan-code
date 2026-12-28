// HU-6257: splitProposal groups an oversized staged diff into whole-file commits within both budgets.
import { describe, expect, it } from "vitest";
import { splitProposal } from "../../src/review/commit-split.js";

const samePart = (res, a, b) =>
  (res.first.includes(a) && res.first.includes(b)) || (res.rest.includes(a) && res.rest.includes(b));

describe("splitProposal (HU-6257)", () => {
  it("groups src/a.js with tests/a.test.js in first and src/b.js with tests/b.test.js in rest", () => {
    const files = [
      { file: "src/a.js", code: 150, tests: 0 },
      { file: "src/b.js", code: 120, tests: 0 },
      { file: "tests/a.test.js", code: 0, tests: 90 },
      { file: "tests/b.test.js", code: 0, tests: 80 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(res.first.toSorted()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(res.rest.toSorted()).toEqual(["src/b.js", "tests/b.test.js"]);
  });

  it.each([
    ["JS/TS", "src/cart/total.js", "tests/cart/total.test.js"],
    ["Python", "app/cart.py", "tests/test_cart.py"],
    ["Ruby", "lib/cart.rb", "spec/cart_spec.rb"],
    ["Go", "cart.go", "cart_test.go"],
    ["PHP", "src/Cart.php", "tests/CartTest.php"],
    ["Java", "src/Cart.java", "src/test/java/CartTest.java"],
  ])("keeps %s source and test pair in the same part when they fit together (%s, %s)", (_lang, src, test) => {
    const files = [
      { file: "src/aaa.js", code: 150, tests: 0 },
      { file: "tests/aaa.test.js", code: 0, tests: 350 },
      { file: src, code: 100, tests: 0 },
      { file: test, code: 0, tests: 40 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(samePart(res, src, test)).toBe(true);
    expect(samePart(res, "src/aaa.js", "tests/aaa.test.js")).toBe(true);
    expect(res.first.length).toBeGreaterThan(0);
    expect(res.rest.length).toBeGreaterThan(0);
  });

  it("pairs sources sharing a base name in different folders with the test whose path is nearer", () => {
    const files = [
      { file: "src/billing/index.js", code: 120, tests: 0 },
      { file: "src/shipping/index.js", code: 120, tests: 0 },
      { file: "tests/billing/index.test.js", code: 0, tests: 90 },
      { file: "tests/shipping/index.test.js", code: 0, tests: 80 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(samePart(res, "src/billing/index.js", "tests/billing/index.test.js")).toBe(true);
    expect(samePart(res, "src/shipping/index.js", "tests/shipping/index.test.js")).toBe(true);
    expect(samePart(res, "src/billing/index.js", "src/shipping/index.js")).toBe(false);
  });

  it("places a test that names no staged source where it fits within the test limit", () => {
    const files = [
      { file: "src/a.js", code: 150, tests: 0 },
      { file: "tests/a.test.js", code: 0, tests: 360 },
      { file: "src/b.js", code: 120, tests: 0 },
      { file: "tests/b.test.js", code: 0, tests: 50 },
      { file: "tests/orphan.test.js", code: 0, tests: 60 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(samePart(res, "src/b.js", "tests/orphan.test.js")).toBe(true);
    expect(samePart(res, "tests/a.test.js", "tests/orphan.test.js")).toBe(false);
  });

  it("splits a pair whose combined tests exceed the test limit, keeping the source with the first test", () => {
    const files = [
      { file: "src/a.js", code: 150, tests: 0 },
      { file: "tests/a.test.js", code: 0, tests: 300 },
      { file: "tests/extra/a.test.js", code: 0, tests: 250 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(res.first.toSorted()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(res.rest).toEqual(["tests/extra/a.test.js"]);
  });

  it("reports tooBig with file, net lines, and limit for one or several files over a limit by themselves", () => {
    const oneCode = splitProposal(
      [{ file: "src/huge.js", code: 250, tests: 0 }, { file: "src/small.js", code: 50, tests: 0 }],
      { limit: 200, testLimit: 400 },
    );
    expect(oneCode.tooBig).toEqual([{ file: "src/huge.js", net: 250, limit: 200 }]);
    expect(oneCode.first).toBeUndefined();

    const oneTest = splitProposal(
      [{ file: "src/small.js", code: 50, tests: 0 }, { file: "tests/huge.test.js", code: 0, tests: 450 }],
      { limit: 200, testLimit: 400 },
    );
    expect(oneTest.tooBig).toEqual([{ file: "tests/huge.test.js", net: 450, limit: 400 }]);

    const several = splitProposal(
      [
        { file: "src/huge.js", code: 250, tests: 0 },
        { file: "src/other.js", code: 210, tests: 0 },
        { file: "tests/huge.test.js", code: 0, tests: 450 },
        { file: "src/ok.js", code: 40, tests: 0 },
      ],
      { limit: 200, testLimit: 400 },
    );
    expect(several.tooBig).toHaveLength(3);
    expect(several.tooBig).toEqual(expect.arrayContaining([
      { file: "src/huge.js", net: 250, limit: 200 },
      { file: "src/other.js", net: 210, limit: 200 },
      { file: "tests/huge.test.js", net: 450, limit: 400 },
    ]));
  });

  it("places exempt files and net-negative files in the first part without making it too big", () => {
    const files = [
      { file: "src/a.js", code: 180, tests: 0 },
      { file: "src/b.js", code: 140, tests: 0 },
      { file: "docs/guide.md", code: 0, tests: 0 },
      { file: "package-lock.json", code: 0, tests: 0 },
      { file: "src/removed.js", code: -50, tests: 0 },
    ];
    const res = splitProposal(files, { limit: 200, testLimit: 400 });
    expect(res.tooBig).toBeUndefined();
    expect(res.first).toContain("docs/guide.md");
    expect(res.first).toContain("package-lock.json");
    expect(res.first).toContain("src/removed.js");
    expect(res.rest.length).toBeGreaterThan(0);
    expect([...res.first, ...res.rest].toSorted()).toEqual(files.map((f) => f.file).toSorted());
  });

  it.each([
    [
      "two pairs",
      [
        { file: "src/a.js", code: 150, tests: 0 },
        { file: "src/b.js", code: 120, tests: 0 },
        { file: "tests/a.test.js", code: 0, tests: 90 },
        { file: "tests/b.test.js", code: 0, tests: 80 },
      ],
    ],
    [
      "three sources and an orphan test",
      [
        { file: "src/a.js", code: 120, tests: 0 },
        { file: "src/b.js", code: 120, tests: 0 },
        { file: "src/c.js", code: 120, tests: 0 },
        { file: "tests/orphan.test.js", code: 0, tests: 50 },
      ],
    ],
    [
      "exempt and removing files",
      [
        { file: "docs/guide.md", code: 0, tests: 0 },
        { file: "src/a.js", code: 180, tests: 0 },
        { file: "src/b.js", code: 140, tests: 0 },
        { file: "src/removed.js", code: -50, tests: 0 },
      ],
    ],
  ])("keeps first non-empty and partial, includes every file once, and is order-independent (%s)", (_name, files) => {
    const opts = { limit: 200, testLimit: 400 };
    const forward = splitProposal(files, opts);
    const reversed = splitProposal([...files].reverse(), opts);
    const allPaths = files.map((f) => f.file).toSorted();
    expect(forward.first.length).toBeGreaterThan(0);
    expect(forward.rest.length).toBeGreaterThan(0);
    expect(forward.first.length).toBeLessThan(files.length);
    expect([...forward.first, ...forward.rest].toSorted()).toEqual(allPaths);
    expect(new Set([...forward.first, ...forward.rest]).size).toBe(files.length);
    expect(reversed).toEqual(forward);
  });

  it("keeps a file over the limit when other staged deletions bring the group within budget", () => {
    const fits = splitProposal(
      [
        { file: "src/a.js", code: 250, tests: 0 },
        { file: "src/old.js", code: -100, tests: 0 },
        { file: "src/b.js", code: 120, tests: 0 },
      ],
      { limit: 200, testLimit: 400 },
    );
    expect(fits.tooBig).toBeUndefined();
    expect(fits.first.toSorted()).toEqual(["src/a.js", "src/old.js"]);
    expect(fits.rest).toEqual(["src/b.js"]);

    const stillTooBig = splitProposal(
      [
        { file: "src/a.js", code: 250, tests: 0 },
        { file: "src/old.js", code: -20, tests: 0 },
        { file: "src/b.js", code: 120, tests: 0 },
      ],
      { limit: 200, testLimit: 400 },
    );
    expect(stillTooBig.tooBig).toEqual([{ file: "src/a.js", net: 250, limit: 200 }]);
  });
});
