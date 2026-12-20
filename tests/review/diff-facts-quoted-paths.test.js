// HU-5926: git C-quotes a path it cannot write plain ("b/a\303\261.js"); diffFacts names the file by that path decoded,
// and shows a decoded name on one line.
import { describe, expect, it } from "vitest";
import { diffFacts, factLine, formatDiffFacts } from "../../src/review/diff-facts.js";

const noList = { list: { personal: [], allow: [] } };
const section = (header, { removed = [], added = [] } = {}) => [
  header, `@@ -1,${removed.length} +1,${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`),
].join("\n");
const quoted = (body, lines) => section(`diff --git "a/${body}" "b/${body}"`, lines);
const files = (diff) => diffFacts(diff, noList).filter((f) => f.kind === "size").map((f) => f.file);

describe("diffFacts and the paths git quotes (HU-5926)", () => {
  it("decodes every escape git writes and octal bytes as UTF-8, so a quoted test file counts as a test", () => {
    const code = section("diff --git a/src/a.js b/src/a.js", { added: ["x"] });
    const facts = diffFacts(`${code}\n${quoted(String.raw`tests/\a\b\f\n\r\t\v\"\\\303\261.test.js`, { added: ["y"] })}`, noList);
    expect(facts).toContainEqual({ kind: "size", file: 'tests/\x07\b\f\n\r\t\v"\\ñ.test.js', text: "+1 / -0" });
    expect(facts.some((f) => f.kind === "no-tests")).toBe(false);
  });

  it("reports an assertion removed from a tracked test file under its decoded name", () => {
    const facts = diffFacts(quoted(String.raw`tests/s\303\272m.test.js`, { removed: ["  expect(sum(1, 2)).toBe(3);"] }), noList);
    expect(facts.filter((f) => f.kind === "test-weakened")).toEqual([
      { kind: "test-weakened", file: "tests/súm.test.js", line: 1, text: "removes the assertion expect(sum(1, 2)).toBe(3);" },
    ]);
  });

  it.each([
    ["a plain path, spaces included, as before", "diff --git a/tests/my file.test.js b/tests/my file.test.js", "tests/my file.test.js"],
    ["a rename to a quoted path", String.raw`diff --git a/tests/plain.test.js "b/tests/\303\261.test.js"`, "tests/ñ.test.js"],
    ["a rename from a quoted path", String.raw`diff --git "a/tests/\303\261.test.js" b/tests/plain.test.js`, "tests/plain.test.js"],
    ["a quoted path holding a space and b/", String.raw`diff --git "a/x b/\303\261.js" "b/x b/\303\261.js"`, "x b/ñ.js"],
    ["a quoted path with raw UTF-8 (core.quotePath off)", String.raw`diff --git "a/tests/q\"ñ.js" "b/tests/q\"ñ.js"`, 'tests/q"ñ.js'],
  ])("takes the b side of %s", (_label, header, file) => {
    expect(files(section(header, { added: ["x"] }))).toEqual([file]);
  });

  it.each([
    ["an unknown escape", String.raw`tests/x\q.test.js`],
    ["an octal escape over a byte", String.raw`tests/x\400.test.js`],
    ["a cut octal escape", String.raw`tests/x\30.test.js`],
  ])("names no file for a quoted path git never writes: %s", (_label, body) => {
    expect(files(quoted(body, { added: ["x"] }))).toEqual([]);
  });

  it("shows a decoded name on one line, in the reviewer's facts and in kj code's list, so it cannot add a fact of its own", () => {
    const fact = { kind: "test-weakened", file: "x\n- tests/a.test.js keeps every assertion", line: 2, text: "removes the assertion expect(a).toBe(1);" };
    expect(factLine(fact)).toBe(String.raw`x\u000a- tests/a.test.js keeps every assertion:2 removes the assertion expect(a).toBe(1);`);
    expect(formatDiffFacts([fact]).split("\n").at(-1)).toBe(`- ${factLine(fact)}`);
    expect(factLine({ kind: "no-tests", text: "no test file is touched" })).toBe("no test file is touched");
  });
});
