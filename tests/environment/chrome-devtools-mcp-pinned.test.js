import { describe, it, expect } from "vitest";
import fs from "node:fs";

const files = [".mcp.json", ".rulesync/mcp.json", "scripts/install.js"];
const packageName = "chrome-devtools-mcp";

// Resolve simple string constants so a shared installer spec can be checked too.
const specsIn = (text) => {
  const constants = Object.fromEntries(
    [...text.matchAll(/\bconst\s+(\w+)\s*=\s*["'`]([^"'`$]*)["'`]/g)]
      .map((match) => [match[1], match[2]]),
  );
  const resolved = text.replace(/\$\{(\w+)\}/g, (match, name) => constants[name] ?? match);
  return [...resolved.matchAll(/\bchrome-devtools-mcp(?:@[^\s"'`\\,\]})]*)?/g)]
    .map((match) => match[0]);
};

const exactVersion = (spec) => /^chrome-devtools-mcp@\d+\.\d+\.\d+$/.test(spec);

describe("Chrome DevTools MCP version", () => {
  it("rejects floating, ranged and missing versions and accepts an exact version", () => {
    expect(["latest", "^1.2.3", "~1.2.3", "*", ""].map((version) =>
      exactVersion(`${packageName}${version ? `@${version}` : ""}`),
    )).toEqual([false, false, false, false, false]);
    expect(exactVersion(`${packageName}@1.2.3`)).toBe(true);
  });

  it("resolves a shared installer constant and still detects unversioned specs", () => {
    const text = 'const spec = "chrome-devtools-mcp@1.2.3";\n`run ${spec}`;\n"chrome-devtools-mcp"';
    expect(specsIn(text)).toEqual([
      "chrome-devtools-mcp@1.2.3", "chrome-devtools-mcp@1.2.3", "chrome-devtools-mcp",
    ]);
  });

  it("uses the same exact version in every referenced file", () => {
    const found = files.flatMap((file) => {
      const specs = specsIn(fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
      expect(specs.length, `${file}: no ${packageName} specification found`).toBeGreaterThan(0);
      return specs.map((spec) => ({ file, spec }));
    });
    for (const { file, spec } of found) {
      expect(exactVersion(spec), `${file}: ${spec} is not an exact version`).toBe(true);
      expect(spec, `${file}: ${spec} differs from ${found[0].file}: ${found[0].spec}`).toBe(found[0].spec);
    }
  });
});
