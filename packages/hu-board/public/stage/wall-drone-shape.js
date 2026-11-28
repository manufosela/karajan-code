// KJC-TSK-1845: the wall drone's shape in Karajan's style, as plain numbers (pure, no three).
// wall-drone-mesh.js builds it, wall-drone.js rests it on the pad.
export const DRONE_SHAPE = {
  body: { radius: 0.45 },
  visor: { eyes: 2 },
  rotors: { count: 4, guard: true, radius: 0.32, arm: 0.6 },
  gripper: { reach: 0.5 },
  colours: { shell: 0xe6eaf0, trim: 0x34e07f },
};

/** The round pad it rests on, on top of the wall. */
export const PAD = { radius: 0.7, height: 0.12 };
