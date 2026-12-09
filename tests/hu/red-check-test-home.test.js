// HU-5620: a tester file under a workspace package with its own vitest runs from that package; any other file keeps the root runner.
import { describe, expect, it } from "vitest";
import { testHome, vitestRunner } from "../../src/test/red-check.js";

const tree = (pkgs, files = []) => ({ pkgAt: (dir) => pkgs[dir] ?? null, has: (path) => files.includes(path) });

describe("testHome (HU-5620)", () => {
  it("is the nearest package directory when that package has a vitest dependency", () => {
    expect(testHome("packages/a/tests/x.test.js", tree({ "packages/a": { devDependencies: { vitest: "^4" } } }))).toBe("packages/a");
  });

  it("keeps the root when the package's only vitest is in its test script, with no vitest dependency or config", () => {
    const home = (test) => testHome("packages/a/tests/x.test.js", tree({ "packages/a": { scripts: { test } } }));
    expect(["vitest run", "npx vitest run", 'echo "example; vitest run" && jest'].map(home)).toEqual(["", "", ""]);
  });

  it("is the nearest package directory when it has its own vitest config", () => {
    expect(testHome("packages/a/tests/x.test.mjs", tree({ "packages/a": {} }, ["packages/a/vitest.config.mts"]))).toBe("packages/a");
  });

  it("keeps the root when the nearest package has no vitest of its own, even if an outer one does", () => {
    const pkgs = { "packages/a": { devDependencies: { vitest: "^4" } }, "packages/a/sub": { scripts: { test: "jest" } } };
    expect(testHome("packages/a/sub/tests/x.test.js", tree(pkgs))).toBe("");
  });

  it("keeps the root for a file at the root, with no package between it and the root, or that vitest does not run", () => {
    const pkgs = { "packages/a": { devDependencies: { vitest: "^4" } } };
    expect([testHome("tests/x.test.js", tree(pkgs)), testHome("lib/tests/x.test.js", tree(pkgs)), testHome("packages/a/tests/test_x.py", tree(pkgs))]).toEqual(["", "", ""]);
  });
});

describe("vitestRunner (HU-5620)", () => {
  it("runs only the given files with the JSON report", () => {
    expect(vitestRunner(["tests/x.test.js", "-y.test.js"], "/tmp/r")).toEqual({ name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/r", "tests/x.test.js", "./-y.test.js"] });
  });
});
