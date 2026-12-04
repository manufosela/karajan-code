import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyStage } from "../../apps/landing/scripts/copy-stage.mjs";
import {
  CHARACTER_IDS, characterBuilder, loadStageCharacters,
} from "../../apps/landing/public/film/stage-characters.js";
import { STATIONS } from "../../packages/hu-board/public/stage/hall-sizes.js";

// The repo installs no three: the film's bare 'three' is the stage's own bundle.
vi.mock("three", () => import("../../packages/hu-board/public/stage/three.min.js"));
// The robot's contact shadow paints a canvas; node has none, so a blank one.
const pen = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
globalThis.document ??= { createElement: () => ({ getContext: () => pen }) };
import { createRobot } from "../../packages/hu-board/public/stage/cast/robot.js";
import { dressPiece } from "../../packages/hu-board/public/stage/piece-costume-mesh.js";
import { PIECE_COSTUMES, HELD_PROPS } from "../../packages/hu-board/public/stage/piece-costumes.js";
import { createTrafficLightPost } from "../../packages/hu-board/public/stage/traffic-light-post.js";

// KJL-TSK-0174: the film's seven pieces are the characters kj stage draws today,
// built with the stage's own modules (copied into the landing at deploy, ADR 0052).
const board = new URL("../../packages/hu-board/public/", import.meta.url).pathname;
const spies = [];
const build = characterBuilder({
  createRobot: (options) => spies[spies.push(createRobot(options)) - 1],
  dressPiece, PIECE_COSTUMES, HELD_PROPS, createTrafficLightPost,
});
const restTop = (group) => {
  group.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(group).max.y;
};
const handsTop = (robot) => {
  robot.root.updateMatrixWorld(true);
  const y = (arm) => arm.hand.getWorldPosition(new THREE.Vector3()).y;
  return Math.max(y(robot.armL), y(robot.armR));
};
const meshesOf = (group) => {
  const meshes = [];
  group.traverse((o) => o.isMesh && meshes.push(o));
  return meshes;
};

describe("film stage characters", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the stage's order of the seven pieces", () => {
    expect(CHARACTER_IDS).toEqual(STATIONS);
  });

  it.each(CHARACTER_IDS.filter((id) => id !== "tdd"))("%s: catches, shakes its head, glows red", (id) => {
    const character = build(id);
    const robot = spies.at(-1);
    const low = handsTop(robot);
    expect(character).not.toHaveProperty("handsY");
    expect(character.height).toBeGreaterThan(0);
    expect(character.height).toBeCloseTo(restTop(character.group), 6);
    character.catch(1);
    expect(handsTop(robot)).toBeGreaterThan(low);
    const turns = [0.03, 0.07, 0.11].map((t) => { character.shake(1, t); return robot.head.rotation.y; });
    expect(turns.some((y) => Math.abs(y) > 0.01)).toBe(true);
    character.setLight(0, 1);
    const red = meshesOf(character.group).map((m) => m.material).filter((m) => m.emissive?.r > 0.5 && m.emissive.r > m.emissive.g);
    expect(red.length).toBeGreaterThan(0);
  });

  it.each(CHARACTER_IDS.filter((id) => id !== "tdd"))("%s: the hand that holds no prop drops its baton", (id) => {
    build(id);
    const { armL, armR } = spies.at(-1);
    const holder = PIECE_COSTUMES[id].parts.map((p) => HELD_PROPS[p]).find(Boolean);
    const free = holder === "left" ? armR : armL;
    expect(free.hand.children.some((c) => c.visible)).toBe(false);
    expect(armR.hand.children.some((c) => c.visible)).toBe(holder === "right");
  });

  it("tdd: a traffic light, green then red, with no arms nor head", () => {
    const character = build("tdd");
    const lit = () => meshesOf(character.group).filter((m) => m.geometry.type === "SphereGeometry")
      .map((m) => m.material.emissive).filter((e) => e.getHex() !== 0);
    character.setLight(1, 0);
    expect(lit().map((e) => e.g > e.r)).toEqual([true]);
    character.setLight(0, 1);
    expect(lit().map((e) => e.r > e.g)).toEqual([true]);
    expect(() => { character.catch(1); character.shake(1, 0.1); }).not.toThrow();
    expect(character).not.toHaveProperty("handsY");
    expect(character.height).toBeGreaterThan(0);
    expect(character.height).toBeCloseTo(restTop(character.group), 6);
  });

  it("refuses a piece it does not know", () => {
    expect(() => build("conductor")).toThrow(/conductor/);
  });

  describe("loadStageCharacters", () => {
    it.each([{ ok: false, status: 404 }, { ok: true, json: async () => ({}) }])("fails naming stage.json (%o)", async (answer) => {
      vi.stubGlobal("fetch", vi.fn(async () => answer));
      await expect(loadStageCharacters("/factory/")).rejects.toThrow(/\/factory\/stage\.json/);
    });

    it("builds the characters from the stage copied into the landing", async () => {
      const to = mkdtempSync(join(tmpdir(), "kj-film-stage-"));
      copyStage({ board, to });
      const stageJson = JSON.parse(readFileSync(join(to, "stage.json"), "utf8"));
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => stageJson })));
      const builder = await loadStageCharacters(`${pathToFileURL(to).href}/`);
      expect(builder("review").group.isObject3D).toBe(true);
    });
  });
});
