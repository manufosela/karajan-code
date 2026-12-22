// HU-6005: kj stage as a workshop, 3: brick wall with windows, shelves and plants behind the line.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { backdropLayout } from '../public/stage/backdrop-layout.js';
import { createBackdrop } from '../public/stage/backdrop.js';
import { buildFactory } from '../public/stage/factory.js';
import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { LINE, lineGroups } from '../public/stage/line-layout.js';
import { floorFor } from '../public/stage/warehouse.js';

const WALL_Z = -4.2;
const WALL_HEIGHT = 4.6;
const BACKDROP_FRONT_LIMIT_Z = -2.6;

/** Recording 2D canvas stand-in for Node; stores its drawing calls on `canvas._ops`. */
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
      if (prop === 'putImageData') return (img, x, y) => ops.push({ op: 'putImageData', x, y, w: img.width, h: img.height });
      if (prop === 'createPattern') return (_img, rep) => { ops.push({ op: 'createPattern', rep }); return { _id: 'pattern' }; };
      return (...args) => ops.push({
        op: String(prop),
        args: args.map((a) => (a && typeof a === 'object' && '_id' in a ? a._id : a)),
        fillStyle: t.fillStyle?._id ?? t.fillStyle,
        strokeStyle: t.strokeStyle?._id ?? t.strokeStyle,
      });
    },
    set(t, prop, value) { t[prop] = value; return true; },
  });
  canvas.getContext = () => ctx;
  return canvas;
}

const meshesOf = (root) => { const out = []; root.traverseVisible((o) => { if (o.isMesh) out.push(o); }); return out; };
const boxOf = (object) => new THREE.Box3().setFromObject(object);
const uniformsOf = (material) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};
const halfWidth = (item) => (item.width !== undefined ? item.width / 2 : item.radius);
const halfDepth = (item) => (item.depth !== undefined ? item.depth / 2 : item.radius);
const sortedGaps = (items) => {
  const xs = items.map((item) => item.x).toSorted((a, b) => a - b);
  return xs.slice(1).map((x, i) => x - xs[i]);
};
const horizontalSpread = (items) => {
  const xs = items.map((item) => item.x);
  return Math.max(...xs) - Math.min(...xs);
};
const maxWindowPillarOverlap = (windows, pillars) => {
  let worst = 0;
  for (const w of windows) {
    for (const p of pillars) {
      const overlap = Math.min(w.x + halfWidth(w), p.x + halfWidth(p)) - Math.max(w.x - halfWidth(w), p.x - halfWidth(p));
      worst = Math.max(worst, overlap);
    }
  }
  return worst;
};

let prevDocument;
beforeEach(() => { prevDocument = globalThis.document; globalThis.document = { createElement: () => makeCanvas() }; });
afterEach(() => { vi.restoreAllMocks(); globalThis.document = prevDocument; });

describe('backdropLayout (backdrop-layout.js)', () => {
  it('returns a 4.6 m wall at z -4.2 spanning the floor and keeps every window, pillar, shelf, crate and plant inside it', () => {
    for (const floor of [floorFor(1), { x: 6, width: 42 }]) {
      const layout = backdropLayout({ x: floor.x, width: floor.width });
      const { wall, windows, pillars, shelves, crates, plants } = layout;
      const left = floor.x - floor.width / 2;
      const right = floor.x + floor.width / 2;
      const groups = [windows, pillars, shelves, crates, plants];
      const allItems = groups.flat();

      expect(wall.x).toBeCloseTo(floor.x, 6);
      expect(wall.width).toBeCloseTo(floor.width, 6);
      expect(wall.height).toBeCloseTo(WALL_HEIGHT, 6);
      expect(wall.z).toBeCloseTo(WALL_Z, 6);
      expect(groups.every((list) => Array.isArray(list) && list.length > 0)).toBe(true);
      expect(allItems.every((item) => Number.isFinite(item.x) && Number.isFinite(halfWidth(item)) && halfWidth(item) > 0)).toBe(true);
      expect(allItems.every((item) => item.x - halfWidth(item) >= left - 1e-6 && item.x + halfWidth(item) <= right + 1e-6)).toBe(true);
    }
  });

  it('repeats the workshop elements roughly every 6 m along the width without any window crossing a pillar', () => {
    const standard = backdropLayout(floorFor(1));
    const narrow = backdropLayout({ x: 0, width: 24 });
    const wide = backdropLayout({ x: 0, width: 48 });
    const bayStepOk = (gaps) => gaps.length >= 2 && gaps.every((g) => g >= 4.5 && g <= 7.5);
    const widePropsGaps = sortedGaps([...wide.shelves, ...wide.crates, ...wide.plants]);

    expect(bayStepOk(sortedGaps(standard.windows))).toBe(true);
    expect(bayStepOk(sortedGaps(standard.pillars))).toBe(true);
    expect(bayStepOk(sortedGaps(wide.windows))).toBe(true);
    expect(bayStepOk(sortedGaps(wide.pillars))).toBe(true);
    for (const key of ['windows', 'pillars', 'shelves', 'crates', 'plants']) {
      expect(wide[key].length).toBeGreaterThan(narrow[key].length);
      expect(horizontalSpread(wide[key])).toBeGreaterThan(48 - 14);
    }
    expect(Math.max(...widePropsGaps)).toBeLessThanOrEqual(8);
    expect(maxWindowPillarOverlap(standard.windows, standard.pillars)).toBeLessThanOrEqual(1e-6);
    expect(maxWindowPillarOverlap(narrow.windows, narrow.pillars)).toBeLessThanOrEqual(1e-6);
    expect(maxWindowPillarOverlap(wide.windows, wide.pillars)).toBeLessThanOrEqual(1e-6);
  });

  it('places every shelf, crate and plant in front of the wall and behind z -2.6, clear of LINE.z', () => {
    expect(BACKDROP_FRONT_LIMIT_Z).toBeLessThan(LINE.z);
    for (const floor of [floorFor(1), { x: 6, width: 42 }]) {
      const { wall, shelves, crates, plants } = backdropLayout({ x: floor.x, width: floor.width });
      const props = [...shelves, ...crates, ...plants];

      expect(props.length).toBeGreaterThan(0);
      expect(props.every((item) => Number.isFinite(item.z) && Number.isFinite(halfDepth(item)) && halfDepth(item) > 0)).toBe(true);
      expect(props.every((item) => item.z > wall.z && item.z - halfDepth(item) >= wall.z - 1e-6)).toBe(true);
      expect(props.every((item) => item.z + halfDepth(item) <= BACKDROP_FRONT_LIMIT_Z + 1e-6)).toBe(true);
    }
  });

  it('returns the exact same layout for the same floor without calling Math.random', () => {
    const floor = floorFor(1);
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const first = backdropLayout({ x: floor.x, width: floor.width });
    rand.mockReturnValue(0.9);
    const second = backdropLayout({ x: floor.x, width: floor.width });
    const source = readFileSync(new URL('../public/stage/backdrop-layout.js', import.meta.url), 'utf8');

    expect(source).not.toMatch(/\bMath\.random\b/);
    expect(rand).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });
});

describe('createBackdrop (backdrop.js)', () => {
  it('adds at most two meshes: a repeating sRGB canvas brick wall and one role-merged mesh, neither casting shadows', () => {
    const floor = floorFor(1);
    const parent = new THREE.Group();
    createBackdrop(parent, { x: floor.x, width: floor.width });
    parent.updateMatrixWorld(true);
    const narrowParent = new THREE.Group();
    createBackdrop(narrowParent, { x: 0, width: 18 });

    const meshes = meshesOf(parent);
    const wallMesh = meshes.find((m) => m.material.map instanceof THREE.CanvasTexture);
    const propsMesh = meshes.find((m) => m !== wallMesh);
    const narrowWall = meshesOf(narrowParent).find((m) => m.material.map instanceof THREE.CanvasTexture);
    const wallBox = wallMesh ? boxOf(wallMesh) : null;
    const propsBox = propsMesh ? boxOf(propsMesh) : null;
    const roleAttr = propsMesh?.geometry.attributes.role;
    const roleColors = propsMesh ? uniformsOf(propsMesh.material).roleColor?.value : [];

    expect(meshes.length).toBeLessThanOrEqual(2);
    expect(meshes).toHaveLength(2);
    expect(meshes.every((m) => m.castShadow === false)).toBe(true);

    expect(wallMesh).toBeInstanceOf(THREE.Mesh);
    expect(wallMesh.material.map).toBeInstanceOf(THREE.CanvasTexture);
    expect(wallMesh.material.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect([wallMesh.material.map.wrapS, wallMesh.material.map.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    expect(wallMesh.material.map.repeat.x).toBeGreaterThan(1);
    expect(wallMesh.material.map.repeat.y).toBeGreaterThan(0);
    expect(narrowWall.material.map.repeat.x).toBeGreaterThan(1);
    expect(wallMesh.material.map.repeat.x).toBeGreaterThan(narrowWall.material.map.repeat.x);
    expect(wallMesh.material.map.image.width).toBeGreaterThan(0);
    expect(wallMesh.material.map.image.height).toBeGreaterThan(0);
    expect(wallMesh.material.map.image._ops.length).toBeGreaterThan(0);
    expect(wallBox.min.x).toBeCloseTo(floor.x - floor.width / 2, 1);
    expect(wallBox.max.x).toBeCloseTo(floor.x + floor.width / 2, 1);
    expect(wallBox.max.y - wallBox.min.y).toBeCloseTo(WALL_HEIGHT, 1);
    expect(wallBox.min.y).toBeCloseTo(0, 1);
    expect(Math.abs((wallBox.min.z + wallBox.max.z) / 2 - WALL_Z)).toBeLessThanOrEqual(0.25);

    expect(propsMesh).toBeInstanceOf(THREE.Mesh);
    expect(roleAttr).toBeDefined();
    expect(new Set(roleAttr.array).size).toBeGreaterThanOrEqual(2);
    expect(propsMesh.material.customProgramCacheKey?.()).toMatch(/^kj-stage-role-merge-/);
    expect(roleColors.length).toBeGreaterThanOrEqual(2);
    expect(propsBox.min.x).toBeGreaterThanOrEqual(floor.x - floor.width / 2 - 0.05);
    expect(propsBox.max.x).toBeLessThanOrEqual(floor.x + floor.width / 2 + 0.05);
    expect(propsBox.max.z).toBeGreaterThan(WALL_Z);
    expect(propsBox.max.z).toBeLessThanOrEqual(BACKDROP_FRONT_LIMIT_Z + 1e-3);
  });
});

describe('buildFactory (factory.js)', () => {
  it('mounts the backdrop once spanning floorFor for any number of lanes', () => {
    const laneSets = [[], ['main'], ['main', 'a', 'b', 'c'], Array.from({ length: 12 }, (_, i) => `lane-${i}`)];
    const factorySource = readFileSync(new URL('../public/stage/factory.js', import.meta.url), 'utf8');

    expect(factorySource).toMatch(/from\s+['"]\.\/backdrop\.js['"]/);
    expect(factorySource).toMatch(/from\s+['"]\.\/warehouse\.js['"]/);
    expect(factorySource).toMatch(/\bcreateBackdrop\s*\(/);
    expect(factorySource).toMatch(/\bfloorFor\s*\(/);

    for (const lanes of laneSets) {
      const scene = new THREE.Scene();
      buildFactory(scene, lanes);
      scene.updateMatrixWorld(true);
      const allMeshes = meshesOf(scene);
      const wallMeshes = allMeshes.filter((m) =>
        m.material.map instanceof THREE.CanvasTexture
        && m.material.map.wrapS === THREE.RepeatWrapping
        && m.material.map.wrapT === THREE.RepeatWrapping,
      );
      const backdropProps = allMeshes.filter((m) => m.geometry.attributes.role && boxOf(m).max.z <= BACKDROP_FRONT_LIMIT_Z + 1e-3);
      const floor = floorFor(lanes.length);
      const wallBox = wallMeshes[0] ? boxOf(wallMeshes[0]) : null;

      expect(wallMeshes).toHaveLength(1);
      expect(backdropProps).toHaveLength(1);
      expect(wallMeshes[0].castShadow).toBe(false);
      expect(backdropProps[0].castShadow).toBe(false);
      expect(wallBox.min.x).toBeCloseTo(floor.x - floor.width / 2, 1);
      expect(wallBox.max.x).toBeCloseTo(floor.x + floor.width / 2, 1);
      expect(wallBox.max.y - wallBox.min.y).toBeCloseTo(WALL_HEIGHT, 1);
    }
  });
});

describe('floorFor (warehouse.js)', () => {
  it('puts the floor back edge at the wall (z -4.2) while keeping today front edge, x and width', () => {
    for (const n of [1, 2, 4, 12, 13, 24]) {
      const groups = lineGroups(n);
      const from = groups.find((g) => g.id === 'booth').from - 2;
      const to = groups.find((g) => g.id === 'mailbox').to + 6;
      const expectedFront = Math.max(32, workshopAt(n - 1, n).z + WORKSHOP.depth / 2 + 6);
      const floor = floorFor(n);

      expect(floor.z - floor.depth / 2).toBeCloseTo(WALL_Z, 6);
      expect(floor.z + floor.depth / 2).toBeCloseTo(expectedFront, 6);
      expect(floor.x).toBeCloseTo((from + to) / 2, 6);
      expect(floor.width).toBeCloseTo(to - from, 6);
    }
  });
});
