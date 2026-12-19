import { describe, it, expect } from "vitest";
import { summarizeGeneratedFiles } from "../../src/review/prompt-diff.js";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";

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

  // HU-5884: a big lockfile-only diff left the reviewer nothing to judge. Its changed lines stay, each run
  // after its owner (the less indented line above it, or the `name` beside it), which names the package.
  const lockfile = (file, ...hunks) => [`diff --git a/${file} b/${file}`, "index 111..222 100644", `--- a/${file}`, `+++ b/${file}`, ...hunks.flat()].join("\n");
  // 250 changed lines after the hunks under test, so the section is large and gets summarized.
  const filler = () => ["@@ -2000,1 +2000,251 @@", ...Array.from({ length: 250 }, (_, i) => `+filler ${i}`)];

  it("keeps a pnpm-lock.yaml dependency's owner with its changed version lines, and its changed package keys", () => {
    const importer = ["@@ -10,8 +10,8 @@ importers:", "   .:", "     dependencies:", "       postcss:",
      "-        specifier: ^8.5.32", "-        version: 8.5.32", "+        specifier: ^8.5.35", "+        version: 8.5.35",
      "       tailwindcss:", "         specifier: ^3.4.0"];
    const key = ["@@ -500,8 +500,8 @@ packages:", "     dev: true", " ", "-  /postcss@8.5.32:", "-    resolution: {integrity: sha512-old}",
      "+  /postcss@8.5.35:", "+    resolution: {integrity: sha512-new}", "     engines: {node: ^10 || ^12 || >=14}"];
    const out = summarizeGeneratedFiles(lockfile("pnpm-lock.yaml", importer, key, filler()));
    expect(out).toContain("pnpm-lock.yaml: generated file, +254 -4 lines, contents left out of this prompt\n       postcss:\n");
    expect(out).toContain(["       postcss:", ...importer.slice(4, 8), " packages:", ...key.slice(3, 7)].join("\n"));
    expect(out).not.toContain("tailwindcss");
    expect(out).not.toContain("dev: true");
  });

  it("keeps the package-lock.json entry above a changed version as its owner", () => {
    const entry = ["@@ -1000,7 +1000,7 @@", "       }", "     },", '     "node_modules/postcss": {',
      '-      "version": "8.5.32",', '+      "version": "8.5.35",', '       "dev": true,'];
    const out = summarizeGeneratedFiles(lockfile("package-lock.json", entry, filler()));
    expect(out).toContain(['     "node_modules/postcss": {', '-      "version": "8.5.32",', '+      "version": "8.5.35",', "+filler 0"].join("\n"));
    expect(out).not.toContain("     },");
  });

  it("keeps the name beside a changed Cargo.lock version once for its crate", () => {
    const crate = ["@@ -1450,9 +1450,9 @@ dependencies = [", " ", " [[package]]", ' name = "serde"', '-version = "1.0.195"', '+version = "1.0.196"',
      ' source = "registry+https://github.com/rust-lang/crates.io-index"', '-checksum = "aaa"', '+checksum = "bbb"'];
    const out = summarizeGeneratedFiles(lockfile("Cargo.lock", crate, filler()));
    expect(out).toContain([' name = "serde"', ...crate.slice(4, 6), ...crate.slice(7, 9), "+filler 0"].join("\n"));
  });

  // go.sum is summarized when the repo marks it generated (HU-4976).
  it("keeps 120 changed go.sum lines cut to 160 characters, with no owner, and counts the ones left out", () => {
    const mod = (i) => (i === 0 ? `example.com/${"m".repeat(200)}` : `golang.org/x/mod${i}`);
    const bumps = Array.from({ length: 150 }, (_, i) => [`-${mod(i)} v1.0.${i} h1:${"A".repeat(43)}=`, `+${mod(i)} v1.0.${i + 1} h1:${"B".repeat(43)}=`]);
    const out = summarizeGeneratedFiles(lockfile("go.sum", ["@@ -1,150 +1,150 @@", ...bumps.flat()]), new Set(["go.sum"]));
    const shown = out.split("\n").slice(2, -2);
    expect(shown).toHaveLength(120);
    expect(shown[0]).toBe(`-example.com/${"m".repeat(147)}`);
    expect(shown.at(-1)).toBe(`+golang.org/x/mod59 v1.0.60 h1:${"B".repeat(43)}=`);
    expect(out.endsWith("\n# 180 more changed lines left out\n")).toBe(true);
  });

  it("never ends the excerpt on an owner whose change did not fit", () => {
    const first = ["@@ -1,0 +1,119 @@", ...Array.from({ length: 119 }, (_, i) => `+entry ${i}`)];
    const out = summarizeGeneratedFiles(lockfile("pnpm-lock.yaml", first, "@@ -500,1 +500,1 @@ packages:", "-  /postcss@8.5.32:", filler()));
    expect(out).not.toContain(" packages:");
    expect(out.endsWith("+entry 118\n# 251 more changed lines left out\n")).toBe(true);
  });

  it("never takes git's no-newline marker for an owner", () => {
    const tail = ["@@ -9,1 +9,2 @@", '-    "x": 1', "\\ No newline at end of file", '+    "x": 1,', '+    "y": 2'];
    const out = summarizeGeneratedFiles(lockfile("package-lock.json", tail, filler()));
    expect(out).toContain(['-    "x": 1', '+    "x": 1,'].join("\n"));
  });

  it("adds nothing to the summary of a lockfile section without hunks", () => {
    const out = summarizeGeneratedFiles(lockfile("yarn.lock", Array.from({ length: 250 }, () => "+{")));
    expect(out).toBe("diff --git a/yarn.lock b/yarn.lock\n# yarn.lock: generated file, +250 -0 lines, contents left out of this prompt\n");
  });

  // batchDiff leaves out unreviewed a file larger than one reviewer prompt: the excerpt never makes one.
  it("keeps a summarized lockfile within one reviewer prompt", () => {
    const long = Array.from({ length: 300 }, (_, i) => `+${String(i).padEnd(300, "x")}`);
    const out = summarizeGeneratedFiles(lockfile("yarn.lock", "@@ -0,0 +1,300 @@", long));
    expect(out.length).toBeLessThanOrEqual(DIFF_CLIP_CHARS);
    expect(out).toMatch(/\n\+0x{158}\n[\s\S]*\n# \d+ more changed lines left out\n$/);
  });

  it("keeps today's one-line summary for a large generated file that is not a lockfile", () => {
    const out = summarizeGeneratedFiles(section("dist/app.min.js", 250, 1));
    expect(out).toBe("diff --git a/dist/app.min.js b/dist/app.min.js\n# dist/app.min.js: generated file, +250 -1 lines, contents left out of this prompt\n");
  });

  it("leaves a diff with no generated file exactly as it was", () => {
    const diff = [section("src/a.js", 3, 1), section("README.md", 2, 0)].join("\n");
    expect(summarizeGeneratedFiles(diff)).toBe(diff);
  });
});
