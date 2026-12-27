import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0155 / KJL-TSK-0175: the method's pieces are the kj stage characters
// (film/stage-characters.js) standing on one frame (film/piece.js): plinth, plate and light.
const filmUrl = (path) => new URL(`../../apps/landing/public/film/${path}`, import.meta.url);
const read = (path) => readFileSync(filmUrl(path), "utf8");

describe("film pieces", () => {
  const frame = read("piece.js");

  it("stands a stage character on the plinth, keeping the light, the catch and the shake", () => {
    // KJC-TSK-1713: an optional tint paints the plinth; the film leaves it out.
    expect(frame).toContain("export function createPiece(index, name, { kind, character, tint = null })");
    for (const api of ["setLight(gold, red = 0, busy = 0)", "catch(level)", "shake(amount, t)"]) expect(frame).toContain(api);
    for (const call of ["character.setLight(gold, red, busy)", "character.catch(level)", "character.shake(amount, t)"]) {
      expect(frame).toContain(call);
    }
  });

  it("scales the character so the diff, centred at PIECE.catchY, rests on its top", () => {
    expect(frame).toContain("export const PIECE = { w: 1, plinth: 0.3, d: 0.62, catchY: 1.66 };");
    expect(frame).toContain("(PIECE.catchY - DIFF_SIZE / 2 - PIECE.plinth) / character.height");
    expect(frame).not.toContain("handsY");
    expect(frame).toContain("character.group.position.y = PIECE.plinth");
  });

  it("keeps the crates' plate and colours, with no face or arms of its own", () => {
    expect(frame).toContain("import { labelTexture, KINDS, RED, DIFF_SIZE } from './props.js'");
    expect(frame).not.toContain("./parts.js");
    expect(frame).not.toMatch(/createFace|createArm/);
  });

  it("retires the old piece bodies", () => {
    expect(existsSync(filmUrl("pieces"))).toBe(false);
    for (const page of ["../index.html", "../es/index.html"]) {
      const html = read(page);
      expect(html).not.toContain("/film/pieces/");
      expect(html).not.toContain("?v=5.0.8");
      expect(html).toMatch(/"\/film\/piece\.js": "\/film\/piece\.js\?v=5\.62\.\d+"/);
    }
  });
});

// KJL-TSK-0156 / KJL-TSK-0175: the film casts the stage characters, one per slot.
describe("film cast", () => {
  const cast = read("cast.js");
  const score = read("score.js");
  const main = read("main.js");

  it("stands one stage character per slot, in the film's order", () => {
    expect(cast).toContain("export function createCast(scene, tools, fresh, characterFor)");
    expect(cast).toContain("import { CHARACTER_IDS } from './stage-characters.js'");
    expect(cast).toContain("createPiece(i, name, { kind, character: characterFor(CHARACTER_IDS[i]) })");
    expect(cast).not.toMatch(/pieces\/|BODIES/);
    expect(read("props.js")).not.toContain("createCrate");
  });

  it("loads the stage characters and starts the film in one try, or shows the still hero with a warning", () => {
    expect(main).toContain("import { loadStageCharacters } from './stage-characters.js'");
    const tryBlock = main.match(/try \{([\s\S]*?)\} catch \(error\) \{([\s\S]*?)\n {2}\}/);
    expect(tryBlock, "the film's start has a try/catch").not.toBeNull();
    expect(tryBlock[1]).toMatch(/characterFor = await loadStageCharacters\(\)/);
    expect(tryBlock[1]).toContain("start(characterFor)");
    expect(tryBlock[2]).toMatch(/console\.warn\('\[film\] [^']*showing the still hero instead of the film\.', error\)/);
    expect(tryBlock[2]).toContain("showStillHero()");
    expect(main).toContain("createCast(scene, TOOLS, FRESH, characterFor)");
    expect(main.match(/function showStillHero\(/g)).toHaveLength(1);
    expect(main.match(/showStillHero\(\)/g).length).toBeGreaterThanOrEqual(2);
  });

  it("flashes the TDD light red as a diff lands, then green", () => {
    expect(score).toContain("Math.max(pulse(t, rogueLand, 0.3), pulse(t, land, 0.3))");
    expect(score).toMatch(/i === 0/);
  });

  it("turns the Sonar light blue for an instant as the diff lands, then green; only on its slot", () => {
    expect(score).toContain("import { CHARACTER_IDS } from './stage-characters.js'");
    expect(score).toContain("CHARACTER_IDS.indexOf('sonar')");
    expect(score).toMatch(/i === SONAR_SLOT \? pulse\(t, land, 0\.3\) : 0/);
    expect(score).toContain("piece.setLight(Math.max(byRogue, byHonest), red, scanning)");
    expect(score).not.toMatch(/i === 4\b/);
  });

  it("passes the diff between raised hands, and lets AI review shake its head before the throw", () => {
    expect(score).toContain("piece.catch(");
    expect(score).toMatch(/pieces\[REFUSING_PIECE\]\.shake\(/);
  });
});
