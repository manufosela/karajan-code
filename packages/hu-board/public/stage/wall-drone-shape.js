// KJC-TSK-1845: the wall drone's shape in Karajan's style, as plain numbers (pure, no three).
// wall-drone-mesh.js builds it, wall-drone.js rests it on the pad.
export const DRONE_SHAPE = {
  body: { radius: 0.45 },
  visor: { eyes: 2 },
  rotors: { count: 4, guard: true, radius: 0.32, arm: 0.6 },
  gripper: { reach: 0.5 },
  colours: { shell: 0xe6eaf0, trim: 0x34e07f },
};

/** KJC-TSK-1894: the block drone's colours, the orange of cargo machines, so it is not taken for the task board's drone (DRONE_SHAPE.colours). */
export const BLOCK_DRONE_COLOURS = { shell: 0xe6eaf0, trim: 0xf28c28 };

/** The round pad it rests on, on top of the wall. */
export const PAD = { radius: 0.7, height: 0.12 };
