// KJC-TSK-1814, KJC-TSK-2023: the agent figure's measures others read, in the robot's own units (cast/robot.js is 3.5 tall).
// Pure: agent-figure.js builds it. Its head and shoulders are where Karajan's robot has them, so the
// models' attire, the king's crown and robe, the backpack, the laptop and the cup fit it as they are.

export const FIGURE = Object.freeze({
  legs: { height: 0.42, apart: 0.26 },
  body: { bottom: 0.42, radius: 0.635 },
  head: { y: 2.4, width: 1.78, height: 1.54, depth: 1.42 },
  shoulder: { x: 0.8, y: 1.12 },
});
