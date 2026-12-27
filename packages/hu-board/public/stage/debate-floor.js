// HU-6189: the notebook debates as round tables: a block per taken seat, its panel's robots round it.
import { dispose, robotFor } from './agents-floor.js';
import { debateAt, debateLook } from './debate.js';
import { createDebateBlock } from './debate-mesh.js';
import { createGentle } from './gentle.js';
const GROW_MS = 600;
const TURN = 0.3; // the outer two seats turn this much towards the camera
const SEATS_3 = [[-1.2, -0.6], [0, -1.12], [1.2, -0.6]]; // the outer two far enough back to show their faces and arms
const JUDGE = { x: 0.8, z: 2 };
const facing = (x, z) => Math.atan2(-x, -z);
const ARMS = { talk: [[2, 0], [2.2, 0]], listen: [[0.15, 0.7], [0.2, 0.7]], rest: [[0.2, 0.7], [0.2, 0.7]] };
function modeOf(role, { tone, turn }) {
  if (tone !== 'debating') return 'rest';
  if (role === turn) return 'talk';
  return 'listen';
}
// The panel's seats in order (another number spreads evenly round the back half), each with the yaw that faces the middle.
function spotsOf(count, judge) {
  const angle = (k) => (Math.PI * (k + 1)) / (count + 1);
  const round = Array.from({ length: count }, (_, k) => [-1.15 * Math.cos(angle(k)), 0.1 - 1.2 * Math.sin(angle(k))]);
  const spots = (count === 3 ? SEATS_3 : round).map(([x, z]) => ({ x, z, yaw: facing(x, z) + (count === 3 ? Math.sign(x) * TURN : 0) }));
  return judge ? [...spots, { ...JUDGE, yaw: facing(JUDGE.x, JUDGE.z) }] : spots;
}
// The speaker opens and moves both arms, the right one higher: at an outer seat its body hides the far one. The rest keep both hands low, level once the debate ended.
function pose(fig, mode, now, still) {
  const wave = mode === 'talk' && !still ? 0.2 * Math.sin(now / 300) : 0;
  const [L, R] = ARMS[mode].map(([spread, forward]) => [spread, forward + wave]);
  const settled = fig.gentle.settle({ yaw: fig.yaw, L, R, doing: mode }, now);
  fig.robot.root.rotation.y = settled.yaw;
  fig.robot.pose('L', ...settled.L);
  fig.robot.pose('R', ...settled.R);
}
/** The blocks mounted on `scene`: `update(seats, now)` as the seats change, `frame(now)` every frame. */
export function createDebateFloor(scene, { still = false, judgeOf = () => null } = {}) {
  let [slots, leaving, bodies, first] = [[], [], [], true]; // the blocks of the first update stand whole
  const clear = (entry) => {
    for (const { robot } of entry.figs) { entry.block.group.remove(robot.root); dispose(robot); }
    entry.figs = [];
  };
  const free = (entry) => { clear(entry); scene.remove(entry.block.group); entry.block.dispose(); };
  const seat = (entry, panel, judge) => {
    clear(entry);
    entry.panel = panel;
    entry.judgeName = judge ? judgeOf() : null; // HU-6192: the judge in the colour of the agent the panel names
    const members = judge ? [...panel, { role: 'solomon', agent: entry.judgeName ?? 'solomon', model: null }] : panel;
    entry.figs = spotsOf(panel.length, judge).map(({ x, z, yaw }, i) => {
      const robot = robotFor(members[i]);
      robot.root.position.set(x, 0, z);
      entry.block.group.add(robot.root);
      return { robot, role: members[i].role, x, z, yaw, gentle: createGentle({ still }) };
    });
  };
  const open = (i, now) => {
    const block = createDebateBlock();
    scene.add(block.group);
    block.group.position.set(debateAt(i).x, 0, debateAt(i).z);
    return { block, figs: [], key: null, born: first || still ? -Infinity : now };
  };
  const scaleOf = (entry, now) => (entry.left === undefined ? Math.min(1, (now - entry.born) / GROW_MS) : Math.max(0, 1 - (now - entry.left) / GROW_MS));
  return {
    update(seats, now) { // what seatDebates answers: one { lane, title, debate } or null per seat
      seats.forEach((taken, i) => {
        if (!taken && slots[i]) {
          if (still) free(slots[i]); else leaving.push({ ...slots[i], left: now });
          slots[i] = null;
        }
        if (!taken) return;
        const entry = (slots[i] ??= open(i, now));
        const look = debateLook(taken.debate);
        const key = JSON.stringify([taken.debate.panel, look.judge]);
        if (key !== entry.key) { seat(entry, taken.debate.panel, look.judge); entry.key = key; }
        entry.look = look;
        entry.block.show(taken.debate.card, look);
      });
      first = false;
    },
    // Grows, shrinks and gestures every block at `now`, and frees the ones that are gone.
    frame(now) {
      bodies = [];
      leaving.filter((entry) => scaleOf(entry, now) === 0).forEach(free);
      leaving = leaving.filter((entry) => scaleOf(entry, now) > 0);
      for (const entry of slots.filter((e) => e?.look.judge && e.judgeName !== judgeOf())) seat(entry, entry.panel, true);
      for (const entry of [...slots.filter(Boolean), ...leaving]) {
        const k = scaleOf(entry, now);
        const { group } = entry.block;
        group.scale.setScalar(Math.max(k, 0.001));
        for (const fig of entry.figs) {
          const mode = modeOf(fig.role, entry.look);
          pose(fig, mode, now, still);
          if (mode !== 'rest' || k < 1) bodies.push({ x: group.position.x + fig.x * k, z: group.position.z + fig.z * k, yaw: fig.yaw, walking: false, size: k });
        }
      }
    },
    bodies: () => bodies, // who stands at the tables on the last frame: nobody once the debates ended
  };
}
