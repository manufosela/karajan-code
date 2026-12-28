// HU-6189: debate-floor.js — round table blocks, panel figures, sign, Solomon judge, grow/shrink and pacer bodies.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { accentOf } from '../public/stage/agent-colours.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { attireKey } from '../public/stage/attire.js';
import { DEBATE, debateAt, debateLook } from '../public/stage/debate.js';
import { createDebateFloor } from '../public/stage/debate-floor.js';
import { motionOf } from '../public/stage/frame-pace.js';
import { SCALE, WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';

const PANEL = [{ role: 'tester', agent: 'codex', model: null }, { role: 'coder', agent: 'claude', model: 'claude-opus-5-5' }, { role: 'reviewer', agent: 'agy', model: null }];
const WITH_SOLOMON = [{ role: 'coder', agent: 'claude', model: null }, { role: 'reviewer', agent: 'codex', model: null }, { role: 'solomon', agent: 'agy', model: 'claude-sonnet-4' }];
const TONES = { debating: 0x4fb3e8, signed: 0x43f08a, stopped: 0xffb347 };
const fullRound = (panel, agree = false) => panel.map(({ role }) => ({ role, agree, items: [] }));
const debate = (extra = {}) => ({ card: 'HU-6189', panel: PANEL, rounds: [fullRound(PANEL)], contract: [], ended: null, state: 'debating', turn: 'tester', ...extra });
const seat = (lane, d = debate(), title = 'MARKER_TITLE') => ({ lane, title, debate: d });

function parseColor(style) {
  if (typeof style !== 'string') return null;
  const h = style.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (h) {
    const n = Number.parseInt(h[1].length === 3 ? [...h[1]].map((c) => c + c).join('') : h[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1, hex: n };
  }
  const m = style.trim().match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (!m) return null;
  const [r, g, b] = [+m[1], +m[2], +m[3]];
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return { r, g, b, a, hex: (r << 16) | (g << 8) | b };
}
const isAmber = (c) => Boolean(c && c.r >= 180 && c.g >= 110 && c.g <= 230 && c.b <= 115 && c.r > c.g && c.g > c.b);
const isGreen = (c) => Boolean(c && c.g >= 140 && c.g > c.r + 25 && c.g > c.b + 20);
const isGrey = (c) => Boolean(c && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) <= 45 && (c.a < 0.7 || (Math.max(c.r, c.g, c.b) >= 45 && Math.min(c.r, c.g, c.b) <= 200)));

function makeCanvas() {
  const ops = [], state = { fillStyle: '#000', strokeStyle: '#000', font: '' }, stack = [];
  let [tx, ty, path] = [0, 0, []];
  const pushBox = (k, x, y, w, h) => path.push({ k, x: tx + x, y: ty + y }, { k, x: tx + x + w, y: ty + y + h });
  const finish = (op) => {
    if (!path.length) return;
    const xs = path.map((p) => p.x), ys = path.map((p) => p.y);
    ops.push({ op, x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, w: Math.max(...xs) - Math.min(...xs), segments: path.filter((p) => p.k === 'l').length, color: parseColor(op === 'stroke' ? state.strokeStyle : state.fillStyle) });
  };
  const rectOp = (op, key) => (x, y, w, h) => ops.push({ op, x: tx + x + w / 2, y: ty + y + h / 2, w, color: parseColor(state[key]) });
  const textOp = (op, key) => (text, x, y) => ops.push({ op, text: String(text), x: tx + x, y: ty + y, color: parseColor(state[key]) });
  const api = {
    clearRect: () => ops.push({ op: 'clear' }), fillRect: rectOp('rect', 'fillStyle'), strokeRect: rectOp('strokeRect', 'strokeStyle'),
    fillText: textOp('text', 'fillStyle'), strokeText: textOp('strokeText', 'strokeStyle'), measureText: (t) => ({ width: String(t).length * 10 }),
    save: () => stack.push([tx, ty]), restore: () => { if (stack.length) [tx, ty] = stack.pop(); }, translate: (dx, dy) => { tx += dx; ty += dy; },
    beginPath: () => { path = []; }, arc: (x, y, r) => pushBox('a', x - r, y - r, 2 * r, 2 * r), ellipse: (x, y, rx, ry) => pushBox('a', x - rx, y - ry, 2 * rx, 2 * ry),
    rect: (x, y, w, h) => pushBox('r', x, y, w, h), roundRect: (x, y, w, h) => pushBox('r', x, y, w, h),
    moveTo: (x, y) => path.push({ k: 'm', x: tx + x, y: ty + y }), lineTo: (x, y) => path.push({ k: 'l', x: tx + x, y: ty + y }),
    fill: () => finish('fill'), stroke: () => finish('stroke'),
  };
  const ctx = new Proxy(state, { get: (t, k) => (k in api ? api[k] : k in t ? t[k] : (() => ({ width: 10, addColorStop() {} }))), set: (t, k, v) => { t[k] = v; return true; } });
  return { width: 512, height: 256, style: {}, _ops: ops, getContext: () => ctx };
}

const isUnder = (parent, node) => { for (let c = node; c; c = c.parent) if (c === parent) return true; return false; };
const nonRobotMeshes = (block, robots) => { const out = []; block.traverse((o) => { if (o.isMesh && !robots.some((r) => isUnder(r.root, o))) out.push(o); }); return out; };
const signCanvasOf = (block, robots) => nonRobotMeshes(block, robots).find((m) => m.material?.map instanceof THREE.CanvasTexture)?.material.map.image ?? null;
const meshHexes = (mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).flatMap((m) => [m?.color?.getHex?.(), m?.emissive?.getHex() || undefined]).filter((v) => v !== undefined);
const isSolomon = (robot) => { const h = new Set(); robot.root.traverse((o) => { if (o.isMesh) for (const x of meshHexes(o)) h.add(x); }); return h.has(0x5b2a86) && h.has(0xd4af37); };
const facing = (root, center) => {
  const [pos, dir] = [new THREE.Vector3(), new THREE.Vector3()];
  root.getWorldPosition(pos); root.getWorldDirection(dir);
  const dist = Math.hypot(center.x - pos.x, center.z - pos.z);
  return { pos, dist, dot: (dir.x * (center.x - pos.x) + dir.z * (center.z - pos.z)) / dist };
};
const handY = (robot, side) => { const p = new THREE.Vector3(); (side === 'L' ? robot.armL : robot.armR).hand.getWorldPosition(p); return p.y; };
const setup = (still = true) => { const scene = new THREE.Scene(); return { scene, floor: createDebateFloor(scene, { still }) }; };
const step = ({ floor, scene }, t, seats) => { if (seats) floor.update(seats, t); floor.frame(t); scene.updateMatrixWorld(true); };
const boxDist = (box, p) => Math.hypot(Math.max(box.min.x - p.x, 0, p.x - box.max.x), Math.max(box.min.z - p.z, 0, p.z - box.max.z));
function blockResources(block, robots) {
  const all = new Set();
  for (const mesh of nonRobotMeshes(block, robots)) {
    if (mesh.geometry) all.add(mesh.geometry);
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) { if (m) all.add(m); if (m?.map) all.add(m.map); }
  }
  return [...all];
}

let built, looks, customDispose;
beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => makeCanvas() });
  [built, looks, customDispose] = [[], [], false];
  useFigureMaker((look) => { looks.push(look); const robot = createAgentFigure(look); if (customDispose) robot.dispose = vi.fn(); built.push(robot); return robot; });
});
afterEach(() => { vi.unstubAllGlobals(); useFigureMaker(createAgentFigure); });

describe('createDebateFloor', () => {
  it('places one block per taken seat at debateAt(i) with robotFor figures standing round and facing the table', () => {
    const ctx = setup(true);
    step(ctx, 0, [null, null]);
    expect(ctx.scene.children).toHaveLength(0);
    step(ctx, 0, [seat('lane-a', debate({ panel: PANEL })), seat('lane-b', debate({ card: 'HU-2', panel: WITH_SOLOMON }))]);
    expect(ctx.scene.children).toHaveLength(2);
    expect(looks).toEqual([...PANEL, ...WITH_SOLOMON].map(({ agent }) => ({ color: accentOf(agent), name: agent })));
    for (const [i, panel] of [[0, PANEL], [1, WITH_SOLOMON]]) {
      const center = debateAt(i), block = ctx.scene.children.find((c) => Math.hypot(c.position.x - center.x, c.position.z - center.z) < 0.01);
      expect(block).toBeDefined();
      const figs = built.filter((r) => isUnder(block, r.root));
      expect(figs).toHaveLength(panel.length);
      const pts = figs.map((fig) => {
        const m = panel.find((p) => p.agent === fig.root.name), { pos, dist, dot } = facing(fig.root, center);
        expect([fig.attire?.key, isSolomon(fig)]).toEqual([attireKey({ model: m.model }), m.role === 'solomon']);
        expect(fig.root.scale.x).toBeCloseTo(SCALE.crew);
        expect(dist > 0.3 && dist < DEBATE.radius && pos.y >= 0 && pos.y < 0.1 && dot > 0.95).toBe(true);
        return pos;
      });
      for (let a = 0; a < pts.length; a += 1) for (let b = a + 1; b < pts.length; b += 1) expect(Math.hypot(pts[a].x - pts[b].x, pts[a].z - pts[b].z)).toBeGreaterThan(0.4);
    }
  });

  it('updates ring and sign tone and caches sign paints and panel figure builds', () => {
    const ctx = setup(true);
    let prevOps = 0;
    for (const d of [
      debate({ state: 'debating', turn: 'tester' }),
      debate({ state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(PANEL, true)] }),
      debate({ state: 'stopped', ended: 'stopped', turn: null, rounds: [fullRound(PANEL)] }),
      debate({ state: 'stopped', ended: 'stopped', turn: null, rounds: [fullRound(PANEL), fullRound(PANEL), fullRound(PANEL)] }),
    ]) {
      step(ctx, 0, [seat('lane-a', d), null]);
      const block = ctx.scene.children[0], canvas = signCanvasOf(block, built), pass = canvas._ops.slice(prevOps), hex = TONES[debateLook(d).tone];
      prevOps = canvas._ops.length;
      const rings = nonRobotMeshes(block, built).filter((m) => !(m.material?.map instanceof THREE.CanvasTexture) && meshHexes(m).includes(hex));
      expect(rings.length).toBeGreaterThanOrEqual(1);
      expect(pass.some((o) => o.color?.hex === hex) || rings.length >= 2).toBe(true);
    }
    built = [];
    const c2 = setup(true);
    step(c2, 0, [seat('lane-a', debate(), 'MARKER_A'), null]);
    const block = c2.scene.children[0], canvas = signCanvasOf(block, built), ops1 = canvas._ops.length;
    step(c2, 50, [seat('lane-a', debate({ contract: [{ kind: 'rules', text: 'MARKER_R' }], rounds: [PANEL.map(({ role }) => ({ role, agree: false, items: [{ kind: 'use_cases', text: 'MARKER_I' }] }))] }), 'MARKER_B'), null]);
    step(c2, 100);
    expect([canvas._ops.length, built.length]).toEqual([ops1, 3]);
    step(c2, 150, [seat('lane-a', debate({ turn: 'coder' })), null]);
    const ops2 = canvas._ops.length;
    expect(ops2).toBeGreaterThan(ops1);
    expect(built).toHaveLength(3);
    step(c2, 200, [seat('lane-a', debate({ card: 'HU-9999', turn: 'coder' })), null]);
    expect(canvas._ops.length).toBeGreaterThan(ops2);
    expect(built).toHaveLength(3);
    step(c2, 250, [seat('lane-a', debate({ card: 'HU-9999', panel: PANEL.map((m) => (m.role === 'coder' ? { ...m, model: 'claude-haiku-4' } : m)), turn: 'coder' })), null]);
    expect(built.length).toBeGreaterThan(3);
    expect(built.filter((r) => isUnder(block, r.root)).find((r) => r.root.name === 'claude')?.attire?.key).toBe(attireKey({ model: 'claude-haiku-4' }));
  });

  it('paints the sign with card id, debateLook title, and per-seat role, agent dot and round marks', () => {
    const ctx = setup(true);
    const d = debate({ card: 'HU-6189', state: 'debating', turn: 'coder', rounds: [[{ role: 'tester', agree: false, items: [] }, { role: 'coder', agree: false, items: [] }, { role: 'reviewer', agree: true, items: [] }], [{ role: 'tester', agree: true, items: [] }]] });
    step(ctx, 0, [seat('lane-a', d), null]);
    const canvas = signCanvasOf(ctx.scene.children[0], built), ops = canvas._ops, texts = ops.filter((o) => o.op === 'text' || o.op === 'strokeText');
    expect(texts.some((t) => t.text.includes('HU-6189'))).toBe(true);
    expect(texts.some((t) => t.text.includes(debateLook(d).title))).toBe(true);
    const roleTexts = PANEL.map(({ role }) => texts.find((t) => t.text.toLowerCase().includes(role)));
    expect(roleTexts.every(Boolean) && roleTexts[0].y < roleTexts[1].y && roleTexts[1].y < roleTexts[2].y).toBe(true);
    const gap = Math.min(roleTexts[1].y - roleTexts[0].y, roleTexts[2].y - roleTexts[1].y);
    const rowOf = (idx) => ops.filter((o) => o.y !== undefined && (o.w ?? 0) < canvas.width * 0.5 && Math.abs(o.y - roleTexts[idx].y) === Math.min(...roleTexts.map((rt) => Math.abs(o.y - rt.y))) && Math.abs(o.y - roleTexts[idx].y) < gap * 0.65);
    const isPlus = (o, list) => (o.op === 'text' && o.text.includes('+')) || (o.op === 'stroke' && (o.segments >= 2 || list.filter((p) => p.op === 'stroke' && Math.hypot(p.x - o.x, p.y - o.y) < 20).length >= 2));
    const isTick = (o) => (o.op === 'text' && /[✓✔√]/.test(o.text)) || (o.op === 'stroke' && o.segments >= 2);
    for (const [idx, member] of PANEL.entries()) {
      const list = rowOf(idx), agentHex = accentOf(member.agent), rest = list.filter((o) => o !== roleTexts[idx] && o.color?.hex !== agentHex), marks = debateLook(d).rows[idx].marks;
      expect(list.some((o) => o.color?.hex === agentHex)).toBe(true);
      expect(rest.filter((o) => isAmber(o.color)).some((a) => rest.some((p) => isPlus(p, rest) && Math.abs(p.x - a.x) <= 30))).toBe(marks.includes('adds'));
      expect(rest.filter((o) => isGreen(o.color)).some((g) => rest.some((t) => isTick(t) && Math.abs(t.x - g.x) <= 30))).toBe(marks.includes('agrees'));
      expect(new Set(rest.filter((o) => isGrey(o.color)).map((o) => Math.round(o.x / 12))).size).toBeGreaterThanOrEqual(marks.filter((m) => m === null).length);
    }
    const r0 = rowOf(0).filter((o) => o !== roleTexts[0] && o.color?.hex !== accentOf(PANEL[0].agent));
    const [xA, xG] = [r0.find((o) => isAmber(o.color)).x, r0.find((o) => isGreen(o.color)).x];
    expect(xA < xG && xG < r0.find((o) => isGrey(o.color) && o.x > xG).x).toBe(true);
  });

  it('animates the speaker with per-figure createGentle, silences ended blocks and snaps with still', () => {
    const ctx = setup(false), by = (name) => built.find((r) => r.root.name === name);
    ctx.floor.update([seat('lane-a', debate({ turn: 'tester' })), null], 0);
    const samples = [0, 80, 160, 240, 320].map((t) => {
      step(ctx, t);
      const [te, co, re] = [by('codex'), by('claude'), by('agy')];
      return { teR: handY(te, 'R'), teL: handY(te, 'L'), coR: handY(co, 'R'), reR: handY(re, 'R'), fwd: [-co.armL.swing.rotation.x, -co.armR.swing.rotation.x], ang: [te.armR.pivot.rotation.z, te.armR.swing.rotation.x] };
    });
    for (const s of samples) {
      expect(s.teR > s.coR && s.teR > s.teL && s.fwd[0] > 0 && s.fwd[1] > 0).toBe(true);
      expect(s.coR).toBeCloseTo(s.reR, 3);
    }
    expect(Math.max(...samples.map((s) => Math.hypot(s.ang[0] - samples[0].ang[0], s.ang[1] - samples[0].ang[1])))).toBeGreaterThan(0.03);
    const lowY = samples[0].coR;
    step(ctx, 350, [seat('lane-a', debate({ turn: 'coder' })), null]);
    const teAtSwitch = handY(by('codex'), 'R');
    expect(teAtSwitch).toBeGreaterThan(lowY);
    expect(handY(by('claude'), 'R')).toBeCloseTo(lowY, 3);
    step(ctx, 500);
    expect(handY(by('codex'), 'R') > lowY && handY(by('codex'), 'R') < teAtSwitch && handY(by('claude'), 'R') > lowY).toBe(true);
    expect(handY(by('agy'), 'R')).toBeCloseTo(lowY, 3);
    step(ctx, 700);
    expect(handY(by('codex'), 'R')).toBeCloseTo(lowY, 3);
    expect(handY(by('claude'), 'R')).toBeGreaterThan(lowY);

    built = [];
    const end = setup(false);
    step(end, 0, [seat('lane-a', debate({ state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(PANEL, true)] })), null]);
    const end0 = built.map((r) => [handY(r, 'L'), handY(r, 'R')]);
    step(end, 200);
    expect(built.map((r) => [handY(r, 'L'), handY(r, 'R')])).toEqual(end0);
    for (const [l, r] of end0) expect(r).toBeCloseTo(l, 3);

    built = [];
    const st = setup(true);
    step(st, 0, [seat('lane-a', debate({ turn: 'tester' })), null]);
    const [te, co] = [by('codex'), by('claude')];
    const [ang0, raisedY, lowStillY] = [[te.armR.pivot.rotation.z, te.armR.swing.rotation.x], handY(te, 'R'), handY(co, 'R')];
    expect(raisedY).toBeGreaterThan(lowStillY);
    step(st, 250);
    expect([te.armR.pivot.rotation.z, te.armR.swing.rotation.x]).toEqual(ang0);
    step(st, 300, [seat('lane-a', debate({ turn: 'coder' })), null]);
    expect(handY(te, 'R')).toBeCloseTo(lowStillY, 3);
    expect(handY(co, 'R')).toBeCloseTo(raisedY, 3);
  });

  it('stands Solomon outside the rug when judge is true, clear of the other rug and workshops, and omits him when false', () => {
    const noAgree = debate({ state: 'stopped', ended: 'stopped', turn: null, rounds: [fullRound(PANEL), fullRound(PANEL), fullRound(PANEL)] });
    const workshopsRight = workshopAt(1, 1).x + WORKSHOP.width / 2;
    for (const i of [0, 1]) {
      built = [];
      const ctx = setup(true);
      step(ctx, 0, i === 0 ? [seat('a', noAgree), null] : [null, seat('a', noAgree)]);
      expect(built).toHaveLength(PANEL.length + 1);
      const solomon = built.find(isSolomon);
      expect(solomon).toBeDefined();
      const [center, other] = [debateAt(i), debateAt(1 - i)], { pos, dist, dot } = facing(solomon.root, center);
      expect(dist > DEBATE.radius && pos.z > center.z && pos.x > center.x && dot > 0.95).toBe(true);
      const box = new THREE.Box3().setFromObject(solomon.root);
      expect(box.min.x).toBeGreaterThan(workshopsRight);
      expect(boxDist(box, other)).toBeGreaterThan(DEBATE.radius);
    }
    built = [];
    const no = setup(true);
    step(no, 0, [seat('a', debate()), seat('b', debate({ panel: WITH_SOLOMON, state: 'stopped', ended: 'stopped', turn: null, rounds: [fullRound(WITH_SOLOMON), fullRound(WITH_SOLOMON), fullRound(WITH_SOLOMON)] }))]);
    expect(built).toHaveLength(PANEL.length + WITH_SOLOMON.length);
  });

  it('grows/shrinks open-stage blocks in 600 ms, frees resources on removal, stands first-update whole, snaps with still and reports bodies()', () => {
    const first = setup(false);
    step(first, 1000, [seat('a', debate()), null]);
    expect(first.scene.children[0].scale.x).toBeCloseTo(1);
    [built, customDispose] = [[], true];
    const ctx = setup(false);
    step(ctx, 0, [null, null]);
    expect(ctx.floor.bodies()).toEqual([]);
    step(ctx, 1000, [seat('a', debate()), null]);
    const block = ctx.scene.children[0];
    expect(block.scale.x).toBeLessThan(0.05);
    step(ctx, 1300);
    expect(block.scale.x > 0.05 && block.scale.x < 1 && ctx.floor.bodies().length > 0 && ctx.floor.bodies().every((b) => b.walking === false && b.size < 1)).toBe(true);
    expect(motionOf({ bodies: ctx.floor.bodies(), flying: false })).toBe('travel');
    step(ctx, 1600);
    expect(block.scale.x).toBeCloseTo(1);
    expect(ctx.floor.bodies()).toHaveLength(PANEL.length);
    expect(ctx.floor.bodies().every((b) => b.walking === false && (b.size ?? 1) === 1 && !b.atPost)).toBe(true);
    expect(motionOf({ bodies: ctx.floor.bodies(), flying: false })).toBe('gesture');
    const resources = blockResources(block, built), spies = resources.map((r) => vi.spyOn(r, 'dispose'));
    expect(resources.some((r) => r instanceof THREE.CanvasTexture)).toBe(true);
    step(ctx, 2000, [seat('a', debate({ state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(PANEL, true)] })), null]);
    expect(ctx.floor.bodies()).toEqual([]);
    expect(motionOf({ bodies: ctx.floor.bodies(), flying: false })).toBe(null);
    step(ctx, 3000, [null, null]);
    step(ctx, 3300);
    expect(ctx.scene.children.includes(block) && block.scale.x > 0.05 && block.scale.x < 1 && ctx.floor.bodies().some((b) => b.size < 1) && built.every((r) => r.dispose.mock.calls.length === 0)).toBe(true);
    expect(motionOf({ bodies: ctx.floor.bodies(), flying: false })).toBe('travel');
    step(ctx, 3600);
    expect(ctx.scene.children).toHaveLength(0);
    expect(ctx.floor.bodies()).toEqual([]);
    expect(motionOf({ bodies: ctx.floor.bodies(), flying: false })).toBe(null);
    for (const r of built) expect(r.dispose).toHaveBeenCalledOnce();
    for (const spy of spies) expect(spy).toHaveBeenCalled();
    const st = setup(true);
    step(st, 0, [null, null]);
    step(st, 1000, [seat('a', debate()), null]);
    expect(st.scene.children[0].scale.x).toBeCloseTo(1);
    step(st, 2000, [null, null]);
    expect(st.scene.children).toHaveLength(0);
  });
});
