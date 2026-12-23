import { describe, expect, it } from "vitest";
import { ownsVitest } from "../../src/test/red-check.js";

describe("ownsVitest (HU-6060)", () => {
  it.each(["dependencies", "devDependencies"])("recognizes vitest in %s", (section) => {
    expect(ownsVitest({ [section]: { vitest: "^4" } }, () => false)).toBe(true);
  });

  it.each(["js", "mjs", "cjs", "ts", "mts", "cts"])("recognizes vitest.config.%s", (extension) => {
    expect(ownsVitest({}, (name) => name === `vitest.config.${extension}`)).toBe(true);
  });

  it("does not claim vitest for a node:test package without a vitest dependency or config", () => {
    expect(ownsVitest({ scripts: { test: "node --test" } }, () => false)).toBe(false);
  });

  it("does not claim vitest for a package without its own runner", () => {
    expect(ownsVitest({}, () => false)).toBe(false);
  });
});
