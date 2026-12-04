// KJC-TSK-1433 (ADR 0048): one workshop per lane, in a row at the front of the
// hall: a floor pad with the lane's name and a bench. A lane seen for the first
// time gets its workshop and the row recentres.
import * as THREE from 'three';
import { BOOTH, CONSOLE, CREW, WORKSHOP, workshopAt } from './layout.js';
import { plateName } from './lane-status.js';
import { NAMEPLATE } from './hall-sizes.js';
import { deskParts } from './desk-layout.js';
import { createBelt } from './belt.js';
import { gapDue, gapSince, leaveSlot, opacityAt, packSlots, slideAt, takeSlot } from './hall-motion.js';
import { CRANE, craneParkAt, hookAt, loadAt } from './crane.js';
import { rackWidth } from './warehouse.js';
import { createTrafficLightPost } from './traffic-light-post.js';
import { LANE_LIGHT, SONAR_LIGHT } from './traffic-light.js';
import { createSonarLight } from './sonar-light.js'; // KJC-TSK-1872

const matte = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.1 });

/** KJC-BUG-0623: a workshop seen at `k` (0..1) of its own opacity; whole again, as it was. */
function fade(group, k) {
  if (group.userData.k === k) return;
  group.userData.k = k;
  group.traverse((o) => {
    for (const m of [o.material].flat().filter(Boolean)) {
      m.userData.base ??= { opacity: m.opacity, transparent: m.transparent };
      m.opacity = m.userData.base.opacity * k;
      const transparent = m.userData.base.transparent || k < 1;
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
    }
  });
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// KJC-TSK-1540: the colour of a lane's status line, by its state.
const TONE = { 'waiting-person': '#f0b429', 'waiting-merge': '#7fb3ff', finished: '#2fd27a', failed: '#ff5d5d', idle: '#8a96a6', unknown: '#e0848a' };

/**
 * The lane's name painted on the floor past its workshop's pad (KJC-TSK-1860), and under it what the
 * lane is doing when it is not working (KJC-TSK-1540); `paint(line, state)` repaints it.
 */
function nameplate(name) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: 150 });
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const paint = (line, state) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#c9d6e3';
    ctx.font = '600 52px system-ui, sans-serif';
    ctx.fillText(cut(plateName(name), 18), 256, 48);
    if (line) {
      ctx.fillStyle = TONE[state] ?? '#c9d6e3';
      // As large as fits the plate, down to a size still readable from the default camera.
      let size = 42;
      do ctx.font = `600 ${size--}px system-ui, sans-serif`;
      while (size > 28 && ctx.measureText(line).width > 496);
      ctx.fillText(cut(line, 30), 256, 112, 496);
    }
    texture.needsUpdate = true;
  };
  paint('', 'working');
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(NAMEPLATE.width, NAMEPLATE.depth), new THREE.MeshBasicMaterial({ map: texture, transparent: true }));
  plate.rotation.x = -Math.PI / 2;
  plate.position.set(0, 0.03, NAMEPLATE.z);
  return { plate, paint };
}

const PAD = 0x243244;
const PAD_DIM = 0x161d27;
const BENCH = 0x5a4a3a;
const BENCH_DIM = 0x352c24;

/** KJC-TSK-1591: a standing desk at each seat, its top on four legs, turned with its agent. */
function desks(wood) {
  const group = new THREE.Group();
  for (const desk of deskParts()) {
    const one = new THREE.Group();
    const box = (w, h, d, x, y, z) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wood);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      one.add(mesh);
    };
    // In the desk's own frame its width runs across (x) and its depth along the agent's way (z).
    box(desk.width, desk.thick, desk.depth, 0, desk.height - desk.thick / 2, 0);
    for (const leg of desk.legs) box(leg.size, leg.height, leg.size, leg.across, leg.height / 2, leg.along);
    one.position.set(desk.x, 0, desk.z);
    one.rotation.y = desk.yaw;
    group.add(one);
  }
  return group;
}

/** A workshop and `show(line, state)`, which dims it and says why while its lane is not working. */
function workshop(name) {
  const group = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.BoxGeometry(WORKSHOP.width, 0.04, WORKSHOP.depth), matte(PAD));
  pad.position.y = 0.02;
  pad.receiveShadow = true;
  // KJC-TSK-1591: a desk at each seat where the bench was; one wood material, dimmed as one.
  const wood = matte(BENCH);
  const { plate, paint } = nameplate(name);
  group.add(pad, desks(wood), plate);
  const show = (line, state) => {
    const lit = state === 'working';
    pad.material.color.setHex(lit ? PAD : PAD_DIM);
    wood.color.setHex(lit ? BENCH : BENCH_DIM);
    paint(line, state);
  };
  return { group, show };
}

/**
 * KJC-TSK-1632 (the maintainer, 2026-11-15): the teleport booth the hosts come and go by, beside
 * Karajan: a lit pad, a see-through glass tube and a glowing ring on top.
 */
function booth() {
  const glow = (opacity) => new THREE.MeshStandardMaterial({ color: 0x9fe3ff, emissive: 0x4fb3e8, emissiveIntensity: 0.6, transparent: true, opacity, depthWrite: false });
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.9, 0.14, 32), matte(0x2a3646));
  pad.position.y = 0.07;
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.02, 32), glow(0.9));
  disc.position.y = 0.15;
  // KJC-BUG-0603: in the crew's row, with room around it, it stands its full height again, taller
  // than a robot: a see-through glass tube with a glowing ring on top.
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, BOOTH.height, 32, 1, true), glow(0.18));
  tube.position.y = 0.15 + BOOTH.height / 2;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.06, 12, 40), glow(0.95));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.15 + BOOTH.height;
  const group = new THREE.Group();
  group.add(pad, disc, tube, ring);
  group.position.set(BOOTH.x, 0, BOOTH.z);
  return group;
}

/**
 * KJC-TSK-1437 (ADR 0048): the workshop's git gates, at the back where its work leaves for the base
 * branch. KJC-TSK-1646 (the maintainer, 2026-11-15): "remove those posts, I don't know what they are and they
 * get in the way". The workshop's git gates are no longer two posts and a bar: a flat strip along the
 * back edge of its pad, which lights when a commit passes or bounces. Returns it and its material.
 */
/**
 * KJC-TSK-1659 (the maintainer, 2026-11-17): the booth's console, within Karajan's reach: a slanted
 * desk on a post with a round button that lights as Karajan presses it. Returns it and `light(k)`.
 */
function boothConsole() {
  const group = new THREE.Group();
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.9, 0.16), matte(0x3a4656));
  post.position.y = 0.45;
  const desk = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.08, 0.42), matte(0x2a3442));
  desk.position.y = 0.95;
  desk.rotation.x = -0.35;
  const glow = new THREE.MeshStandardMaterial({ color: 0x1f6e8c, emissive: 0x4fb3e8, emissiveIntensity: 0 });
  const button = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.07, 24), glow);
  button.position.set(0, 1.01, 0.02);
  button.rotation.x = -0.35;
  group.add(post, desk, button);
  group.position.set(CONSOLE.x, 0, CONSOLE.z);
  group.rotation.y = Math.atan2(CREW.conductor.x - CONSOLE.x, CREW.conductor.z - CONSOLE.z); // facing Karajan
  return { group, light: (k) => { glow.emissiveIntensity = 2.2 * k; } };
}

function gates() {
  const light = new THREE.MeshStandardMaterial({ color: 0x2a3442, emissive: 0x000000, roughness: 0.5 });
  const gate = new THREE.Mesh(new THREE.BoxGeometry(WORKSHOP.width, 0.03, 0.14), light);
  gate.position.set(0, 0.05, -WORKSHOP.depth / 2 + 0.07);
  return { gate, light };
}

const PASS = 0x2fd27a;
const BOUNCE = 0xe0484f;

/** The row of workshops; `xOf(lane)` is the centre of a lane's workshop. */
/** KJC-TSK-1705: the crane's rail height, and how far over the workshop's floor its hook hangs. */
const HOOK_TOP = 8;
const HOOK_DY = 0.9;
/** The crane's hook: a cable up from over the workshop to a trolley on the rail (hall.js stretches it). */
function hookMesh() {
  const steel = matte(0x8a96a6);
  const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1, 6).translate(0, 0.5, 0), steel);
  cable.position.y = HOOK_DY;
  const trolley = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.3, 0.6), matte(0xf0b429));
  const hook = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.3), steel);
  hook.position.y = HOOK_DY;
  const group = new THREE.Group();
  group.add(cable, trolley, hook);
  return group;
}

/** KJC-TSK-1844: puts a hook at `pose` and stretches its cable and trolley up to the rail. */
function placeHook(group, pose) {
  group.position.set(pose.x, pose.y, pose.z);
  const [cable, trolley] = group.children;
  cable.scale.y = HOOK_TOP - pose.y - HOOK_DY;
  trolley.position.y = HOOK_TOP - pose.y;
}

/** KJC-TSK-1844: the crane by the warehouse: a mast just right of the wall and a beam over all of it (x relative to its middle). */
function craneTower() {
  const steel = matte(0x5f6b7a);
  const mastX = rackWidth() / 2 + 0.6; // KJC-TSK-1861
  const mast = new THREE.Mesh(new THREE.BoxGeometry(0.3, HOOK_TOP, 0.3), steel);
  mast.position.set(mastX, HOOK_TOP / 2, 0);
  const reach = rackWidth() + 0.6;
  const beam = new THREE.Mesh(new THREE.BoxGeometry(reach + 0.3, 0.25, 0.3), steel);
  beam.position.set(mastX - reach / 2, HOOK_TOP + 0.125, 0);
  const group = new THREE.Group();
  group.add(mast, beam);
  return group;
}

export function createHall(scene, lanes) {
  const shops = new Map();
  const shown = new Map(); // KJC-TSK-1540: each lane's status line, repainted only when it changes
  const lines = new Map(); // KJC-TSK-1620: and that line, whole
  const lights = new Map();
  const belts = new Map(); // KJC-TSK-1639: each lane's pipeline belt
  const tddLights = new Map(); // KJC-TSK-1868: each workshop's TDD light, its setLight
  const sonarLights = new Map(); // KJC-TSK-1872: each workshop's Sonar light, its setLamp
  // KJC-TSK-1702: the slots of the hall, a lane or a gap; each workshop keeps its slot.
  let slots = [];
  const last = new Map(); // KJC-BUG-0633: the slot each lane stood in, to come back to it
  let gapFrom = null; // KJC-TSK-1870: since when the row has had a gap
  // KJC-TSK-1488: in rows and columns once there are many.
  const at = (lane) => workshopAt(Math.max(0, slots.indexOf(lane)), slots.length);
  const order = () => slots.filter(Boolean);
  // KJC-TSK-1632: the booth the hosts come and go by, beside Karajan.
  scene.add(booth());
  const desk = boothConsole(); // KJC-TSK-1659
  scene.add(desk.group);
  // KJC-TSK-1844: the crane always by the warehouse, its hook parked over the wall, which never moves.
  const park = craneParkAt();
  const tower = craneTower();
  tower.position.set(park.x, 0, park.z);
  const parked = hookMesh();
  placeHook(parked, park);
  scene.add(tower, parked);
  // KJC-BUG-0623: a workshop already standing slides to its new place; a new one stands there at once.
  let opening = true; // the workshops of the first state stand whole, with no fade in
  const relayout = (now = performance.now()) => order().forEach((lane) => {
    const { group } = shops.get(lane);
    const to = at(lane);
    // While the first state lays the hall out, every workshop stands straight at its place.
    if (!group.userData.placed || opening) {
      group.position.set(to.x, 0, to.z);
      group.userData.placed = true;
    } else if (group.position.x !== to.x || group.position.z !== to.z) {
      shops.get(lane).move = { from: { x: group.position.x, z: group.position.z }, to, at: now };
    }
  });
  /** KJC-BUG-0623: a workshop gone for good: out of the scene; KJC-TSK-1702: its gap waits for the next one. */
  const drop = (lane) => {
    scene.remove(shops.get(lane).group);
    shops.delete(lane);
    shown.delete(lane);
    lines.delete(lane);
    lights.delete(lane);
    belts.delete(lane);
    tddLights.delete(lane);
    sonarLights.delete(lane); // KJC-TSK-1872
    slots = leaveSlot(slots, last, lane);
    relayout();
  };
  /** KJC-TSK-1705: the crane takes a workshop from where it hangs now to `to` (its slot, or its slab). */
  const hoist = (lane, from, to, { fetched = false, start = null } = {}) => {
    const shop = shops.get(lane);
    shop.crane = { from, to, at: performance.now(), ...(fetched && { fetched }), ...(start && { start }) };
    shop.hook ??= hookMesh();
    // KJC-TSK-1844: it starts at the park, never out of nowhere; #5087: a turned-back trip keeps its hook.
    if (!fetched && !start) placeHook(shop.hook, park);
    scene.add(shop.hook);
  };
  const slotOf = (lane) => ({ ...at(lane), y: 0, scale: 1 });
  const hanging = ({ group }) => ({ x: group.position.x, y: group.position.y, z: group.position.z, scale: group.scale.x });
  /** KJC-TSK-1844 (#5087): a trip turned back goes on from where its hook is: carrying keeps hold, else it fetches from there. */
  const turnBack = (lane, old) => {
    const pose = hookAt(old.crane, performance.now(), park);
    if (!pose) return hoist(lane, hanging(old), slotOf(lane));
    if (pose.carrying) return hoist(lane, hanging(old), slotOf(lane), { fetched: true });
    hoist(lane, hanging(old), slotOf(lane), { start: { x: pose.x, y: pose.y, z: pose.z } });
  };
  /** Adds the lane's workshop; KJC-TSK-1705: `from` its slab on the warehouse's shelves, carried in by the crane. */
  const ensure = (lane, { from } = {}) => {
    // KJC-BUG-0623: one fading out that comes back fades in again where it stands; one on the crane turns back.
    const old = shops.get(lane);
    if (old?.leaving) {
      old.leaving = null;
      if (old.crane) turnBack(lane, old);
      else old.born = performance.now();
      return true;
    }
    if (old) return false;
    const shop = workshop(lane);
    shop.born = opening || from ? -Infinity : performance.now();
    const { gate, light } = gates();
    shop.group.add(gate);
    lights.set(lane, light);
    const belt = createBelt();
    shop.group.add(belt.group);
    belts.set(lane, belt);
    // KJC-TSK-1868: the workshop's own TDD traffic light, dark until its lane runs its tests.
    const post = createTrafficLightPost();
    post.group.position.set(LANE_LIGHT.x, 0, LANE_LIGHT.z);
    post.group.scale.setScalar(LANE_LIGHT.scale);
    shop.group.add(post.group);
    tddLights.set(lane, post.setLight);
    // KJC-TSK-1872: and its Sonar light beside it, dark until its lane is analysed.
    const sonar = createSonarLight();
    sonar.group.position.set(SONAR_LIGHT.x, 0, SONAR_LIGHT.z);
    sonar.group.scale.setScalar(SONAR_LIGHT.scale);
    shop.group.add(sonar.group);
    sonarLights.set(lane, sonar.setLamp);
    shops.set(lane, shop);
    slots = takeSlot(slots, last, lane); // KJC-BUG-0633: back where it stood, if free
    scene.add(shop.group);
    relayout();
    if (from) hoist(lane, { ...from, scale: CRANE.small }, slotOf(lane));
    return true;
  };
  lanes.forEach(ensure);
  opening = false;
  /**
   * KJC-BUG-0557: takes a lane's workshop away and closes the gap; true when it had one.
   * KJC-BUG-0623: it fades out first, keeping its place; then the others slide into the gap (frame).
   */
  const remove = (lane, { instant = false, to = null } = {}) => {
    const shop = shops.get(lane);
    if (!shop || shop.leaving) return false;
    // KJC-TSK-1704: one stored while the stage opens was never seen in the hall: it goes at once.
    if (instant) drop(lane);
    else shop.leaving = { at: performance.now(), crane: Boolean(to) };
    // KJC-TSK-1705: one stored while the stage is open is carried to its slab by the crane.
    if (to && !instant) hoist(lane, hanging(shop), { ...to, scale: CRANE.small });
    return true;
  };
  /** KJC-TSK-1705: moves a workshop and its hook along the crane's trip; false once it is set down. */
  const carry = (lane, shop, now) => {
    // KJC-TSK-1844: the hook flies out from the park and back; the workshop follows what loadAt says.
    const hook = shop.crane && hookAt(shop.crane, now, park);
    if (hook) {
      const load = loadAt(shop.crane, now);
      shop.group.position.set(load.x, load.y, load.z);
      shop.group.scale.setScalar(load.scale);
      placeHook(shop.hook, hook);
      return true;
    }
    if (!shop.crane) return false;
    const { to } = shop.crane;
    shop.crane = null;
    scene.remove(shop.hook);
    if (shop.leaving) drop(lane);
    else {
      shop.group.position.set(to.x, 0, to.z);
      shop.group.scale.setScalar(1);
    }
    return false;
  };
  /**
   * KJC-TSK-1870: a gap that has stood GAP_MS closes once no workshop is on the move, the others
   * sliding into it (relayout); true when the row got shorter.
   */
  const closeGap = (now) => {
    gapFrom = gapSince(slots, gapFrom, now);
    const moving = [...shops.values()].some((shop) => shop.crane || shop.move || shop.leaving);
    if (!gapDue(gapFrom, now) || moving) return false;
    slots = packSlots(slots, last);
    gapFrom = null;
    relayout(now);
    return true;
  };
  /** KJC-BUG-0623: fades and slides the workshops at `now`; one done fading out goes for good. */
  const frame = (now) => {
    // Deleting the entry being visited (drop) is safe while iterating a Map.
    for (const [lane, shop] of shops) {
      if (carry(lane, shop, now) || !shops.has(lane)) continue;
      const k = shop.leaving?.crane ? 1 : opacityAt(shop, now);
      if (shop.leaving && k === 0) { drop(lane); continue; }
      fade(shop.group, k);
      const slid = slideAt(shop.move, now);
      if (slid) shop.group.position.set(slid.x, 0, slid.z);
      if (slid && slid.x === shop.move.to.x && slid.z === shop.move.to.z) shop.move = null;
    }
    // KJC-TSK-1844: the parked hook shows only while no trip's hook is out.
    parked.visible = ![...shops.values()].some((shop) => shop.crane);
    return closeGap(now);
  };
  const standing = () => order().filter((lane) => !shops.get(lane).leaving);
  return {
    /** Adds the lane's workshop if it is new; true when the row changed. */
    ensure,
    xOf: (lane) => at(lane).x,
    /** KJC-TSK-1488: the z of a lane's workshop, which a factory of several rows sets apart. */
    zOf: (lane) => at(lane).z,
    remove,
    frame,
    /** KJC-TSK-1659: how lit the booth console's button is, 0 to 1. */
    lightConsole: (k) => desk.light(k),
    // KJC-TSK-1702: how many slots the hall spans, gaps included, which sizes the view and its edges.
    count: () => slots.length,
    /** KJC-BUG-0644: closes every gap at once, the workshops straight at their new slots (only while it opens). */
    pack() {
      slots = packSlots(slots, last);
      for (const lane of order()) {
        const { group } = shops.get(lane);
        const to = at(lane);
        group.position.set(to.x, 0, to.z);
        shops.get(lane).move = null;
      }
    },
    /** KJC-TSK-1540: the lanes of the hall, in the order their workshops stand. */
    names: () => standing(),
    /** KJC-TSK-1620: the status line a lane's plate shows (cut), whole, for its tooltip. */
    lineOf: (lane) => lines.get(lane) ?? '',
    /** KJC-TSK-1540: dims a lane's workshop and says why while it is not working. */
    showStatus(lane, line, state) {
      const key = `${state}|${line}`;
      if (!shops.has(lane) || shown.get(lane) === key) return;
      shown.set(lane, key);
      lines.set(lane, line);
      shops.get(lane).show(line, state);
    },
    /** KJC-TSK-1639: shows a lane's pipeline on its belt (null: no open pull request, no belt). */
    showPipeline: (lane, pipeline) => belts.get(lane)?.show(pipeline),
    /** KJC-TSK-1639: moves the boxes of every belt. */
    frameBelts: (now) => belts.forEach((belt) => belt.frame(now)),
    /** KJC-TSK-1868: lights a lane's TDD light: lamp 'green' | 'red' | 'amber' | null (dark). */
    lightTdd(lane, lamp) {
      tddLights.get(lane)?.(lamp === 'green' ? 1 : 0, lamp === 'red' ? 1 : 0, lamp === 'amber' ? 1 : 0);
    },
    /** KJC-TSK-1872: lights a lane's Sonar light: lamp 'blue' | 'green' | 'red' | null (dark); `now` pulses the blue. */
    lightSonar(lane, lamp, now) {
      sonarLights.get(lane)?.(lamp, now);
    },
    /** Lights a lane's gates green (approve) or red (refuse) at `level` 0..1; 0 puts them out. */
    lightGates(lane, tone, level) {
      const light = lights.get(lane);
      if (!light) return;
      light.emissive.setHex(tone === 'approve' ? PASS : BOUNCE);
      light.emissiveIntensity = Math.max(0, level) * 1.6;
    },
  };
}
