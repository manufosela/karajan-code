// HU-5498: limits of "only the input changed".
import { describe, expect, it } from "vitest";
import { diffFacts } from "../../src/review/diff-facts.js";

const fileDiff = (name, lines) => [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, "@@ -1,2 +1,2 @@", ...lines];
const facts = (...files) => diffFacts(files.flat().join("\n"), { list: { personal: [], allow: [] } }).filter((f) => f.kind !== "size");
const kinds = (lines) => facts(fileDiff("tests/sum.test.js", lines)).map((f) => f.kind);

describe("an assertion whose input changes (HU-5498)", () => {
  it("lets one added assertion cover only one removed", () => {
    expect(kinds(["-expect(sum(1)).toBe(0);", "-expect(sum(2)).toBe(0);", "+expect(sum(3)).toBe(0);"]))
      .toEqual(["assertion-rewritten", "test-weakened"]);
  });

  it("does not count brackets inside a string input", () => {
    expect(kinds(["-expect(parse(\"a\")).toBe(0);", "+expect(parse(\"a) (b\")).toBe(0);"]))
      .toEqual(["assertion-rewritten"]);
  });

  it("is still test-weakened when a regex literal hides where the input ends", () => {
    expect(kinds(["-assert.strictEqual(count(/\\(/), 1);", "+assert.strictEqual(count(/x\\(/), 0);"]))
      .toEqual(["test-weakened"]);
  });

  it("is still test-weakened when a template literal hides where the input ends", () => {
    expect(kinds(["-assert.strictEqual(count(`a${`(`}`), 1);", "+assert.strictEqual(count(`ab${`(`}`), 0);"]))
      .toEqual(["test-weakened"]);
  });

  it("is still test-weakened when the subject has no call to take an input", () => {
    expect(kinds(["-expect(result).toBe(0);", "+expect(other).toBe(0);"])).toEqual(["test-weakened"]);
  });

  it("takes the rewrite on the same subject first and leaves the new input to another removed assertion", () => {
    const lines = ["-expect(sum(1)).toBe(0);", "-expect(sum(2)).toBe(0);", "+expect(sum(1)).toBe(1);", "+expect(sum(3)).toBe(0);"];
    expect(facts(fileDiff("tests/sum.test.js", lines)).map((f) => f.text)).toEqual([
      "rewrites the assertion expect(sum(1)).toBe(0); as expect(sum(1)).toBe(1);",
      "rewrites the assertion expect(sum(2)).toBe(0); as expect(sum(3)).toBe(0);",
    ]);
  });

  it("does not take the rewrite of another removed assertion as the new input of one removed", () => {
    expect(kinds(["-expect(sum(2)).toBe(0);", "-expect(sum(3)).toBe(1);", "+expect(sum(3)).toBe(0);"]))
      .toEqual(["test-weakened", "assertion-rewritten"]);
  });

  it("does not take an assertion that moved, in its file or from another one, as the new input of one removed", () => {
    const valid = (input) => `expect(isValid("${input}")).toBe(true);`;
    expect(kinds([`-${valid("a")}`, `-${valid("b")}`, " done();", `+${valid("b")}`])).toEqual(["test-weakened"]);
    const fromOther = facts(fileDiff("tests/a.test.js", [`-${valid("b")}`]), fileDiff("tests/b.test.js", [`-${valid("a")}`, `+${valid("b")}`]));
    expect(fromOther.map((f) => `${f.file} ${f.kind}`)).toEqual(["tests/b.test.js test-weakened"]);
  });
});
