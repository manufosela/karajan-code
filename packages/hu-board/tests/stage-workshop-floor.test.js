// HU-6000: kj stage as a workshop, 2: concrete floor and wooden workshop pads.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { concreteTexture } from '../public/stage/concrete.js';
import { createFloor } from '../public/stage/factory.js';
import { createHall } from '../public/stage/hall.js';
import { WORKSHOP } from '../public/stage/hall-sizes.js';
import { plankLayout } from '../public/stage/planks.js';

/** Recording 2D canvas stand-in for Node; stores its call log on `canvas._ops`. */
function makeCanvas() {
  const ops = [];
  const stack = [];
  let gradSeq = 0;
  const canvas = { width: 0, height: 0, _ops: ops };
  const state = {
    canvas, fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, globalAlpha: 1,
    font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic',
    lineCap: 'butt', lineJoin: 'miter', globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0, 0, 0, 0)', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
  };
  const makeGradient = (kind, args) => {
    const id = `${kind}#${++gradSeq}`;
    ops.push({ op: kind, args, id });
    return { _id: id, addColorStop: (offset, color) => ops.push({ op: 'addColorStop', id, args: [offset, color] }) };
  };
  const imgData = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
  const ctx = new Proxy(state, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'save') return () => { stack.push({ ...t }); ops.push({ op: 'save' }); };
      if (prop === 'restore') return () => { Object.assign(t, stack.pop() ?? {}); ops.push({ op: 'restore' }); };
      if (prop === 'measureText') return (text) => ({ width: String(text).length * 10 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return (...a) => makeGradient(prop, a);
      if (prop === 'createImageData') return (w, h) => imgData(w, h);
      if (prop === 'getImageData') return (_x, _y, w, h) => imgData(w, h);
      if (prop === 'putImageData') return (img, x, y) => ops.push({ op: 'putImageData', x, y, w: img.width, h: img.height, sha: createHash('sha256').update(img.data).digest('hex') });
      if (prop === 'createPattern') return (_img, rep) => { ops.push({ op: 'createPattern', rep }); return { _id: 'pattern' }; };
      return (...args) => ops.push({
        op: String(prop),
        args: args.map((a) => (a && typeof a === 'object' && '_id' in a ? a._id : a)),
        fillStyle: t.fillStyle?._id ?? t.fillStyle,
        strokeStyle: t.strokeStyle?._id ?? t.strokeStyle,
        lineWidth: t.lineWidth,
        globalAlpha: t.globalAlpha,
        font: t.font,
      });
    },
    set(t, prop, value) { t[prop] = value; return true; },
  });
  canvas.getContext = () => ctx;
  return canvas;
}

const meshesOf = (root) => { const out = []; root.traverseVisible((o) => { if (o.isMesh) out.push(o); }); return out; };
const workshopOf = (scene) => scene.children.find((o) => meshesOf(o).some((m) => m.material.map));
const uniformsOf = (material) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};
const colorsOf = (mesh) => uniformsOf(mesh.material).roleColor?.value ?? [mesh.material.color];
const luminance = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Parses CSS hex, rgb/rgba or basic named colours into normalised { r, g, b, a, lum }. */
function parseCssColor(css) {
  if (typeof css !== 'string') return null;
  const s = css.trim().toLowerCase();
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1, lum: 0 };
  if (s === 'white') return { r: 1, g: 1, b: 1, a: 1, lum: 1 };
  const hex = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const h = hex[1];
    const parts = h.length <= 4
      ? [...h].map((ch) => parseInt(ch + ch, 16) / 255)
      : [0, 2, 4, 6].slice(0, h.length / 2).map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const [r, g, b, a = 1] = parts;
    return { r, g, b, a, lum: luminance({ r, g, b }) };
  }
  const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/);
  if (!rgb) return null;
  const [r, g, b] = [1, 2, 3].map((i) => Number(rgb[i]) / 255);
  const a = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1);
  return { r, g, b, a, lum: luminance({ r, g, b }) };
}

/** Largest overlap depth between any two planks in the layout. */
function maxOverlap(planks) {
  let worst = 0;
  for (let i = 0; i < planks.length; i++) {
    for (let j = i + 1; j < planks.length; j++) {
      const [a, b] = [planks[i], planks[j]];
      const ox = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
      const oz = Math.min(a.z + a.depth / 2, b.z + b.depth / 2) - Math.max(a.z - a.depth / 2, b.z - b.depth / 2);
      if (ox > 0 && oz > 0) worst = Math.max(worst, Math.min(ox, oz));
    }
  }
  return worst;
}

/** Groups planks into rows (along z or x) and measures edge/inter-plank/inter-row gaps and joint stagger. */
function analyzeRows(planks, size) {
  const groupBy = (axis) => planks.reduce((m, p) => {
    const k = Math.round(p[axis] * 1e4);
    m.set(k, [...(m.get(k) ?? []), p]);
    return m;
  }, new Map());
  const byZ = groupBy('z');
  const useZ = byZ.size >= 2 && [...byZ.values()].some((r) => r.length >= 2);
  const [along, alongLen, across, acrossLen, alongSpan, acrossSpan] = useZ
    ? ['x', 'width', 'z', 'depth', size.width, size.depth]
    : ['z', 'depth', 'x', 'width', size.depth, size.width];
  const rows = [...(useZ ? byZ : groupBy('x')).values()]
    .map((r) => r.toSorted((a, b) => a[along] - b[along]))
    .toSorted((a, b) => a[0][across] - b[0][across]);

  let maxAlongGap = 0;
  const rowJoints = rows.map((row) => {
    maxAlongGap = Math.max(
      maxAlongGap,
      (row[0][along] - row[0][alongLen] / 2) + alongSpan / 2,
      alongSpan / 2 - (row.at(-1)[along] + row.at(-1)[alongLen] / 2),
    );
    const joints = [];
    for (let i = 0; i < row.length - 1; i++) {
      const prevEnd = row[i][along] + row[i][alongLen] / 2;
      const nextStart = row[i + 1][along] - row[i + 1][alongLen] / 2;
      maxAlongGap = Math.max(maxAlongGap, nextStart - prevEnd);
      joints.push((prevEnd + nextStart) / 2);
    }
    return joints;
  });

  const rowMin = (r) => Math.min(...r.map((p) => p[across] - p[acrossLen] / 2));
  const rowMax = (r) => Math.max(...r.map((p) => p[across] + p[acrossLen] / 2));
  let maxAcrossGap = rows.length ? Math.max(rowMin(rows[0]) + acrossSpan / 2, acrossSpan / 2 - rowMax(rows.at(-1))) : Infinity;
  for (let r = 0; r < rows.length - 1; r++) maxAcrossGap = Math.max(maxAcrossGap, rowMin(rows[r + 1]) - rowMax(rows[r]));

  let minNeighbourJointDistance = Infinity;
  for (let r = 0; r < rowJoints.length - 1; r++) {
    for (const j1 of rowJoints[r]) for (const j2 of rowJoints[r + 1]) minNeighbourJointDistance = Math.min(minNeighbourJointDistance, Math.abs(j1 - j2));
  }
  return {
    rowCount: rows.length, maxAlongGap, maxAcrossGap,
    minJointsPerRow: rowJoints.length ? Math.min(...rowJoints.map((j) => j.length)) : 0,
    minNeighbourJointDistance,
  };
}

/** Extracts each 24-vertex BoxGeometry plank and its role from a merged pad geometry. */
function extractBoxes(geometry) {
  const pos = geometry.attributes.position;
  const roleAttr = geometry.attributes.role;
  if (!pos || pos.count % 24 !== 0) return [];
  const boxes = [];
  for (let start = 0; start < pos.count; start += 24) {
    let [minX, maxX, minY, maxY, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    const roles = new Set();
    for (let i = start; i < start + 24; i++) {
      const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      if (roleAttr) roles.add(roleAttr.getX(i));
    }
    boxes.push({ x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, width: maxX - minX, depth: maxZ - minZ, minY, maxY, height: maxY - minY, role: roles.size === 1 ? [...roles][0] : null });
  }
  return boxes;
}

const normTextArgs = ([text, x, y, maxWidth]) => [text, x, y, maxWidth ?? null];
const lastPaintTextOps = (canvas) => {
  const clearIdx = canvas._ops.findLastIndex((o) => o.op === 'clearRect');
  return canvas._ops.slice(clearIdx + 1)
    .map((entry, idx) => ({ ...entry, idx }))
    .filter((entry) => entry.op === 'strokeText' || entry.op === 'fillText');
};

let prevDocument;
beforeEach(() => { prevDocument = globalThis.document; globalThis.document = { createElement: () => makeCanvas() }; });
afterEach(() => { vi.restoreAllMocks(); globalThis.document = prevDocument; });

describe('concreteTexture (concrete.js)', () => {
  it('paints the same drawing twice without Math.random', () => {
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const first = concreteTexture(40, 24);
    rand.mockReturnValue(0.9);
    const second = concreteTexture(40, 24);
    const source = readFileSync(new URL('../public/stage/concrete.js', import.meta.url), 'utf8');

    expect(source).not.toMatch(/\bMath\.random\b/);
    expect(first.image._ops.length).toBeGreaterThan(0);
    expect(second.image._ops).toEqual(first.image._ops);
  });

  it('returns an sRGB canvas texture of one 8 x 8 m tile repeating width/8 by depth/8 times', () => {
    const wide = concreteTexture(40, 24);
    const small = concreteTexture(20, 12);

    expect(wide).toBeInstanceOf(THREE.CanvasTexture);
    expect(wide.colorSpace).toBe(THREE.SRGBColorSpace);
    expect([wide.wrapS, wide.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    expect(wide.repeat.x).toBeCloseTo(40 / 8, 6);
    expect(wide.repeat.y).toBeCloseTo(24 / 8, 6);
    expect([small.wrapS, small.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    expect(small.repeat.x).toBeCloseTo(20 / 8, 6);
    expect(small.repeat.y).toBeCloseTo(12 / 8, 6);
    expect(wide.image.width).toBeGreaterThan(0);
    expect(wide.image.width).toBe(wide.image.height);
    expect([small.image.width, small.image.height]).toEqual([wide.image.width, wide.image.height]);
  });
});

describe('createFloor (factory.js)', () => {
  it('builds the same shadow-receiving horizontal plane with the concrete texture and no blue tile grid', () => {
    const defaultFloor = createFloor();
    const customFloor = createFloor(40, 24);
    const reference = concreteTexture(40, 24);
    const factorySource = readFileSync(new URL('../public/stage/factory.js', import.meta.url), 'utf8');
    const oldBlues = new Set(['#1b2430', '#2a3a4e']);
    const paintedOldBlue = customFloor.material.map.image._ops.some((op) =>
      oldBlues.has(String(op.fillStyle).toLowerCase())
      || oldBlues.has(String(op.strokeStyle).toLowerCase())
      || (op.op === 'addColorStop' && oldBlues.has(String(op.args?.[1]).toLowerCase())),
    );

    expect(defaultFloor).toBeInstanceOf(THREE.Mesh);
    expect(defaultFloor.geometry).toBeInstanceOf(THREE.PlaneGeometry);
    expect([defaultFloor.geometry.parameters.width, defaultFloor.geometry.parameters.height]).toEqual([80, 64]);
    expect(defaultFloor.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    expect(defaultFloor.receiveShadow).toBe(true);
    expect([customFloor.geometry.parameters.width, customFloor.geometry.parameters.height]).toEqual([40, 24]);
    expect(customFloor.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    expect(customFloor.receiveShadow).toBe(true);
    expect(customFloor.material.map).toBeInstanceOf(THREE.CanvasTexture);
    expect(customFloor.material.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect([customFloor.material.map.wrapS, customFloor.material.map.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    expect(customFloor.material.map.repeat.x).toBeCloseTo(40 / 8, 6);
    expect(customFloor.material.map.repeat.y).toBeCloseTo(24 / 8, 6);
    expect(customFloor.material.map.image._ops).toEqual(reference.image._ops);
    expect(paintedOldBlue).toBe(false);
    expect(factorySource).toMatch(/from\s+['"]\.\/concrete\.js['"]/);
    expect(factorySource).not.toMatch(/\bfunction\s+tileTexture\b/);
  });
});

describe('plankLayout (planks.js)', () => {
  it('lays non-overlapping planks inside the workshop pad with <= 0.03 m gaps, tones 0/1/2 and staggered joints', () => {
    const size = { width: WORKSHOP.width, depth: WORKSHOP.depth };
    const planks = plankLayout(size);
    const analysis = analyzeRows(planks, size);
    const validShape = planks.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z) && p.width > 0 && p.depth > 0 && [0, 1, 2].includes(p.tone));
    const insidePad = planks.every((p) =>
      p.x - p.width / 2 >= -size.width / 2 - 1e-6 && p.x + p.width / 2 <= size.width / 2 + 1e-6
      && p.z - p.depth / 2 >= -size.depth / 2 - 1e-6 && p.z + p.depth / 2 <= size.depth / 2 + 1e-6,
    );

    expect(Array.isArray(planks)).toBe(true);
    expect(planks.length).toBeGreaterThan(2);
    expect(validShape).toBe(true);
    expect(insidePad).toBe(true);
    expect(maxOverlap(planks)).toBeLessThanOrEqual(1e-6);
    expect(new Set(planks.map((p) => p.tone))).toEqual(new Set([0, 1, 2]));
    expect(analysis.rowCount).toBeGreaterThanOrEqual(2);
    expect(analysis.maxAlongGap).toBeLessThanOrEqual(0.03 + 1e-6);
    expect(analysis.maxAcrossGap).toBeLessThanOrEqual(0.03 + 1e-6);
    expect(analysis.minJointsPerRow).toBeGreaterThanOrEqual(1);
    expect(analysis.minNeighbourJointDistance).toBeGreaterThan(0.03);
  });
});

describe('workshop wooden pads and nameplate (hall.js)', () => {
  it('builds the workshop pad from plankLayout in three wood materials, 0.04 m high, receiving shadows and casting none', () => {
    const scene = new THREE.Scene();
    createHall(scene, ['main']);
    const padMeshes = meshesOf(workshopOf(scene)).filter((m) => m.receiveShadow && !m.castShadow);
    const [pad] = padMeshes;
    const byPos = (a, b) => Math.round((a.z - b.z) * 1e4) || (a.x - b.x);
    const expected = plankLayout({ width: WORKSHOP.width, depth: WORKSHOP.depth }).toSorted(byPos);
    const boxes = extractBoxes(pad.geometry).toSorted(byPos);
    const padColors = colorsOf(pad);
    const toneToRoles = new Map();
    const roleToTones = new Map();
    boxes.forEach((b, i) => {
      const tone = expected[i]?.tone;
      if (tone === undefined) return;
      toneToRoles.set(tone, new Set([...(toneToRoles.get(tone) ?? []), b.role]));
      roleToTones.set(b.role, new Set([...(roleToTones.get(b.role) ?? []), tone]));
    });
    const maxPosDelta = boxes.reduce((worst, b, i) => {
      const p = expected[i];
      return p ? Math.max(worst, Math.abs(b.x - p.x), Math.abs(b.z - p.z), Math.abs(b.width - p.width), Math.abs(b.depth - p.depth)) : Infinity;
    }, 0);

    expect(padMeshes).toHaveLength(1);
    expect([pad.receiveShadow, pad.castShadow]).toEqual([true, false]);
    expect(boxes).toHaveLength(expected.length);
    expect(maxPosDelta).toBeLessThan(1e-4);
    expect(boxes.every((b) => Math.abs(b.height - 0.04) < 1e-5 && Math.abs(b.maxY - 0.04) < 1e-5)).toBe(true);
    expect(padColors).toHaveLength(3);
    expect(new Set(padColors.map((c) => c.getHex())).size).toBe(3);
    expect(padColors.every((c) => c.r > c.b)).toBe(true);
    expect(toneToRoles.size).toBe(3);
    expect([...toneToRoles.values(), ...roleToTones.values()].every((s) => s.size === 1)).toBe(true);
  });

  it('dims the planks and benches when the lane stops working and restores their full colour when it works again', () => {
    const scene = new THREE.Scene();
    const hall = createHall(scene, ['main']);
    const shop = workshopOf(scene);
    const pad = meshesOf(shop).find((m) => m.receiveShadow && !m.castShadow);
    const benches = meshesOf(shop).find((m) => m.castShadow && !m.receiveShadow);
    const snap = (mesh) => colorsOf(mesh).map((c) => ({ hex: c.getHex(), lum: luminance(c) }));

    const [litPad, litBenches] = [snap(pad), snap(benches)];
    hall.showStatus('main', 'waits for you', 'waiting-person');
    const [dimPad, dimBenches] = [snap(pad), snap(benches)];
    hall.showStatus('main', '', 'working');
    const [backPad, backBenches] = [snap(pad), snap(benches)];

    expect(litPad).toHaveLength(3);
    expect(litBenches.length).toBeGreaterThanOrEqual(1);
    expect(dimPad.every((c, i) => c.lum < litPad[i].lum)).toBe(true);
    expect(dimBenches.every((c, i) => c.lum < litBenches[i].lum)).toBe(true);
    expect(backPad.map((c) => c.hex)).toEqual(litPad.map((c) => c.hex));
    expect(backBenches.map((c) => c.hex)).toEqual(litBenches.map((c) => c.hex));
  });

  it('draws a workshop as four meshes after mergeByRole: the planks add no draw call', () => {
    const scene = new THREE.Scene();
    createHall(scene, ['main']);
    const visible = meshesOf(workshopOf(scene));

    expect(visible).toHaveLength(4);
    expect(visible.filter((m) => m.receiveShadow && !m.castShadow)).toHaveLength(1);
  });

  it('gives both the lane name and its status line a dark outline (strokeText before fillText, same text and place)', () => {
    const scene = new THREE.Scene();
    const hall = createHall(scene, ['kj-stage']);
    const canvas = meshesOf(workshopOf(scene)).find((m) => m.material.map).material.map.image;

    const initOps = lastPaintTextOps(canvas);
    const [initFills, initStrokes] = [initOps.filter((o) => o.op === 'fillText'), initOps.filter((o) => o.op === 'strokeText')];

    hall.showStatus('kj-stage', 'waits for you', 'waiting-person');
    const ops = lastPaintTextOps(canvas);
    const [fills, strokes] = [ops.filter((o) => o.op === 'fillText'), ops.filter((o) => o.op === 'strokeText')];
    const pairs = fills.map((fill) => {
      const stroke = strokes.find((s) => s.args[0] === fill.args[0]);
      return { fill, stroke, strokeColor: parseCssColor(stroke?.strokeStyle), fillColor: parseCssColor(fill.fillStyle) };
    });

    expect(initFills).toHaveLength(1);
    expect(initStrokes).toHaveLength(1);
    expect(initStrokes[0].idx).toBeLessThan(initFills[0].idx);
    expect(normTextArgs(initStrokes[0].args)).toEqual(normTextArgs(initFills[0].args));

    expect(fills.map((f) => f.args[0])).toEqual(['kj-stage', 'waits for you']);
    expect(strokes).toHaveLength(2);
    expect(pairs.every((p) => p.stroke && p.stroke.idx < p.fill.idx)).toBe(true);
    expect(pairs.every((p) => JSON.stringify(normTextArgs(p.stroke.args)) === JSON.stringify(normTextArgs(p.fill.args)))).toBe(true);
    expect(pairs.every((p) => p.stroke.lineWidth > 0)).toBe(true);
    expect(pairs.every((p) => p.strokeColor && p.strokeColor.a > 0.3 && p.strokeColor.lum < 0.3)).toBe(true);
    expect(pairs.every((p) => p.strokeColor && p.fillColor && p.strokeColor.lum < p.fillColor.lum)).toBe(true);
  });
});
