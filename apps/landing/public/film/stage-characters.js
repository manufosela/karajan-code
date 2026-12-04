// KJL-TSK-0174: the film's seven pieces are the characters kj stage draws today
// (Karajan's robot in costume, TDD's traffic light and, since KJC-TSK-1875,
// SonarQube's light), built with the stage's own
// modules. Per ADR 0052 the landing keeps no copy in git: each deploy copies the
// stage into factory/stage-<hash>/ and names it in factory/stage.json.
import * as THREE from 'three';
import { RED } from './props.js';

/** The film's order, the same as the stage's STATIONS (hall-sizes.js). */
export const CHARACTER_IDS = ['tdd', 'sentinel', 'review', 'gates', 'sonar', 'ledger', 'steward'];

// The film's conductor colours, and how far the arms swing from down to fully up.
const ROBOT_COLOURS = { accent: 0x34e07f, bow: 0xeef1f6 };
const SPREAD = { down: 0.3, up: 2.6 };

/** TDD: the stage's traffic light post; no arms to catch with, no head to shake. */
function trafficLightCharacter(createTrafficLightPost) {
  const post = createTrafficLightPost();
  return {
    group: post.group,
    height: restHeight(post.group),
    /** busy lights the amber lamp. */
    setLight: (gold, red = 0, busy = 0) => post.setLight(gold, red, busy),
    catch() {},
    shake() {},
  };
}

/** The Sonar lamp: red refuses, blue while the scan runs, green when the gate passes, else dark. */
function sonarLamp(gold, red, busy) {
  if (red > 0) return 'red';
  if (busy > 0) return 'blue';
  return gold > 0 ? 'green' : null;
}

/** SonarQube (since KJC-TSK-1875): the stage's Sonar light, one bulb on a short post; no arms nor head. */
function sonarLightCharacter(createSonarLight) {
  const light = createSonarLight();
  return {
    group: light.group,
    height: restHeight(light.group),
    setLight: (gold, red = 0, busy = 0) => light.setLamp(sonarLamp(gold, red, busy), performance.now()),
    catch() {},
    shake() {},
  };
}

/** The hand holding none of the costume's props drops its baton (as apps/landing/portraits/stage.html). */
function hideLooseBaton(robot, costume, HELD_PROPS) {
  const holder = costume.parts.map((part) => HELD_PROPS[part]).find(Boolean);
  const free = holder === 'left' ? robot.armR : robot.armL;
  for (const child of free.hand.children) child.visible = false;
}

/** The top (world y) of a character at rest: where the diff comes to sit on it. */
function restHeight(group) {
  group.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(group).max.y;
}

/** Karajan's robot dressed as the piece `id`, glowing like the stage's costumed-piece.js. */
function robotCharacter(id, { createRobot, dressPiece, PIECE_COSTUMES, HELD_PROPS }) {
  const costume = PIECE_COSTUMES[id];
  if (!costume) throw new Error(`kj stage has no costume for the piece "${id}"`);
  const robot = createRobot({ ...ROBOT_COLOURS, name: id });
  const trim = dressPiece(robot, costume);
  const own = trim.color.clone();
  hideLooseBaton(robot, costume, HELD_PROPS);
  const catchAt = (level) => {
    const spread = SPREAD.down + (SPREAD.up - SPREAD.down) * level;
    robot.pose('L', spread, 0);
    robot.pose('R', spread, 0);
  };
  catchAt(0);
  return {
    group: robot.root,
    height: restHeight(robot.root),
    /** gold: earned light (0..1); red: refusal flash (0..1); busy: only the lights use it. */
    setLight(gold, red = 0, busy = 0) {
      robot.setGlow(0.6 + 0.8 * Math.max(gold, red));
      trim.emissive.copy(own).multiplyScalar(gold * 0.5).lerp(RED, red);
    },
    catch: catchAt,
    shake(amount, t) { robot.head.rotation.y = amount * 0.5 * Math.sin(t * 22); },
  };
}

/** Returns (id) => character, built with the stage modules given; throws for an unknown id. */
export function characterBuilder(modules) {
  return (id) => {
    if (!CHARACTER_IDS.includes(id)) throw new Error(`the film has no stage character "${id}"`);
    if (id === 'tdd') return trafficLightCharacter(modules.createTrafficLightPost);
    if (id === 'sonar') return sonarLightCharacter(modules.createSonarLight);
    return robotCharacter(id, modules);
  };
}

/** Loads the stage copied at deploy (`${base}stage.json` names its folder) and returns its builder. */
export async function loadStageCharacters(base = '/factory/') {
  const url = `${base}stage.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the film cannot read the kj stage at ${url} (${response.status})`);
  const { dir } = await response.json();
  if (!dir) throw new Error(`${url} names no kj stage folder`);
  const from = (file) => import(`${base}${dir}/${file}`);
  const files = ['cast/robot.js', 'piece-costume-mesh.js', 'piece-costumes.js', 'traffic-light-post.js', 'sonar-light.js'];
  const [{ createRobot }, { dressPiece }, { PIECE_COSTUMES, HELD_PROPS }, { createTrafficLightPost }, { createSonarLight }] =
    await Promise.all(files.map(from));
  return characterBuilder({ createRobot, dressPiece, PIECE_COSTUMES, HELD_PROPS, createTrafficLightPost, createSonarLight });
}
