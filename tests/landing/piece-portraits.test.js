import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STATIONS } from "../../packages/hu-board/public/stage/hall-sizes.js";

// KJL-TSK-0172: the home shows the pieces as kj stage draws them today (Karajan's robot in
// costume, TDD's traffic light), so their portraits come from the stage bench, not the film's.
const landing = new URL("../../apps/landing/", import.meta.url);
const stageBench = readFileSync(new URL("portraits/stage.html", landing), "utf8");
const filmBench = readFileSync(new URL("portraits/index.html", landing), "utf8");

describe("piece portraits", () => {
  it("are the seven pieces of kj stage", () => {
    expect(STATIONS).toEqual(["tdd", "sentinel", "review", "gates", "sonar", "ledger", "steward"]);
  });

  it("are built with the stage's own robot, costumes and traffic light", () => {
    for (const module of ["cast/robot.js", "piece-costume-mesh.js", "piece-costumes.js", "traffic-light-post.js", "hall-sizes.js"]) {
      expect(stageBench).toContain(`from '../../../packages/hu-board/public/stage/${module}'`);
    }
    expect(filmBench).not.toContain("film/pieces/");
  });

  it.each(STATIONS)("ships the portrait of %s", (piece) => {
    expect(existsSync(new URL(`public/img/${piece}-320.webp`, landing))).toBe(true);
  });
});
