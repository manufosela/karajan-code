// HU-6094: the floating robots of Karajan (kaRAGan, kaWATCHan, the plumbers, the coffee cart's
// robot) move gently too. `createFloater` draws a robot through a gentle.js mover: its yaw and
// arms settle, and its forward lean (0.12 while it moves, 0 at rest) blends as the arms do.
// Their hover rests at 0.1 whether they move or not: they float, so they do not hop. The hop
// was for legs they do not have (the agents' bob, agents-floor.js).
import { createGentle } from './gentle.js';

const LEAN = 0.12;
const HOVER_REST = 0.1;
const NO_ARM = [0, 0];

/**
 * One per robot. `draw(robot, { yaw, L, R, doing, moving, fresh }, now)`; `L` and `R` are
 * [spread, forward], and an arm left out is never posed. `fresh` (just built, or teleporting)
 * starts its mover again, so it is drawn as asked. `still`: reduced motion, drawn as asked.
 */
export function createFloater({ still = false } = {}) {
  let gentle = createGentle({ still });
  const draw = (robot, { yaw, L, R, doing, moving = false, fresh = false }, now) => {
    if (fresh) gentle = createGentle({ still });
    const settled = gentle.settle({
      yaw,
      L: L ?? NO_ARM,
      R: R ?? NO_ARM,
      doing: moving ? `${doing}+moving` : doing,
      legs: [moving ? LEAN : 0],
    }, now);
    robot.root.rotation.y = settled.yaw;
    if (L) robot.pose('L', settled.L[0], settled.L[1]);
    if (R) robot.pose('R', settled.R[0], settled.R[1]);
    robot.hover.rotation.x = settled.legs[0];
    robot.hover.position.y = HOVER_REST;
  };
  return { draw };
}
