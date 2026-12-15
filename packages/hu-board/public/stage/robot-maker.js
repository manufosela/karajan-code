// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): who builds the stage's robots. The cast's createRobot,
// unless the board swaps in another maker (main.js, ?rig=1) before the factory is built.
import { createRobot } from './cast/robot.js';

let maker = createRobot;

/** @param {(look: { accent: number, bow?: number, name: string }) => object} next */
export function useRobotMaker(next) {
  if (typeof next !== 'function') throw new TypeError('kj stage: a robot maker must be a function');
  maker = next;
}

/** A robot with createRobot's handles, built by the current maker. */
export const makeRobot = (look) => maker(look);
