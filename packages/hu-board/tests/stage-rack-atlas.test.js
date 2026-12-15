// KJC-TSK-1948 (ADR 0081 phase 2), step 2: the warehouse paints every slab's name in one atlas
// (label-atlas.js), so its labelled faces are one mesh with one texture; a rebuild frees that texture
// and its material, never the shared side and steel materials (stage-merge-props-shared.test.js).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RACK } from '../public/stage/warehouse.js';
import { createRack, slabLabel } from '../public/stage/warehouse-rack.js';
import * as THREE from '../public/stage/three-stage.min.js';

let painted;
const context = () => {
  const ctx = { fillText: (text) => painted.push(text), measureText: () => ({ width: 10 }) };
  return new Proxy(ctx, { get: (target, key) => target[key] ?? (() => {}), set: (target, key, value) => { target[key] = value; return true; } });
};
beforeEach(() => {
  painted = [];
  vi.stubGlobal('document', { createElement: () => ({ getContext: context }) });
});
afterEach(() => vi.unstubAllGlobals());

const lanes = (filled) => Array.from({ length: RACK.high * RACK.deep }, (_, i) => (i < filled ? `HU-${100 + i}` : null));
const named = (scene) => {
  const found = [];
  scene.traverse((o) => { if (o.isMesh && o.material.map) found.push(o); });
  return found;
};

describe('the warehouse names in one atlas', () => {
  it('paints every slab name, in one texture', () => {
    const scene = new THREE.Scene();
    createRack(scene).show(lanes(5));
    expect(painted.filter(Boolean).toSorted()).toEqual(lanes(5).filter(Boolean).map(slabLabel).toSorted());
    expect(named(scene)).toHaveLength(1);
  });

  it('frees the old names mesh, material and texture when it rebuilds', () => {
    const scene = new THREE.Scene();
    const rack = createRack(scene);
    rack.show(lanes(4));
    const [old] = named(scene);
    const freed = new Set();
    for (const thing of [old.geometry, old.material, old.material.map]) thing.addEventListener('dispose', () => freed.add(thing));
    rack.show(lanes(6));
    expect(freed).toEqual(new Set([old.geometry, old.material, old.material.map]));
    expect(named(scene)).toHaveLength(1);
  });
});
