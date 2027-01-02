import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

describe("current version agrees across release files", () => {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");

  it("matches across package.json, package-lock.json top-level, and root entry", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.[""]?.version).toBe(pkg.version);
  });

  it("matches the karajan-core range in package.json and package-lock.json root entry", () => {
    const coreRange = pkg.dependencies?.["karajan-core"];
    expect(coreRange).toMatch(/^\^?\d+\.\d+\.\d+/);
    expect(lock.packages?.[""]?.dependencies?.["karajan-core"]).toBe(coreRange);
  });

  it("is the first released section after Unreleased in CHANGELOG.md", () => {
    const changelog = read("CHANGELOG.md");
    const unreleased = /^## \[Unreleased\][ \t]*$/m.exec(changelog);
    expect(unreleased).not.toBeNull();
    const afterUnreleased = changelog.slice(unreleased.index + unreleased[0].length);
    const firstReleased = afterUnreleased.match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1];
    expect(firstReleased).toBe(pkg.version);
  });

  it("appears in the kj --version line of both GETTING-STARTED guides", () => {
    const enLine = read("docs/GETTING-STARTED.md").match(/^.*kj --version.*$/m)?.[0];
    const esLine = read("docs/es/GETTING-STARTED.md").match(/^.*kj --version.*$/m)?.[0];
    expect(enLine?.match(/(\d+\.\d+\.\d+)/)?.[1]).toBe(pkg.version);
    expect(esLine?.match(/(\d+\.\d+\.\d+)/)?.[1]).toBe(pkg.version);
  });

  it("is the first release heading and sole current/actual mark in both landing index.mdx files", () => {
    for (const [rel, mark] of [
      ["apps/landing/docs/src/content/docs/index.mdx", "(current)"],
      ["apps/landing/docs/src/content/docs/es/index.mdx", "(actual)"],
    ]) {
      const headings = read(rel).match(/^### v.*$/gm) ?? [];
      expect(headings.length).toBeGreaterThan(0);
      expect(headings[0].match(/^### v(\d+\.\d+\.\d+)\b/)?.[1]).toBe(pkg.version);
      const marked = headings.filter((h) => h.includes(mark));
      expect(marked).toHaveLength(1);
      expect(marked[0]).toBe(headings[0]);
    }
  });
});
