import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0160: each home links to the Factory article. KJL-TSK-0170: from the cast
// block, without the still, whose Play and Restart buttons could not be pressed.
const read = (path) => readFileSync(new URL(`../../apps/landing/public/${path}`, import.meta.url), "utf8");
const block = (html) => html.match(/<section class="band cast-band" id="cast">[\s\S]*?<\/section>/)?.[0] ?? "";

describe.each([
  ["index.html", "/factory/"],
  ["es/index.html", "/es/factory/"],
])("the Factory link of %s", (home, article) => {
  const html = read(home);

  it("no longer shows the still of the Factory", () => {
    expect(html).not.toContain("factory-hu-3870.jpg");
  });

  it("links to the article in its own language", () => {
    expect(block(html)).toContain(`<a href="${article}">`);
  });

  it("keeps a single cache key for the home's own assets", () => {
    const keys = [...html.matchAll(/"\/(?:css|film|js)\/[^"?]+\?v=([\d.]+)"/g)].map(([, key]) => key);
    expect(keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(1);
  });
});
