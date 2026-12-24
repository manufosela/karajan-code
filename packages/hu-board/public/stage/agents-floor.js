// KJC-TSK-1431 (decided by the maintainer on 2026-11-05): the agents kj launches
// on the factory floor, each a robot of its own colour with its name over its
// head. KJC-TSK-1435: the host too, with the tool it uses, and its
// subagents as dwarfs. workers.js says where each one is; this puts its robot there.
import * as THREE from 'three';
import { makeFigure } from './robot-maker.js';
import { SCALE } from './layout.js';
import { onScreen, tagAt } from './screen.js';
import { declutter, pickNear, tagText } from './robot-labels.js';
import { createLaptop } from './laptop.js';
import { attireKey, dress } from './attire.js';
import { avatarFor, ownerColor } from './avatars.js';
import { carry } from './backpack.js';
import { wear } from './costume-mesh.js';
import { HOST_SCALE, laptopLift } from './host-look.js';
import { teleportLook } from './teleport.js';
import { waitLook } from './wait-look.js';
import { showWaitMark } from './wait-mark.js';
import { avoidance } from './avoid.js';
import { TYPING_YAW, accentOf, codeScrollAt, strayKeys, typingAt, visitKey, withActivity, withLongRuns, workerAt, workersFrom } from './workers.js';
import { createCup } from './cast/coffee-cart.js';
import { hostsAtDesks, inHand } from './coffee.js';
import { onFloor } from './idle-waits.js';
import { createGentle } from './gentle.js';
import { walkAt } from './gait.js';

// The robot is 3.5 m tall before scaling; a subagent is a dwarf (KJC-TSK-1435).
const DWARF = 0.55;
// KJC-TSK-1598: a host is a little bigger than everyone else.
const SIZE = { subagent: DWARF, host: HOST_SCALE };
const scaleOf = (worker) => SCALE.crew * (SIZE[worker.role] ?? 1);
// KJC-TSK-2039: how high an agent's hover rested before it had legs.
const HOVER_LOST = 0.1;

/** A robot that left frees what it holds on the GPU: each one has its own geometry (couriers.js too). */
// KJC-TSK-1633: the beam a teleporting robot stands in, one shape for all of them.
export const BEAM_HEIGHT = 3.2;
export const BEAM_GEOMETRY =new THREE.CylinderGeometry(0.42, 0.55, BEAM_HEIGHT, 24, 1, true);

export function dispose(robot) {
  // KJC-TSK-1938: a rigged robot shares geometry with the template, so it frees only what it owns itself.
  if (typeof robot.dispose === 'function') { robot.dispose(); return; }
  robot.root.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose?.(); });
}

/** KJC-TSK-1978: whether `robot` wears another accessory or build than `worker`'s model and effort ask for. */
export const wearsOther = (robot, worker) => robot.attire?.key !== attireKey(worker);

/** A worker's robot, as the floor draws it (KJC-TSK-1618: the legend's portraits too). */
export function robotFor(worker, avatar) {
  // KJC-TSK-1603: the robot in its agent's colour; its backpack in its owner's, which marks all theirs.
  // KJC-TSK-1814 (the maintainer, 2026-11-27): an agent is never Karajan's robot, but a figure of its own.
  const robot = makeFigure({ color: accentOf(worker.agent), name: worker.agent });
  // KJC-TSK-1978: the rigged figure draws all it wears inside its body; the primitive one keeps it apart.
  const hang = () => {
    carry(robot, ownerColor(avatar));
    wear(robot, worker.role); // KJC-TSK-1604: Solomon as a king
    dress(robot, worker); // KJC-TSK-1538: its model's accessory and its effort's build
  };
  if (robot.absorb) robot.absorb(hang); else hang();
  // KJC-TSK-1598: a host stands out: a little bigger.
  if (worker.role === 'host') robot.lift = HOST_SCALE;
  robot.root.scale.setScalar(scaleOf(worker));
  return robot;
}

// KJC-TSK-1486: typing, the hands come in towards the keyboard and the agent
// turns side on to the camera, which sees its hands on the keys and its lit screen.
const TYPING = { spread: -0.25, yaw: TYPING_YAW };

/**
 * KJC-TSK-1486: typing, a robot opens its laptop in its `accent` and types, `elapsed` ms since
 * it began; otherwise it puts it away. KJC-TSK-1522: kaRAGan types with it too.
 */
export function typeOn(robot, { typing, elapsed, yaw, accent, wish }) {
  if (typing && !robot.laptop) {
    robot.laptop = createLaptop(accent);
    // KJC-TSK-1598: a bigger host's laptop opens where everyone's does, over its desk.
    const lift = laptopLift(robot.lift ?? 1);
    // KJC-TSK-2039: the laptop hangs from the hover, and an agent's hover rests at 0, no longer at 0.1
    // (host-look.js): at 0.62 the laptop's base (0.595 over the floor, 0.2975 scaled by SCALE.crew) would
    // sink into the desk's top (0.34, desk-layout.js). So an agent's laptop is raised by what the hover lost.
    robot.laptop.position.set(0, lift.up + (robot.step ? HOVER_LOST : 0), lift.ahead);
    robot.laptop.scale.setScalar(lift.scale);
    robot.hover.add(robot.laptop);
  }
  if (robot.laptop) robot.laptop.visible = typing;
  if (typing) robot.laptop.userData.scroll(codeScrollAt(elapsed)); // KJC-TSK-1493
  // The baton the family robot holds stays in its hand only while it walks.
  for (const held of robot.armR.hand.children) held.visible = !typing;
  // Each robot types at its own pace, from the moment it arrived.
  const hands = typing ? typingAt(elapsed) : { L: 0, R: 0 };
  const spread = typing ? TYPING.spread : 0;
  // KJC-TSK-2037: with a `wish` it only says what it wants; the floor draws the settled pose once.
  if (wish) {
    wish.L = [spread, hands.L];
    wish.R = [spread, hands.R];
    if (typing) wish.yaw = yaw + TYPING.yaw;
    return;
  }
  robot.pose('L', spread, hands.L);
  robot.pose('R', spread, hands.R);
  if (typing) robot.root.rotation.y = yaw + TYPING.yaw;
}

/** KJC-TSK-1486: at its spot the agent opens its laptop and types; walking, it puts it away. */
const work = (robot, worker, pose, t, wish) => {
  // KJC-TSK-1596: before atril it reads, its laptop still away.
  // KJC-TSK-1607: and a waiting host keeps its laptop closed.
  const typing = !pose.walking && !pose.reading && !pose.waiting;
  typeOn(robot, { typing, elapsed: t - worker.since, yaw: pose.yaw, accent: accentOf(worker.agent), wish });
  // KJC-TSK-1653: and shows what it waits for: you (its hand up to the camera) or a process.
  const look = pose.waiting && !pose.walking ? waitLook(worker.waiting, t) : null;
  showWaitMark(robot, look);
  if (look?.facesCamera) {
    wish.yaw = 0;
    wish.R = [look.hand, 0];
  }
  wish.doing = gestureOf(pose, typing, look, worker);
};

const FEET_AT_REST = [0, 0, 0, 0, 0]; // forward and lift of each leg, then the bob

/**
 * KJC-TSK-2039: the way `robot` has covered, kept on it: it grows by what it moved since the last
 * frame over its `scale`, so a dwarf takes more steps for the same ground and one that stops stops
 * mid-stride. Only walking counts: a robot that appears or leaves by teleport does not step.
 */
function tread(robot, pose, scale) {
  const last = robot.tread ?? { x: pose.x, z: pose.z, way: 0 };
  if (pose.walking) last.way += Math.hypot(pose.x - last.x, pose.z - last.z) / scale;
  robot.tread = { x: pose.x, z: pose.z, way: last.way };
  return robot.tread.way;
}

/** KJC-TSK-2039: walking, its wish carries the steps, the arms' swing and the bob; otherwise its feet rest. */
function walkWish(wish, pose, way) {
  wish.legs = FEET_AT_REST;
  if (!pose.walking) return;
  const gait = walkAt(way);
  wish.legs = [...gait.legs.L, ...gait.legs.R, gait.bob];
  wish.L = [0, gait.arms.L];
  wish.R = [0, gait.arms.R];
}

/** KJC-TSK-2037: the gesture a robot makes, so the mover blends its arms when it changes. */
const gestureOf = (pose, typing, look, worker) => {
  if (pose.walking) return 'walking';
  if (pose.reading) return 'reading';
  if (typing) return 'typing';
  return look ? `waiting-${worker.waiting}` : 'waiting';
};

/** KJC-TSK-1663: the cup of coffee a waiting host holds in its left hand, from the cart's hand-over to its taking it. */
const CUP_ARM = 1.2;
function holdCup(robot, holds, wish) {
  if (holds && !robot.cup) {
    robot.cup = createCup();
    robot.cup.scale.setScalar(1.8); // KJC-BUG-0637: big enough to read as a cup
    robot.cup.position.set(0, -0.15, 0.35);
    robot.cup.rotation.x = CUP_ARM; // upright, the arm raised before it
    robot.armL.hand.add(robot.cup);
  }
  if (robot.cup) robot.cup.visible = holds;
  if (!holds) return;
  wish.L = [0, CUP_ARM]; // before its chest
  wish.doing = `${wish.doing}+cup`;
}

/**
 * `lanes` is [{lane, working}] of the last state; `xOf(lane)`, `zOf(lane)`: the centre of a lane's workshop.
 * `still`: reduced motion, so each robot's mover draws its pose as asked (gentle.js).
 */
export function createAgentsFloor({ scene, camera, xOf, zOf, origin, avatar = null, doorOf, still = false }, lanes, now) {
  let own = avatar; // KJC-TSK-1569: this person's avatar, which their robots wear
  // KJC-TSK-1598: this person's login, which names the own host; a saved avatar does not carry it.
  const me = { login: avatar?.login ?? null };
  let workers = lanes.flatMap(({ lane, working }) => workersFrom(working, now, lane));
  const robots = new Map();
  let pointer = null; // KJC-TSK-1600
  let obstacles = []; // KJC-TSK-1660: the other groups' robots, as they stood on the last frame
  let holdsCup = null; // KJC-TSK-1663: whether a host holds its coffee
  let bodies = []; // and the agents, for them
  /** KJC-TSK-1633: the beam of light over a robot that teleports, as bright as `level` (0: none). */
  const beamOver = (robot, pose, level) => {
    if (level > 0 && !robot.beam) {
      robot.beam = new THREE.Mesh(BEAM_GEOMETRY, new THREE.MeshBasicMaterial({ color: 0x9fe3ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      scene.add(robot.beam);
    }
    if (!robot.beam) return;
    robot.beam.visible = level > 0;
    robot.beam.material.opacity = 0.45 * level;
    robot.beam.position.set(pose.x, BEAM_HEIGHT / 2, pose.z);
  };
  /**
   * KJC-TSK-2037: draws the settled yaw and arms of `wish`. The robot carries its own mover, as
   * it does its laptop and its cup: one built again starts with none, and one that teleports
   * is drawn as asked, its mover starting again once it stands whole.
   */
  const draw = (robot, wish, teleporting, t) => {
    robot.gentle = teleporting ? null : (robot.gentle ?? createGentle({ still }));
    const settled = robot.gentle?.settle(wish, t) ?? wish;
    robot.root.rotation.y = settled.yaw;
    robot.pose('L', settled.L[0], settled.L[1]);
    robot.pose('R', settled.R[0], settled.R[1]);
    const [forwardL, liftL, forwardR, liftR, bob] = settled.legs;
    // KJC-TSK-2039: the legs hang from the hover, so each goes down by the bob the body goes up:
    // the foot that supports it stays on the floor, and the body alone bobs.
    robot.step('L', forwardL, liftL - bob);
    robot.step('R', forwardR, liftR - bob);
    robot.hover.position.y = bob; // its feet stand on the floor: the hover rests at 0
  };
  /** A robot out of the scene, with its beam. */
  const drop = (robot) => {
    scene.remove(robot.root);
    dispose(robot);
    if (robot.beam) { scene.remove(robot.beam); robot.beam.material.dispose(); }
  };
  /** KJC-TSK-1978: the robot kept under `key` for `worker`, built when there is none or it is dressed for other ones. */
  const robotOf = (key, worker) => {
    let robot = robots.get(key);
    // KJC-TSK-1978: what the body took in cannot come out, so a robot dressed for other ones is built again.
    if (robot && wearsOther(robot, worker)) { drop(robot); robots.delete(key); robot = undefined; }
    if (!robot) {
      robot = robotFor(worker, avatarFor(worker, own));
      scene.add(robot.root);
      robots.set(key, robot);
    }
    return robot;
  };
  const screenOf = (point) => onScreen((origin ? point.clone().add(origin) : point.clone()).project(camera), innerWidth, innerHeight);
  /**
   * KJC-TSK-1600: each robot's label as robot-labels.js says: the robot under the pointer says
   * everything, a host its owner, the rest nothing; of two that overlap the more important stays.
   */
  const labelsOf = (seen) => {
    const pointed = pickNear(pointer, seen.map(({ key, body }) => ({ key, ...screenOf(body) })));
    const tags = seen.flatMap(({ key, worker, head }) => {
      const text = tagText(worker, { own: me, pointed: key === pointed });
      // KJC-TSK-1607: a waiting host's label in the colour of what it waits for.
      const className = worker.waiting ? `stage-worker stage-wait-${worker.waiting}` : 'stage-worker';
      return text ? [{ ...screenOf(head), text, rank: key === pointed ? 2 : 1, head, className }] : [];
    });
    return declutter(tags).map(({ text, head, className }) => tagAt(text, head, camera, { className, origin }));
  };
  return {
    push(event, at) { workers = withActivity(workers, event, at); },
    /** KJC-TSK-1699: the hosts the board sees inside a long tool carry the mark. */
    longRuns(server) { workers = withLongRuns(workers, server); },
    /** KJC-TSK-1663: every host at work, whether it waits, and its seat, for the coffee cart; KJC-TSK-1813: drawn at its desk at `now`. */
    hosts: (now) => hostsAtDesks(workers, now, { xOf, zOf, door: doorOf?.() }),
    /** KJC-TSK-1660: the other groups' robots, which the agents step aside from on the next frame. */
    avoid(others) { obstacles = others; },
    /** KJC-TSK-1660: where the agents stood on the last frame, for the other groups to step aside. */
    bodies: () => bodies,
    /** KJC-BUG-0581: the robots at work now (not walking out), each with its lane. */
    working: () => workers.filter((w) => w.leftAt === undefined).map(({ agent, role, lane, id, waiting }) => ({ agent, role, lane, id, ...(waiting ? { waiting } : {}) })),
    /** KJC-TSK-1843 (#5091): the robots at work now as they are, their seat (`slot`) included. */
    present: () => workers.filter((w) => w.leftAt === undefined),
    /** KJC-TSK-1569: a new own avatar; every robot is built again, in it, on the next frame. */
    setAvatar(next) {
      own = next;
      for (const robot of robots.values()) drop(robot);
      robots.clear();
    },
    /** Moves every agent's robot; returns their name tags. */
    /** KJC-TSK-1600: where the pointer is on screen, in css px; null once it leaves. */
    point(at) { pointer = at; },
    /** KJC-TSK-1663: `holds(key, t)`, whether the host `key` holds its cup of coffee at `t`. */
    cups(holds) { holdsCup = holds; },
    frame(t) {
      // KJC-BUG-0699: a robot whose worker is gone or changed key leaves the scene, not frozen where it stood.
      for (const key of strayKeys([...robots.keys()], workers)) { drop(robots.get(key)); robots.delete(key); }
      const seen = [];
      // KJC-TSK-1628: the hosts' booth of this hall. KJC-TSK-1634: every pose first, then those walking
      // step aside from each other before any robot is drawn.
      // KJC-TSK-1866: a session that rests or is done leaves no robot; it comes back once it works again.
      const drawn = new Set(onFloor(workers));
      const posed = workers.map((worker) => ({ worker, pose: drawn.has(worker) ? workerAt(worker, t, xOf, zOf, doorOf?.()) : null }));
      const placed = posed.filter((p) => p.pose);
      // KJC-TSK-1660: and from the other groups' robots (couriers, plumbers, kaRAGan).
      const offsets = avoidance(placed.map((p) => p.pose), obstacles);
      placed.forEach((p, i) => { p.pose = { ...p.pose, x: p.pose.x + offsets[i].dx, z: p.pose.z + offsets[i].dz }; });
      bodies = placed.map(({ pose: { x, z, yaw, walking, size } }) => ({ x, z, yaw, walking, size }));
      for (const { worker, pose } of posed) {
        const key = visitKey(worker);
        if (!pose) {
          if (robots.has(key)) { drop(robots.get(key)); robots.delete(key); }
          continue;
        }
        const robot = robotOf(key, worker);
        robot.root.position.set(pose.x, 0, pose.z);
        robot.root.rotation.y = pose.yaw;
        // KJC-TSK-1611, 1633: one that appears or leaves teleports: a thin, tall line in a beam of light.
        const look = teleportLook(pose.size);
        robot.root.scale.set(scaleOf(worker) * look.across, scaleOf(worker) * look.up, scaleOf(worker) * look.across);
        beamOver(robot, pose, look.beam);
        // KJC-TSK-2037: what it wants this frame is gathered, and the mover draws the settled pose once, last.
        const wish = { yaw: pose.yaw, L: [0, 0], R: [0, 0], doing: 'walking' };
        work(robot, worker, pose, t, wish);
        walkWish(wish, pose, tread(robot, pose, scaleOf(worker)));
        // KJC-TSK-1813: once it works again, its cup stands on its desk (coffee-floor.js), not in its hand.
        holdCup(robot, worker.role === 'host' && inHand(worker.waiting) && holdsCup?.(key, t) === true, wish);
        draw(robot, wish, pose.size < 1, t);
        dress(robot, worker); // KJC-TSK-1538: its model's accessory and its effort's build
        // Just above the helmet, so the label never sits on it.
        // KJC-TSK-1600: what it says is decided below, for all at once.
        const head = robot.root.position.clone().setY(3.6 * scaleOf(worker));
        const body = robot.root.position.clone().setY(1.8 * scaleOf(worker));
        seen.push({ key, worker, head, body });
      }
      workers = workers.filter((w) => workerAt(w, t, xOf, zOf, doorOf?.()) !== null);
      return labelsOf(seen);
    },
  };
}
