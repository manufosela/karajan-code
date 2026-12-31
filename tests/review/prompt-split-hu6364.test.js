import { describe, expect, it, vi } from "vitest";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";
import { MAX_REVIEW_BATCHES, splitByFile } from "../../src/review/diff-batches.js";
import { newPath, sectionPaths } from "../../src/review/diff-facts.js";
import { fitsPrompts, partFits, promptsNeeded, sectionsByFile } from "../../src/review/prompt-split.js";

const section = (file, marker = "MARKER_CHANGE") => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
  "@@ -1 +1 @@", `+${marker}`,
].join("\n");
const largeSection = (file) => section(file, `MARKER_${"x".repeat(DIFF_CLIP_CHARS - 300)}`);

describe("HU-6364 prompt split measurement", () => {
  it.each([
    ["diff --git a/src/icon.js b/src/icon.js", "src/icon.js"],
    ["diff --git a/src/my icon.js b/src/my icon.js", "src/my icon.js"],
    ['diff --git "a/src/caf\\303\\251\\t.js" "b/src/caf\\303\\251\\t.js"', "src/café\t.js"],
  ])("decodes the actual path in %s", (header, expected) => {
    expect(newPath(header)).toBe(expected);
    expect(sectionPaths(header)).toEqual([expected]);
  });

  it("reads both rename paths and preserves an unreadable header", () => {
    const renamed = 'diff --git "a/src/caf\\303\\251.js" "b/src/new\\t.js"\nsimilarity index 100%\nrename from "src/caf\\303\\251.js"\nrename to "src/new\\t.js"';
    expect(sectionPaths(renamed)).toEqual(["src/café.js", "src/new\t.js"]);
    expect(sectionPaths("diff --git unreadable\nMARKER_CONTENT")).toEqual(["diff --git unreadable"]);
    expect(newPath("diff --git unreadable")).toBeNull();
  });

  it("keeps quoted file sections separate and loses no section", () => {
    const quoted = 'diff --git "a/src/caf\\303\\251.js" "b/src/caf\\303\\251.js"\n+MARKER_QUOTED';
    const ordinary = section("src/other.js", "MARKER_OTHER");
    const parts = splitByFile(`${quoted}\n${ordinary}`);
    expect(parts.map((part) => part.file)).toEqual(["src/café.js", "src/other.js"]);
    expect(parts.map((part) => part.text).join("\n")).toBe(`${quoted}\n${ordinary}`);
  });

  it("measures a selected part in section order even when paths are reversed", () => {
    const entries = Array.from({ length: 11 }, (_, i) => [`src/${i}.js`, largeSection(`src/${i}.js`)]);
    const fits = partFits(new Map(entries));
    expect(fits(entries.slice(0, 10).map(([name]) => name).reverse())).toBe(fitsPrompts(entries.slice(0, 10).map(([, text]) => text).join("\n")));
    expect(fits(entries.map(([name]) => name).reverse())).toBe(false);
  });
  it("counts every prompt and refuses text beyond the review cap", () => {
    const sections = Array.from({ length: MAX_REVIEW_BATCHES + 1 }, (_, i) => largeSection(`docs/part${i}.md`));
    expect(promptsNeeded(sections.join("\n"))).toBe(MAX_REVIEW_BATCHES + 1);
    expect(fitsPrompts(sections.slice(0, MAX_REVIEW_BATCHES).join("\n"))).toBe(true);
    expect(fitsPrompts(sections.join("\n"))).toBe(false);
  });

  it("rejects an individual line that no reviewer prompt can hold", () => {
    const diff = section("src/huge.js", `MARKER_${"x".repeat(DIFF_CLIP_CHARS)}`);
    expect(fitsPrompts(diff)).toBe(false);
    expect(partFits(new Map([["src/huge.js", diff]]))(["src/huge.js"])).toBe(false);
  });

  it("measures the selected files together, including docs and deletions", () => {
    const entries = Array.from({ length: MAX_REVIEW_BATCHES + 1 }, (_, i) => {
      const file = `docs/part${i}.md`;
      return [file, largeSection(file).replace("+MARKER_", "-MARKER_")];
    });
    const fits = partFits(new Map(entries));
    expect(fits(entries.slice(0, MAX_REVIEW_BATCHES).map(([file]) => file))).toBe(true);
    expect(fits(entries.map(([file]) => file))).toBe(false);
  });

  it("reads both literal paths of a rename in one section", async () => {
    const renamed = "diff --git a/src/old.js b/src/new.js\nsimilarity index 100%\nrename from src/old.js\nrename to src/new.js";
    const read = vi.fn(async () => renamed);
    const result = await sectionsByFile([{ from: "src/old.js", file: "src/new.js" }], { read, summarized: [] });
    expect(read).toHaveBeenCalledWith(["--", ":(top,literal)src/old.js", ":(top,literal)src/new.js"]);
    expect(result.get("src/new.js")).toBe(renamed);
  });

  it("measures generated files as summarized in the reviewer view", async () => {
    const generated = section("src/generated.js", `MARKER_${"x".repeat(DIFF_CLIP_CHARS)}`);
    const read = vi.fn(async () => generated);
    const result = await sectionsByFile([{ file: "src/generated.js" }], { read, summarized: ["src/generated.js"] });
    expect(read).toHaveBeenCalledWith(["--", ":(top,literal)src/generated.js"]);
    expect(result.get("src/generated.js")).toContain("generated file");
    expect(partFits(result)(["src/generated.js"])).toBe(true);
  });
});
