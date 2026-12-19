import { describe, it, expect } from "vitest";
import { summarizeGeneratedFiles } from "../../src/review/prompt-diff.js";

// KJC-BUG-0347 (#2101): a 4800-line package-lock.json went whole into the review
// prompt: the reviewer lost the 1-line package.json hunk and rejected twice, and
// Solomon's prompt hit E2BIG. A generated file enters the prompt as one summary
// line; the verdict still binds to the full diff (this is only what the model reads).
const section = (file, added, removed) => [
  `diff --git a/${file} b/${file}`,
  "index 111..222 100644",
  `--- a/${file}`,
  `+++ b/${file}`,
  "@@ -1,1 +1,1 @@",
  ...Array.from({ length: added }, (_, i) => `+added ${i}`),
  ...Array.from({ length: removed }, (_, i) => `-removed ${i}`),
].join("\n");

describe("summarizeGeneratedFiles", () => {
  it("replaces a lockfile section with a summary and keeps code sections whole", () => {
    const diff = [section("package.json", 1, 1), section("package-lock.json", 4800, 3), section("src/a.js", 2, 0)].join("\n");
    const out = summarizeGeneratedFiles(diff);
    expect(out).toContain("+added 0"); // package.json and src/a.js intact
    expect(out).toContain("diff --git a/src/a.js b/src/a.js");
    expect(out).toContain("package-lock.json: generated file, +4800 -3 lines, contents left out of this prompt");
    expect(out).not.toContain("+added 4799");
    expect(out.length).toBeLessThan(diff.length / 10);
  });

  // HU-4976 (#4947): data the repo marks linguist-generated is summarized too.
  it("summarizes a file the caller passes as generated and leaves the others whole", () => {
    const code = section("src/a.js", 2, 0);
    // fixture grown from 40 to 300 lines: HU-5881 keeps small generated sections whole
    const out = summarizeGeneratedFiles([section("data/big.json", 300, 1), code].join("\n"), new Set(["data/big.json"]));
    expect(out).toContain("data/big.json: generated file, +300 -1 lines, contents left out of this prompt");
    expect(out).not.toContain("+added 299");
    expect(out.endsWith(code)).toBe(true);
  });

  // HU-5881: a Dependabot PR touching only uv.lock reached the reviewer as an empty
  // diff and could never be approved. A small generated section enters whole.
  it("keeps a small lockfile section whole", () => {
    const diff = section("packages/radar/backend/uv.lock", 4, 4);
    expect(summarizeGeneratedFiles(diff)).toBe(diff);
  });

  it("summarizes a lockfile section of 300 changed lines", () => {
    const out = summarizeGeneratedFiles(section("package-lock.json", 150, 150));
    expect(out).toContain("package-lock.json: generated file, +150 -150 lines, contents left out of this prompt");
  });

  // HU-5881: one minified line can hold 100 KB; kept whole, it would bring back
  // KJC-BUG-0347's E2BIG. A section stays whole only when it is few bytes too.
  it("summarizes a lockfile section whose one changed line is 100 KB", () => {
    const diff = section("package-lock.json", 1, 0).replace("+added 0", `+${"x".repeat(100 * 1024)}`);
    const out = summarizeGeneratedFiles(diff);
    expect(out.length).toBeLessThan(200); // fails short, without printing the 100 KB line
    expect(out).toBe("diff --git a/package-lock.json b/package-lock.json\n# package-lock.json: generated file, +1 -0 lines, contents left out of this prompt\n");
  });

  it("keeps a small lockfile and a source file whole", () => {
    const diff = [section("uv.lock", 4, 4), section("src/a.js", 2, 0)].join("\n");
    expect(summarizeGeneratedFiles(diff)).toBe(diff);
  });

  it("leaves a diff with no generated file exactly as it was", () => {
    const diff = [section("src/a.js", 3, 1), section("README.md", 2, 0)].join("\n");
    expect(summarizeGeneratedFiles(diff)).toBe(diff);
  });
});
