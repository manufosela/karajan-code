// HU-5667 (#5664): getting-started guides (EN/ES), llms.txt and examples/README.md describe the v5 flow instead of kj run.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../", import.meta.url);
const readDoc = (relPath) => readFileSync(new URL(relPath, ROOT), "utf8");

/**
 * Lines that mention `kj run` / `kj_run` outside an explicit 5.0 retirement
 * notice (e.g. "`kj run` was retired in 5.0: see MIGRATION-v5.md").
 */
function activeKjRunLines(text) {
  return text
    .split(/\r?\n/)
    .map((line, idx) => ({ lineNumber: idx + 1, line }))
    .filter(({ line }) => /\bkj[\s_]run\b/i.test(line))
    .filter(({ line }) => !/retired|retirad[oa]s?|retir[oó]|MIGRATION-v5/i.test(line));
}

/** Lines inside fenced code blocks that invoke `kj run` / `kj_run`. */
function fencedKjRunLines(text) {
  const hits = [];
  let inFence = false;
  for (const [idx, line] of text.split(/\r?\n/).entries()) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence && /\bkj[\s_]run\b/i.test(line)) {
      hits.push({ lineNumber: idx + 1, line });
    }
  }
  return hits;
}

describe.each(["docs/GETTING-STARTED.md", "docs/es/GETTING-STARTED.md"])("%s (HU-5667)", (docPath) => {
  it("never instructs users to run the retired kj run command", () => {
    const text = readDoc(docPath);
    expect(activeKjRunLines(text)).toEqual([]);
    expect(fencedKjRunLines(text)).toEqual([]);
  });

  it("describes the v5 board, brief/code and staged review flow", () => {
    const text = readDoc(docPath);
    expect(text).toMatch(/\bkj\s+hu\b/);
    expect(text).toMatch(/\bkj\s+review\s+--staged\b/);
    expect(text).toMatch(/\bkj\s+(?:code|brief)\b/);
    expect(text).toMatch(/\bkj\s+board\s+start\b/);
  });
});

describe("llms.txt (HU-5667)", () => {
  it("describes the v5 flow without presenting kj run as an active command", () => {
    const text = readDoc("llms.txt");
    expect(activeKjRunLines(text)).toEqual([]);
    expect(fencedKjRunLines(text)).toEqual([]);
    expect(text).toMatch(/\bkj\s+hu\s+add\b/);
    expect(text).toMatch(/\bkj\s+brief\b/);
    expect(text).toMatch(/\bkj\s+review\s+--staged\b/);
    expect(text).toMatch(/\bkj\s+code\b/);
  });
});

describe("examples/README.md (HU-5667)", () => {
  it("describes the v5 flow instead of kj run", () => {
    const text = readDoc("examples/README.md");
    expect(activeKjRunLines(text)).toEqual([]);
    expect(fencedKjRunLines(text)).toEqual([]);
    expect(text).toMatch(/\bkj\s+(?:hu|code|review|brief)\b/);
  });
});
