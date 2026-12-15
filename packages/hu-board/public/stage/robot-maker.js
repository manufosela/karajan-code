// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): who builds the stage's robots. The cast's createRobot,
// unless the board swaps in another maker (main.js, ?rig=1) before the factory is built.
import { createRobot } from './cast/robot.js';
import { createAgentFigure } from './agent-figure.js';

let maker = createRobot;

/** @param {(look: { accent: number, bow?: number, name: string }) => object} next */
export function useRobotMaker(next) {
  if (typeof next !== 'function') throw new TypeError('kj stage: a robot maker must be a function');
  maker = next;
}

/** A robot with createRobot's handles, built by the current maker. */
export const makeRobot = (look) => maker(look);

let figureMaker = createAgentFigure;

/** @param {(look: { color: number, name: string }) => object} next */
export function useFigureMaker(next) {
  if (typeof next !== 'function') throw new TypeError('kj stage: a figure maker must be a function');
  figureMaker = next;
}

/** An agent figure with createAgentFigure's handles, built by the current maker. */
export const makeFigure = (look) => figureMaker(look);

/**
 * KJC-TSK-1943: the rigged robot is the board's default; only ?rig=0 keeps the primitive robot.
 * @param {string} search the query string, with or without its leading '?'
 */
export const rigWanted = (search) => new URLSearchParams(search).get('rig') !== '0';
