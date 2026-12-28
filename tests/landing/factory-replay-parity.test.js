// KJL-TSK-0163 (ADR 0052): the landing's starter builds the scene the way the board's
// does. If the scene's contract changes, this fails before the factory page breaks.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (url) => readFileSync(new URL(url, import.meta.url), "utf8");
const live = read("../../packages/hu-board/public/stage/live.js");
const factory = read("../../packages/hu-board/public/stage/factory.js");
const replay = read("../../apps/landing/public/factory/replay.js");

const signature = /export function createLive\(\{([^}]*)\}, \{([^}]*)\}\)/.exec(live);
const keys = (text) => text.split(",").map((k) => k.split(":")[0].trim()).filter(Boolean);

describe("factory replay starter parity", () => {
  it("returns from buildScene every key createLive destructures, plus showRowAgents for the row posts", () => {
    expect(signature).not.toBeNull();
    const returned = /return \{([^}]*)\};/.exec(replay.slice(replay.indexOf("function buildScene")));
    const wanted = [...keys(signature[1]).filter((k) => k !== "origin"), "showRowAgents"];
    expect(wanted).toContain("scene");
    for (const key of wanted) expect(keys(returned[1])).toContain(key);
    expect(replay).toContain("showRowAgents");
  });

  it("takes exactly state, tell and counts as the second parameter, besides optional ones", () => {
    // KJC-TSK-1569: an option with a default (the board's avatar) the landing may leave out.
    expect(keys(signature[2]).filter((k) => !k.includes("="))).toEqual(["state", "tell", "counts"]);
  });

  it("buildFactory still returns hall, wall, releaseTable and spreads populate", () => {
    const body = factory.slice(factory.indexOf("export function buildFactory"));
    const ret = /return \{([^;]*)\};/.exec(body)[1];
    for (const part of ["...populate(", "hall:", "wall:", "releaseTable:"]) expect(ret).toContain(part);
  });

  it("imports from the scene only names the board's modules export", () => {
    const lists = [...replay.matchAll(/\[([^\]]+)\]\.map\(\(name\)\s*=>\s*import\(`\.\//g)].map(([, l]) => l);
    const direct = [...replay.matchAll(/import\(['"`]\.\/\$\{dir\}\/([a-z0-9-]+)\.js['"`]\)/g)].map(([, m]) => m);
    const mods = [...new Set([...lists.flatMap((l) => [...l.matchAll(/'([^']+)'/g)].map(([, m]) => m)), ...direct])];
    expect(mods).toEqual(expect.arrayContaining(["factory", "camera-fit", "frame-pace"]));
    for (const mod of mods) {
      const source = read(`../../packages/hu-board/public/stage/${mod}.js`);
      const alias = mod.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const pattern = mod === "live"
        ? /modules\.live\.([A-Za-z0-9_]+)/g
        : new RegExp(`(?:modules\\.)?\\b${alias}\\.([A-Za-z0-9_]+)`, "g");
      const destructured = [...replay.matchAll(new RegExp(`const\\s+\\{([^}]+)\\}\\s*=\\s*(?:await\\s+import\\(['"\`]\\.\\/\\$\\{dir\\}\\/${mod}\\.js['"\`]\\)|(?:modules\\.)?${alias}(?![.\\w]))`, "g"))]
        .flatMap(([, names]) => keys(names));
      const used = [...new Set([...[...replay.matchAll(pattern)].map(([, n]) => n), ...destructured])];
      expect(used.length).toBeGreaterThan(0);
      for (const name of used) expect(source).toMatch(new RegExp(`export (async )?(function|const|class) ${name}\\b`));
    }
  });
});
