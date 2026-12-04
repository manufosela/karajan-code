import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0169: the home shows the film's pieces as the same characters, so every
// piece in film/pieces has a portrait, rendered by the bench from the same module.
const landing = new URL("../../apps/landing/", import.meta.url);
const pieces = readdirSync(new URL("public/film/pieces/", landing)).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
const bench = readFileSync(new URL("portraits/index.html", landing), "utf8");

describe("piece portraits", () => {
  it("covers the seven pieces of the film", () => {
    expect(pieces).toHaveLength(7);
  });

  it.each(pieces)("renders %s on the bench and ships its portrait", (piece) => {
    expect(bench).toContain(`from '../public/film/pieces/${piece}.js'`);
    expect(existsSync(new URL(`public/img/${piece}-320.webp`, landing))).toBe(true);
  });
});
